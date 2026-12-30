import Capacitor
import CommonCrypto
import CryptoKit
import LocalAuthentication
import UIKit

/// Two optional things kept in the iPhone's Keychain. Neither is ever synced,
/// or restored to another phone.
///
/// - The PIN lock: a random key that seals the page's local data (see
///   frontend/lib/e2ee/keystore.ts), itself encrypted with the PIN. Wrong
///   guesses are counted here, and the key is deleted after `maxTries`.
/// - The saved password, released by Face ID, Touch ID or the passcode.
///
/// It also tells the notification extension which chats notify this phone (NotificationChats).
@objc(SecureStorePlugin)
final class SecureStorePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "SecureStorePlugin"
    let jsName = "SecureStore"
    let pluginMethods: [CAPPluginMethod] = [
        "pinKey", "createPin", "unlockPin", "changePin", "removePin",
        "passwordStatus", "savePassword", "readPassword", "removePassword",
        "readSession", "saveSession", "removeSession",
        "saveNotificationChats", "removeNotificationChats",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private static let pinService = "app.chatter.pin"
    private static let passwordService = "app.chatter.password"
    private static let sessionService = "app.chatter.session"
    /// One session per install: the server's cookies, whoever is signed in.
    private static let sessionAccount = "server"
    private static let installedKey = "chatterSecureStoreInstalled"
    private static let maxTries = 10
    private static let rounds: UInt32 = 600_000

    /// One thing at a time, so guesses can't race past the counter.
    private let queue = DispatchQueue(label: "app.chatter.secure-store")
    private let lock = NSLock()
    /// Unlocked keys by account, so a page reload doesn't ask for the PIN again.
    private var unlocked: [String: Data] = [:]

    private struct PinRecord: Codable {
        var salt: Data
        var sealedKey: Data
        var tries = 0
    }

    private struct KeychainError: LocalizedError {
        let status: OSStatus
        var errorDescription: String? {
            let detail = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
            return "The iPhone's Keychain didn't respond (\(detail)). Try again."
        }
    }

    /// Keychain items outlive the app. Start clean after a reinstall.
    override func load() {
        DispatchQueue.main.async {
            // Before the first unlock after a restart, settings read as empty.
            guard UIApplication.shared.isProtectedDataAvailable,
                !UserDefaults.standard.bool(forKey: Self.installedKey)
            else { return }
            self.queue.sync {
                for service in [Self.pinService, Self.passwordService, Self.sessionService] {
                    SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
                }
                try? NotificationChats.clear()
                ReadyMail.forget()
                DeviceMailboxes.forget()
            }
            UserDefaults.standard.set(true, forKey: Self.installedKey)
        }
    }

    // MARK: - For the view controller

    /// Whether a PIN is on and its messages are unlocked right now.
    var isUnlocked: Bool { lock.withLock { !unlocked.isEmpty } }

    func lockNow() { lock.withLock { unlocked.removeAll() } }

    // MARK: - PIN

    /// `exists` is false only when there is certainly no PIN: errors reject.
    @objc func pinKey(_ call: CAPPluginCall) {
        run(call) { account in
            let exists = try self.record(account) != nil
            let key = self.lock.withLock { self.unlocked[account] }
            return ["exists": exists, "key": (exists ? key?.base64EncodedString() : nil) ?? NSNull()]
        }
    }

    @objc func createPin(_ call: CAPPluginCall) {
        guard let pin = pin(call, "pin") else { return }
        run(call) { account in
            let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            try self.save(try self.seal(key, pin), account)
            self.lock.withLock { self.unlocked[account] = key }
            return ["key": key.base64EncodedString()]
        }
    }

    @objc func unlockPin(_ call: CAPPluginCall) {
        guard let pin = pin(call, "pin") else { return }
        run(call) { account in
            let (key, left) = try self.open(account, pin)
            return ["key": key?.base64EncodedString() ?? NSNull(), "triesLeft": left]
        }
    }

    @objc func changePin(_ call: CAPPluginCall) {
        guard let current = pin(call, "current"), let pin = pin(call, "pin") else { return }
        run(call) { account in
            let (key, left) = try self.open(account, current)
            if let key { try self.save(try self.seal(key, pin), account) }
            return ["key": key?.base64EncodedString() ?? NSNull(), "triesLeft": left]
        }
    }

    @objc func removePin(_ call: CAPPluginCall) {
        run(call) { account in
            try self.delete(Self.pinService, account)
            return [:]
        }
    }

    private func pin(_ call: CAPPluginCall, _ name: String) -> String? {
        if let pin = call.getString(name), pin.range(of: "^[0-9]{4,6}$", options: .regularExpression) != nil {
            return pin
        }
        call.reject("A PIN is 4 to 6 digits")
        return nil
    }

    /// The key if `pin` is right. The guess is counted before it's checked,
    /// so quitting the app halfway doesn't give it back.
    private func open(_ account: String, _ pin: String) throws -> (Data?, Int) {
        guard var record = try record(account) else { return (nil, 0) }
        guard record.tries < Self.maxTries else {
            try delete(Self.pinService, account)
            return (nil, 0)
        }
        record.tries += 1
        try save(record, account)

        let box = try AES.GCM.SealedBox(combined: record.sealedKey)
        if let key = try? AES.GCM.open(box, using: try stretch(pin, record.salt)) {
            record.tries = 0
            try save(record, account)
            lock.withLock { unlocked[account] = key }
            return (key, Self.maxTries)
        }
        let left = Self.maxTries - record.tries
        if left == 0 { try delete(Self.pinService, account) }
        return (nil, left)
    }

    private func seal(_ key: Data, _ pin: String) throws -> PinRecord {
        let salt = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        return PinRecord(salt: salt, sealedKey: try AES.GCM.seal(key, using: try stretch(pin, salt)).combined!)
    }

    private func stretch(_ pin: String, _ salt: Data) throws -> SymmetricKey {
        var out = [UInt8](repeating: 0, count: 32)
        let status = CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2), pin, pin.utf8.count, [UInt8](salt), salt.count,
            CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), Self.rounds, &out, out.count)
        guard status == kCCSuccess else { throw KeychainError(status: errSecInternalError) }
        return SymmetricKey(data: out)
    }

    // MARK: - Saved password

    /// Doesn't prompt. `available` needs a passcode on the iPhone.
    @objc func passwordStatus(_ call: CAPPluginCall) {
        run(call) { account in
            let context = LAContext()
            context.interactionNotAllowed = true
            var query = self.item(Self.passwordService, account)
            query[kSecUseAuthenticationContext] = context
            let status = SecItemCopyMatching(query as CFDictionary, nil)
            return [
                "available": LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil),
                "saved": status == errSecSuccess || status == errSecInteractionNotAllowed,
            ]
        }
    }

    @objc func savePassword(_ call: CAPPluginCall) {
        guard let password = call.getString("password"), !password.isEmpty else {
            call.reject("Expected a password")
            return
        }
        run(call) { account in
            guard let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .userPresence, nil)
            else { throw KeychainError(status: errSecParam) }
            // Replaced, not updated: updating would prompt.
            try self.delete(Self.passwordService, account)
            var item = self.item(Self.passwordService, account)
            item[kSecAttrAccessControl] = access
            item[kSecValueData] = Data(password.utf8)
            try self.check(SecItemAdd(item as CFDictionary, nil))
            return [:]
        }
    }

    /// Shows Face ID, Touch ID or the passcode. No password if it's dismissed.
    @objc func readPassword(_ call: CAPPluginCall) {
        // Not on the shared queue: this waits for the person.
        run(call, on: .global(qos: .userInitiated)) { account in
            let context = LAContext()
            context.localizedReason = "Use your saved Chatter password"
            var query = self.item(Self.passwordService, account)
            query[kSecUseAuthenticationContext] = context
            query[kSecReturnData] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecUserCanceled || status == errSecAuthFailed || status == errSecItemNotFound {
                return ["password": NSNull()]
            }
            try self.check(status)
            return ["password": (result as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? NSNull()]
        }
    }

    @objc func removePassword(_ call: CAPPluginCall) {
        run(call) { account in
            try self.delete(Self.passwordService, account)
            return [:]
        }
    }

    // MARK: - Server session

    /// The server's cookies (session, remember-me, CSRF token) as the page's
    /// JSON jar. The bundled app's origin can't hold them as cookies (see
    /// frontend/lib/session_jar.ts). Read on every launch, so no Face ID;
    /// never synced or restored to another phone.
    @objc func readSession(_ call: CAPPluginCall) {
        run(call, account: Self.sessionAccount) { account in
            var query = self.item(Self.sessionService, account)
            query[kSecReturnData] = true
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound { return ["jar": NSNull()] }
            try self.check(status)
            return ["jar": (result as? Data).flatMap { String(data: $0, encoding: .utf8) } ?? NSNull()]
        }
    }

    @objc func saveSession(_ call: CAPPluginCall) {
        guard let jar = call.getString("jar") else {
            call.reject("Expected a jar")
            return
        }
        run(call, account: Self.sessionAccount) { account in
            let query = self.item(Self.sessionService, account)
            let data = Data(jar.utf8)
            let status = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
            guard status == errSecItemNotFound else {
                try self.check(status)
                return [:]
            }
            var new = query
            // Readable after the first unlock, so a notification tap can open the app signed in.
            new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            new[kSecValueData] = data
            try self.check(SecItemAdd(new as CFDictionary, nil))
            return [:]
        }
    }

    @objc func removeSession(_ call: CAPPluginCall) {
        run(call, account: Self.sessionAccount) { account in
            try self.delete(Self.sessionService, account)
            return [:]
        }
    }

    // MARK: - Notification chats

    /// What the notification extension needs to tell which chat a notification
    /// is about (`notificationChats` in shared/chat/client.ts), replacing what it had.
    @objc func saveNotificationChats(_ call: CAPPluginCall) {
        guard let chats = call.getString("chats") else {
            call.reject("Expected chats")
            return
        }
        run(call, account: "notification-chats") { _ in
            try NotificationChats.save(Data(chats.utf8))
            return [:]
        }
    }

    @objc func removeNotificationChats(_ call: CAPPluginCall) {
        run(call, account: "notification-chats") { _ in
            try NotificationChats.clear()
            return [:]
        }
    }

    private func run(
        _ call: CAPPluginCall, account fixed: String? = nil, on queue: DispatchQueue? = nil,
        _ work: @escaping (String) throws -> [String: Any]
    ) {
        guard let account = fixed ?? call.getString("account"), !account.isEmpty else {
            call.reject("Expected an account")
            return
        }
        DispatchQueue.main.async {
            guard let site = self.bridge?.config.serverURL, let page = self.bridge?.webView?.url,
                page.scheme == site.scheme, page.host == site.host, page.port == site.port
            else {
                call.reject("Only available on the app's own site")
                return
            }
            (queue ?? self.queue).async {
                do { call.resolve(try work(account)) } catch {
                    // Before the first unlock after a restart: it's there, only not readable yet.
                    let locked = (error as? KeychainError)?.status == errSecInteractionNotAllowed
                    call.reject(error.localizedDescription, locked ? "LOCKED" : nil)
                }
            }
        }
    }

    private func item(_ service: String, _ account: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
    }

    private func check(_ status: OSStatus) throws {
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    private func delete(_ service: String, _ account: String) throws {
        let status = SecItemDelete(item(service, account) as CFDictionary)
        if status != errSecItemNotFound { try check(status) }
        if service == Self.pinService { lock.withLock { unlocked[account] = nil } }
    }

    private func record(_ account: String) throws -> PinRecord? {
        var query = item(Self.pinService, account)
        query[kSecReturnData] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        try check(status)
        guard let data = result as? Data else { throw KeychainError(status: errSecDecode) }
        return try JSONDecoder().decode(PinRecord.self, from: data)
    }

    private func save(_ record: PinRecord, _ account: String) throws {
        let data = try JSONEncoder().encode(record)
        let query = item(Self.pinService, account)
        let status = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
        guard status == errSecItemNotFound else { return try check(status) }
        var new = query
        new[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        new[kSecValueData] = data
        try check(SecItemAdd(new as CFDictionary, nil))
    }
}
