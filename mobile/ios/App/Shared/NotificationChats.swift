import CryptoKit
import Foundation
import Security

/// Which chat a notification is about. A notification carries nothing about
/// the message, only its mailbox ref and a `ring` that the chat's ring key
/// turns that ref into (`ringFor` in shared/chat/protocol.ts). The app keeps
/// one keychain item for the notification extension: for each chat that
/// notifies this phone, its notification tag and ring keys (`notificationChats`
/// in shared/chat/client.ts). It's readable after the first unlock, so a
/// locked phone can tell, and never leaves this phone.
///
/// Compiled into both the app and the notification extension.
enum NotificationChats {
    struct Chat: Codable {
        /// Groups this chat's notifications (only ever on this phone).
        var thread: String
        /// This phone's mailbox's ring key on each of the chat's boards, base64url.
        var rings: [String]
    }

    private static let service = "app.chatter.notification-chats"
    private static let account = "chats"
    /// What earlier versions kept: keys for previews of who wrote and what.
    private static let oldService = "app.chatter.notification-previews"

    // MARK: - Finding the chat

    /// The chat whose ring key turns `ref` into `ring`, if it's one of `chats`.
    static func chat(ref: String, ring: String, chats: [Chat]) -> Chat? {
        chats.first { chat in chat.rings.contains { ringFor(key: $0, ref: ref) == ring } }
    }

    /// `ringFor` in shared/chat/protocol.ts: HKDF-SHA256 of the ring key,
    /// with 32 zero bytes of salt and "Chatter-chat-v1/ring-message/<ref>".
    static func ringFor(key: String, ref: String) -> String? {
        guard let raw = base64url(key) else { return nil }
        let derived = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: raw),
            salt: Data(count: 32),
            info: Data("Chatter-chat-v1/ring-message/\(ref)".utf8),
            outputByteCount: 32
        )
        return derived.withUnsafeBytes { toBase64url(Data($0)) }
    }

    static func base64url(_ text: String) -> Data? {
        var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        return Data(base64Encoded: base64)
    }

    /// Base64url without padding, as `toB64` in shared/e2ee/bytes.ts.
    static func toBase64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // MARK: - Keychain

    /// The app group doubles as a keychain access group shared by the app and its extensions.
    private static var accessGroup: String? {
        Bundle.main.object(forInfoDictionaryKey: "ChatterAppGroup") as? String
    }

    private static func query(_ service: String) -> [CFString: Any] {
        var query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account,
        ]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

    static func load() -> [Chat] {
        var search = query(service)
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
        // The preview keys earlier versions left go for good.
        SecItemDelete(query(oldService) as CFDictionary)
        let status = SecItemUpdate(query(service) as CFDictionary, [kSecValueData: json] as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw KeychainError(status: status) }
        var new = query(service)
        new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        new[kSecValueData] = json
        let added = SecItemAdd(new as CFDictionary, nil)
        guard added == errSecSuccess else { throw KeychainError(status: added) }
    }

    static func clear() throws {
        SecItemDelete(query(oldService) as CFDictionary)
        let status = SecItemDelete(query(service) as CFDictionary)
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
