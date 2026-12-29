import Capacitor
import Foundation
import Security
import UIKit

/// Mail that's on the iPhone before the app opens.
///
/// Fetches the Inbox (its first page, and its newest messages whole) from
/// GET /api/mail/ready and keeps it in one file, for the page to show at once
/// (frontend/mail/lib/ready_mail.ts). It runs without the page, since iOS
/// may start the app in the background with none:
///
/// - when the server says there's new mail, with a silent notification
///   (AppDelegate.swift);
/// - now and then, when iOS lets the app refresh (BackgroundSender);
/// - when the app is left, so the file has what was read or moved in it.
///
/// None of these happen after the person swipes the app away, until they
/// open it again: iOS doesn't start an app that was closed that way.
///
/// It uses a key of its own, not the app's session (MailDeviceService on the
/// server says why). Nothing here is ever logged.
@MainActor
final class MailFetcher {
    static let shared = MailFetcher()

    enum Outcome { case changed, same, failed }

    /// iOS gives about 30 seconds in the background.
    private static let timeout: TimeInterval = 20

    /// Keeps nothing on disk: no cookies, and no cache that would hold mail unprotected.
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = timeout
        // Not in Low Data Mode: opening the app loads mail anyway.
        config.allowsConstrainedNetworkAccess = false
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    private var running: Task<Outcome, Never>?

    /// Asked again meanwhile, the fetch under way answers both.
    @discardableResult
    func fetch() async -> Outcome {
        if let running { return await running.value }
        let task = Task { await self.fetchNow() }
        running = task
        let outcome = await task.value
        running = nil
        return outcome
    }

    private func fetchNow() async -> Outcome {
        guard let access = ReadyMail.access, let url = URL(string: "/api/mail/ready", relativeTo: access.server)
        else { return .failed }
        var request = URLRequest(url: url, timeoutInterval: Self.timeout)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(access.key)", forHTTPHeaderField: "Authorization")
        if let etag = ReadyMail.etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }

        guard let (data, response) = try? await Self.session.data(for: request),
            let reply = response as? HTTPURLResponse
        else { return .failed }
        // Signed out, or someone else signed in, while it was on its way.
        guard ReadyMail.access == access else { return .failed }

        switch reply.statusCode {
        case 200:
            // A Wi-Fi sign-in page also answers 200, but isn't this account's mail.
            guard let mail = try? JSONDecoder().decode(Mail.self, from: data), mail.account == access.account
            else { return .failed }
            let etag = reply.value(forHTTPHeaderField: "ETag")
            do { try ReadyMail.save(data, etag: etag, unread: mail.unread) } catch { return .failed }
            IconBadge.mailFetched(server: mail.unread)
            return .changed
        case 304:
            ReadyMail.stillCurrent()
            IconBadge.mailFetched(server: ReadyMail.unread)
            return .same
        case 401:
            // Signed out elsewhere, or not opened for 90 days: the mail goes too.
            ReadyMail.forget()
            IconBadge.mailFetched(server: 0)
            return .failed
        default:
            return .failed
        }
    }

    /// What this needs to know of it. The page reads the rest.
    private struct Mail: Decodable {
        struct Folder: Decodable { var unread: Int }
        var account: Int
        var folders: [String: Folder]?

        /// In the unified Inbox.
        var unread: Int? { folders?["inbox"]?.unread }
    }

    /// The key only ever goes to the server it's for.
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }
}

/// The mail kept ready, and the key it's fetched with.
///
/// The key is in the Keychain, readable after the first unlock, so a locked
/// phone can fetch. The mail is in a file that a locked phone can write but
/// not read (`completeUnlessOpen`), left out of backups. Both go when the
/// person signs out (see `forget`).
enum ReadyMail {
    struct Access: Codable, Equatable {
        /// The Chatter server (`plugins.ReadyMail.server` in capacitor.config.ts).
        var server: URL
        var account: Int
        var key: String
    }

    private static let service = "app.chatter.ready-mail"
    private static let etagKey = "chatterReadyMailETag"
    private static let checkedAtKey = "chatterReadyMailCheckedAt"
    private static let unreadKey = "chatterReadyMailUnread"

    // MARK: - The key

    private static var item: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: "key"]
    }

    /// Nil when this phone doesn't fetch mail (or hasn't been unlocked since it started).
    static var access: Access? {
        var query = item
        query[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data
        else { return nil }
        return try? JSONDecoder().decode(Access.self, from: data)
    }

    /// Starts fetching for an account, forgetting the one before.
    static func begin(_ access: Access) -> Bool {
        forget()
        guard let data = try? JSONEncoder().encode(access) else { return false }
        var new = item
        new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        new[kSecValueData] = data
        return SecItemAdd(new as CFDictionary, nil) == errSecSuccess
    }

    static func forget() {
        SecItemDelete(item as CFDictionary)
        try? FileManager.default.removeItem(at: folder)
        UserDefaults.standard.removeObject(forKey: etagKey)
        UserDefaults.standard.removeObject(forKey: checkedAtKey)
        UserDefaults.standard.removeObject(forKey: unreadKey)
    }

    // MARK: - The mail

    private static var folder: URL {
        URL.applicationSupportDirectory.appending(path: "ReadyMail", directoryHint: .isDirectory)
    }
    private static var file: URL { folder.appending(path: "mail.json", directoryHint: .notDirectory) }

    /// How many in the mail kept here are unread, for the app's icon: a locked phone can't read the mail.
    static var unread: Int? { UserDefaults.standard.object(forKey: unreadKey) as? Int }

    /// What the server called the mail kept here, if it's still here. Nil also when an
    /// earlier version of the app fetched it, which didn't count what's unread.
    static var etag: String? {
        guard FileManager.default.fileExists(atPath: file.path), unread != nil else { return nil }
        return UserDefaults.standard.string(forKey: etagKey)
    }

    /// When the mail kept here was last known to be the server's (ms since 1970).
    static var checkedAt: Double { UserDefaults.standard.double(forKey: checkedAtKey) }

    static func stillCurrent() {
        UserDefaults.standard.set(Date().timeIntervalSince1970 * 1000, forKey: checkedAtKey)
    }

    static func save(_ mail: Data, etag: String?, unread: Int?) throws {
        var directory = folder
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)

        // Locked, the old file can't be opened, so a new one takes its place.
        let new = folder.appending(path: "new.json", directoryHint: .notDirectory)
        try? FileManager.default.removeItem(at: new)
        try mail.write(to: new, options: .completeFileProtectionUnlessOpen)
        guard rename(new.path, file.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
        UserDefaults.standard.set(etag, forKey: etagKey)
        UserDefaults.standard.set(unread, forKey: unreadKey)
        stillCurrent()
    }

    /// Nil while the phone is locked.
    static func read() -> String? {
        (try? Data(contentsOf: file)).flatMap { String(data: $0, encoding: .utf8) }
    }
}

/// How the page gets the mail, and turns fetching on and off (frontend/mail/lib/ready_mail.ts).
@objc(ReadyMailPlugin)
final class ReadyMailPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ReadyMailPlugin"
    let jsName = "ReadyMail"
    let pluginMethods: [CAPPluginMethod] = ["status", "begin", "read", "forget"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    /// Whose mail this phone fetches, or null.
    @objc func status(_ call: CAPPluginCall) {
        ownSite(call) { call.resolve(["account": ReadyMail.access?.account ?? NSNull()]) }
    }

    /// Starts fetching with a new key, the first time right away.
    @objc func begin(_ call: CAPPluginCall) {
        guard let account = call.getInt("account"), let key = call.getString("key"), let server = chatterServer else {
            call.reject("Expected an account and a key")
            return
        }
        ownSite(call) {
            guard ReadyMail.begin(ReadyMail.Access(server: server, account: account, key: key)) else {
                call.reject("The iPhone's Keychain didn't respond")
                return
            }
            Task { @MainActor in await MailFetcher.shared.fetch() }
            call.resolve()
        }
    }

    /// The mail (as the server's JSON), and when it was last known to be current.
    @objc func read(_ call: CAPPluginCall) {
        ownSite(call) {
            DispatchQueue.global(qos: .userInitiated).async {
                let at = ReadyMail.checkedAt
                call.resolve(["mail": ReadyMail.read() ?? NSNull(), "at": at])
            }
        }
    }

    @objc func forget(_ call: CAPPluginCall) {
        ownSite(call) {
            ReadyMail.forget()
            call.resolve()
        }
    }

    /// Only for the app's own page, as with SecureStorePlugin.
    private func ownSite(_ call: CAPPluginCall, _ work: @escaping () -> Void) {
        DispatchQueue.main.async {
            guard let site = self.bridge?.config.serverURL, let page = self.bridge?.webView?.url,
                page.scheme == site.scheme, page.host == site.host, page.port == site.port
            else {
                call.reject("Only available on the app's own site")
                return
            }
            work()
        }
    }
}
