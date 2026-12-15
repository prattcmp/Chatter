import CryptoKit
import Foundation
import Security

/// What notifications show instead of "New message": the sender's name and
/// the start of their message, from a preview ("peek") that only this phone
/// can open. The format is `sealPeek` in shared/chat/protocol.ts.
///
/// The app keeps one keychain item for the notification extension: for each
/// chat that notifies this phone and shows something, the mailbox's peek key,
/// what to show, and who may sign previews there (`PreviewKeys` in
/// shared/chat/client.ts). It's readable after the first unlock, so a locked
/// phone can show previews, and never leaves this phone.
///
/// Compiled into both the app and the notification extension.
enum NotificationPreviews {
    struct Member: Codable {
        /// Member id in the chat.
        var id: String
        /// Their chat identity's Ed25519 key, base64url.
        var key: String
        /// What the app calls them. Missing when names are hidden.
        var name: String?
    }

    struct Chat: Codable {
        /// Groups this chat's notifications (only ever on this phone).
        var thread: String
        /// This phone's mailbox in the chat.
        var box: String
        /// The mailbox's X25519 peek secret, base64url.
        var secret: String
        var name: Bool
        var text: Bool
        var members: [Member]
    }

    struct Opened {
        var chat: Chat
        var sender: Member
        var text: String
        /// The message's own ref (the same on every phone), to find it again.
        var message: String
    }

    private struct Peek: Codable {
        var m: String
        var t: String
        var r: String
        var s: String
    }

    static let plaintextLength = 400
    static let peekLength = 32 + plaintextLength + 16
    private static let service = "app.chatter.notification-previews"
    private static let account = "chats"

    // MARK: - Opening

    /// The preview `peek` that came with the message sent as `ref`, if it's
    /// for one of `chats` and signed by a member of that chat.
    static func open(peek: String, ref: String, chats: [Chat]) -> Opened? {
        guard let bytes = base64url(peek), bytes.count == peekLength else { return nil }
        let epk = bytes.prefix(32)
        let sealed = bytes.dropFirst(32)
        for chat in chats {
            guard let plaintext = try? unseal(epk: epk, sealed: sealed, ref: ref, secret: chat.secret),
                let json = unpad(plaintext),
                let peek = try? JSONDecoder().decode(Peek.self, from: json),
                let sender = chat.members.first(where: { $0.id == peek.m }),
                verify(peek, box: chat.box, ref: ref, key: sender.key)
            else { continue }
            return Opened(chat: chat, sender: sender, text: peek.t, message: peek.r)
        }
        return nil
    }

    private static func unseal(epk: Data, sealed: Data, ref: String, secret: String) throws -> Data {
        guard let raw = base64url(secret) else { throw CocoaError(.coderInvalidValue) }
        let key = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: raw)
        let ephemeral = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: epk)
        let info = lp(label("peek"), epk, key.publicKey.rawRepresentation, Data(ref.utf8))
        let shared = try key.sharedSecretFromKeyAgreement(with: ephemeral)
        let okm = shared.hkdfDerivedSymmetricKey(
            using: SHA256.self, salt: Data(count: 32), sharedInfo: info, outputByteCount: 44
        ).withUnsafeBytes { Data($0) }
        let box = try AES.GCM.SealedBox(
            nonce: AES.GCM.Nonce(data: okm.suffix(12)),
            ciphertext: sealed.dropLast(16),
            tag: sealed.suffix(16)
        )
        return try AES.GCM.open(box, using: SymmetricKey(data: okm.prefix(32)), authenticating: info)
    }

    /// ISO/IEC 7816-4 padding: the JSON, 0x80, then zeros.
    private static func unpad(_ padded: Data) -> Data? {
        guard let end = padded.lastIndex(where: { $0 != 0 }), padded[end] == 0x80 else { return nil }
        return padded[padded.startIndex..<end]
    }

    private static func verify(_ peek: Peek, box: String, ref: String, key: String) -> Bool {
        guard let raw = base64url(key), let signature = base64url(peek.s),
            let signer = try? Curve25519.Signing.PublicKey(rawRepresentation: raw)
        else { return false }
        let message = lp(
            label("peek-sig"), Data(box.utf8), Data(ref.utf8), Data(peek.m.utf8),
            Data(peek.t.utf8), Data(peek.r.utf8)
        )
        return signer.isValidSignature(signature, for: message)
    }

    private static func label(_ purpose: String) -> Data { Data("Chatter-chat-v1/\(purpose)".utf8) }

    /// Each part with its length first (4 bytes, big-endian), as `lp` in shared/e2ee/bytes.ts.
    private static func lp(_ parts: Data...) -> Data {
        var out = Data()
        for part in parts {
            withUnsafeBytes(of: UInt32(part.count).bigEndian) { out.append(contentsOf: $0) }
            out.append(part)
        }
        return out
    }

    static func base64url(_ text: String) -> Data? {
        var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        return Data(base64Encoded: base64)
    }

    // MARK: - Keychain

    /// The app group doubles as a keychain access group shared by the app and its extensions.
    private static var accessGroup: String? {
        Bundle.main.object(forInfoDictionaryKey: "ChatterAppGroup") as? String
    }

    private static var query: [CFString: Any] {
        var query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account,
        ]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

    static func load() -> [Chat] {
        var search = query
        search[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess,
            let data = result as? Data
        else { return [] }
        return (try? JSONDecoder().decode([Chat].self, from: data)) ?? []
    }

    /// Replaces what the extension knows. Checked first, so a bad record never lands.
    static func save(_ json: Data) throws {
        _ = try JSONDecoder().decode([Chat].self, from: json)
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData: json] as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw KeychainError(status: status) }
        var new = query
        new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        new[kSecValueData] = json
        let added = SecItemAdd(new as CFDictionary, nil)
        guard added == errSecSuccess else { throw KeychainError(status: added) }
    }

    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError(status: status)
        }
    }

    struct KeychainError: LocalizedError {
        let status: OSStatus
        var errorDescription: String? {
            let detail = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
            return "The iPhone's Keychain didn't respond (\(detail))."
        }
    }
}
