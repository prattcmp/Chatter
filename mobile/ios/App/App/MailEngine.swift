import AuthenticationServices
import Capacitor
import CryptoKit
import Foundation
import JavaScriptCore
import Security
import UIKit

/// Capacitor has a JSValue too: here it's always JavaScriptCore's.
private typealias JSValue = JavaScriptCore.JSValue

/// Private mailboxes: this iPhone fetches and sends from them itself, and
/// shares what it has with the person's other devices through a vault that the
/// Chatter server can't read.
///
/// The mail code is the same as the desktop app's (shared/mail/device), built
/// into one script (mobile/engine) that runs in a JavaScriptCore context of
/// its own, not in the page: it works in the background, with no page, and
/// nothing on the page can reach a mailbox's sign-in. Swift gives it what
/// JavaScript can't do alone (mobile/engine/native.ts), and does the rest
/// here: what's kept, when to look, and when something waits to be sent.
///
/// Nothing here is ever logged.
@MainActor
final class MailEngine {
    static let shared = MailEngine()

    /// How this app is registered with Google and Microsoft (`plugins.MailEngine`
    /// in capacitor.config.ts), as the engine takes it. Kept for when iOS starts
    /// the app in the background, with no page. They aren't secrets.
    var clientIds = UserDefaults.standard.dictionary(forKey: clientIdsKey) as? [String: String] ?? [:] {
        didSet { UserDefaults.standard.set(clientIds, forKey: Self.clientIdsKey) }
    }
    private static let clientIdsKey = "chatterMailClientIds"
    private var apps: String {
        json(clientIds.mapValues { ["clientId": $0] }) ?? "{}"
    }

    private let script = MailScript()

    /// Runs a job that needs no mailbox this phone has.
    func run(_ job: [String: Any]) async -> MailScript.Done {
        guard let text = json(job) else { return .failed }
        return await script.run(job: text, apps: apps, server: DeviceMailboxes.read()?.server)
    }

    /// Runs a job on a mailbox this phone is signed in to.
    func run(_ job: [String: Any], on mailbox: String) async -> MailScript.Done {
        guard let access = DeviceMailboxes.read()?.mailboxes[mailbox], let parsed = object(access) else {
            return .init(problem: "This iPhone isn’t signed in to that mailbox.")
        }
        var whole = job
        whole["access"] = parsed
        let done = await run(whole)
        if let token = done.refreshToken {
            // Microsoft gives a new one each time, and the old one ends.
            DeviceMailboxes.change { kept in
                guard kept.mailboxes[mailbox] == access else { return }
                var renewed = parsed
                var login = renewed["login"] as? [String: Any] ?? [:]
                login["refreshToken"] = token
                renewed["login"] = login
                if let text = json(renewed) { kept.mailboxes[mailbox] = text }
            }
        }
        return done
    }

    // MARK: - Turns

    /// A turn at a mailbox (shared/mail/device/jobs.ts): sends what's due, and
    /// unless `onlySend`, fetches too: with `inbox`, only from there, as someone
    /// is waiting for it, and from the list they have open.
    struct Turn {
        var older = false
        var inbox = false
        var open: String?
        var onlySend = false
        var until: Date?
        /// It does without folders other than the Inbox.
        var spares: Bool { inbox || onlySend }
    }
    /// One at a time for each mailbox. Asked again meanwhile, one more follows,
    /// for all who asked. For someone waiting for the Inbox, the one before it is
    /// cut short.
    private var turning: [String: Task<MailScript.Done, Never>] = [:]
    private var following: [String: (ask: Turn, task: Task<MailScript.Done, Never>)] = [:]

    func turn(_ mailbox: String, _ ask: Turn) async -> MailScript.Done {
        if ask.inbox, turning[mailbox] != nil {
            Task { _ = await self.run(["kind": "hurry", "mailbox": mailbox]) }
        }
        if let next = following[mailbox] {
            following[mailbox]!.ask.inbox = next.ask.spares && ask.spares
            following[mailbox]!.ask.open = ask.open ?? next.ask.open
            following[mailbox]!.ask.older = next.ask.older || ask.older
            following[mailbox]!.ask.onlySend = next.ask.onlySend && ask.onlySend
            // As long as whoever has the most time.
            following[mailbox]!.ask.until = next.ask.until.flatMap { a in ask.until.map { max(a, $0) } }
            return await next.task.value
        }
        if let now = turning[mailbox] {
            let task = Task { () -> MailScript.Done in
                _ = await now.value
                let wanted = self.following.removeValue(forKey: mailbox)?.ask ?? ask
                return await self.begin(mailbox, wanted)
            }
            following[mailbox] = (ask, task)
            return await task.value
        }
        return await begin(mailbox, ask)
    }

    private func begin(_ mailbox: String, _ ask: Turn) async -> MailScript.Done {
        let task = Task { await self.take(mailbox, ask) }
        turning[mailbox] = task
        let done = await task.value
        if turning[mailbox] == task { turning[mailbox] = nil }
        return done
    }

    private func take(_ mailbox: String, _ ask: Turn) async -> MailScript.Done {
        guard let vault = DeviceMailboxes.read()?.vault.flatMap(object) else {
            return .init(problem: "Open the Email tab and unlock your messages to fetch mail here.")
        }
        var job: [String: Any] = [
            "kind": "turn", "mailbox": mailbox, "vault": vault, "older": ask.older, "inbox": ask.inbox,
            "onlySend": ask.onlySend,
        ]
        if let open = ask.open { job["open"] = open }
        if let until = ask.until { job["until"] = until.timeIntervalSince1970 * 1000 }
        let before = due[mailbox]
        let done = await run(job, on: mailbox)
        let outcome = done.result.flatMap(object)
        if let unread = outcome?["unread"] as? Int { IconBadge.mailFetched(own: unread) }
        // The page had something new to send meanwhile: this turn may not have seen it.
        if let now = due[mailbox], now != before { return done }
        let sent = outcome?["sent"] as? [[String: Any]] ?? []
        let troubled = done.problem != nil || sent.contains { $0["state"] as? String == "waiting" }
        let next =
            outcome == nil
            ? before?.at : (outcome?["next"] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) }
        due[mailbox] = next.map {
            // What couldn't go is tried again shortly. The vault says at each
            // attempt which of the person's devices sends.
            Due(at: troubled ? max($0, Date().addingTimeInterval(Self.retry)) : $0, troubled: troubled)
        }
        lookAgain()
        return done
    }

    /// In the background: what waits goes out, and new mail comes in, in the
    /// little time iOS gives.
    func work(for seconds: TimeInterval) async {
        guard let kept = DeviceMailboxes.read(), !kept.mailboxes.isEmpty else { return }
        let until = Date().addingTimeInterval(seconds)
        await withTaskGroup(of: Void.self) { group in
            for mailbox in kept.mailboxes.keys {
                group.addTask { _ = await self.turn(mailbox, Turn(until: until)) }
            }
        }
    }

    // MARK: - Sending

    private struct Due: Equatable {
        var at: Date
        /// The last try went wrong.
        var troubled = false
    }
    /// When each mailbox next has something to send.
    private var due: [String: Due] = [:]
    private var alarm: Task<Void, Never>?
    private static let retry: TimeInterval = 30

    /// The page says so, in seconds from now; nil: there's nothing any more.
    func sends(_ mailbox: String, in seconds: TimeInterval?) {
        due[mailbox] = seconds.map {
            Due(at: Date().addingTimeInterval(max(0, $0)), troubled: due[mailbox]?.troubled ?? false)
        }
        lookAgain()
    }

    /// Signed out of Chatter.
    func forget() {
        due = [:]
        alarm?.cancel()
        script.forget()
    }

    /// Whether anything goes within `seconds`, or may be just going.
    func sendsSoon(within seconds: TimeInterval) -> Bool {
        let until = Date().addingTimeInterval(seconds)
        return due.values.contains { !$0.troubled && $0.at <= until }
    }

    private func lookAgain() {
        alarm?.cancel()
        alarm = nil
        guard let next = due.values.map(\.at).min() else { return }
        alarm = Task { [weak self] in
            // In short steps: one long sleep may stand still while the phone sleeps.
            try? await Task.sleep(for: .seconds(min(max(0.25, next.timeIntervalSinceNow), 10)))
            guard !Task.isCancelled else { return }
            self?.sendDue()
        }
    }

    private func sendDue() {
        for (mailbox, one) in due where one.at <= Date() && turning[mailbox] == nil {
            Task { _ = await self.turn(mailbox, Turn(onlySend: true)) }
        }
        lookAgain()
    }
}

private func json(_ value: Any) -> String? {
    guard JSONSerialization.isValidJSONObject(value), let data = try? JSONSerialization.data(withJSONObject: value)
    else { return nil }
    return String(data: data, encoding: .utf8)
}

private func object(_ text: String) -> [String: Any]? {
    (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
}

// MARK: - What's kept

/// The mailboxes' sign-ins, and what opens the person's vault, in the Keychain:
/// readable after the first unlock, so a locked phone can fetch, and never
/// synced or restored to another phone.
enum DeviceMailboxes {
    struct Kept: Codable {
        /// The Chatter server, and whose account there.
        var server: URL
        var account: Int
        /// JSON (MailVaultKeysText).
        var vault: String?
        /// By their names in the vault, the same on every device. JSON (MailboxAccess).
        var mailboxes: [String: String] = [:]
    }

    private static let item: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: "app.chatter.private-mail",
        kSecAttrAccount: "mailboxes",
    ]

    static func read() -> Kept? {
        var query = item
        query[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data
        else { return nil }
        return try? JSONDecoder().decode(Kept.self, from: data)
    }

    @discardableResult
    static func save(_ kept: Kept) -> Bool {
        guard let data = try? JSONEncoder().encode(kept) else { return false }
        let changed = SecItemUpdate(item as CFDictionary, [kSecValueData: data] as CFDictionary)
        guard changed == errSecItemNotFound else { return changed == errSecSuccess }
        var new = item
        new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        new[kSecValueData] = data
        return SecItemAdd(new as CFDictionary, nil) == errSecSuccess
    }

    /// Changes what's kept, if anything is.
    static func change(_ work: (inout Kept) -> Void) {
        guard var kept = read() else { return }
        work(&kept)
        save(kept)
    }

    /// The phone's copy of the vault goes with them.
    static func forget() {
        SecItemDelete(item as CFDictionary)
        VaultFile.write(nil)
    }
}

/// This phone's copy of the vault, as the engine writes it: sealed, with the
/// key that's in the Keychain. A locked phone can add to it. Not in backups.
enum VaultFile {
    private static var folder: URL {
        URL.applicationSupportDirectory.appending(path: "PrivateMail", directoryHint: .isDirectory)
    }
    private static var file: URL { folder.appending(path: "vault.log", directoryHint: .notDirectory) }

    static func read() -> Data? { try? Data(contentsOf: file) }

    static func append(_ data: Data) -> Bool {
        guard FileManager.default.fileExists(atPath: file.path) else { return write(data) }
        guard let handle = try? FileHandle(forWritingTo: file) else { return false }
        defer { try? handle.close() }
        do {
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
            return true
        } catch {
            return false
        }
    }

    /// Anew, or as it was.
    @discardableResult
    static func write(_ data: Data?) -> Bool {
        guard let data else {
            try? FileManager.default.removeItem(at: folder)
            return true
        }
        do {
            var directory = folder
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            return true
        } catch {
            return false
        }
    }
}

// MARK: - The script

/// The engine's script in its context. Everything that touches JavaScript
/// happens on one queue.
final class MailScript: @unchecked Sendable {
    struct Done: Sendable {
        /// JSON (JobResults).
        var result: String?
        var problem: String?
        var refreshToken: String?

        static let failed = Done(problem: "That didn’t work. Try again.")
    }

    private let queue = DispatchQueue(label: "app.chatter.mail-engine", qos: .userInitiated)
    private var context: JSContext?
    private let sockets = MailSockets()
    /// The Chatter server. Only used on `queue`.
    private var server: URL?

    /// Keeps nothing on disk, and follows no redirects: the sign-ins only ever
    /// go where they're for.
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 60
        return URLSession(configuration: config, delegate: StaysPut(), delegateQueue: nil)
    }()

    func run(job: String, apps: String, server: URL?) async -> Done {
        await withCheckedContinuation { continuation in
            queue.async {
                self.server = server
                guard let context = self.ready(), let run = context.objectForKeyedSubscript("runMail"),
                    !run.isUndefined
                else { return continuation.resume(returning: .failed) }
                var answered = false
                let answer = { (done: Done) -> Void in
                    guard !answered else { return }
                    answered = true
                    continuation.resume(returning: done)
                }
                let done: @convention(block) (JSValue, JSValue, JSValue) -> Void = { problem, result, token in
                    answer(Done(result: result.text, problem: problem.text, refreshToken: token.text))
                }
                run.call(withArguments: [job, apps, done])
                // It threw before it began.
                if context.exception != nil {
                    context.exception = nil
                    answer(.failed)
                }
            }
        }
    }

    /// Closes the vault it has open.
    func forget() {
        queue.async { self.context = nil }
    }

    private func ready() -> JSContext? {
        if let context { return context }
        // Beside the page (mobile/engine/vite.config.ts).
        guard let url = Bundle.main.url(forResource: "mail-engine", withExtension: "js", subdirectory: "public"),
            let source = try? String(contentsOf: url, encoding: .utf8), let new = JSContext()
        else { return nil }
        new.setObject(native(in: new), forKeyedSubscript: "native" as NSString)
        new.evaluateScript(source, withSourceURL: url)
        guard new.exception == nil else { return nil }
        context = new
        return new
    }

    /// mobile/engine/native.ts, in the same order. The blocks run on `queue`,
    /// and so do their answers.
    private func native(in context: JSContext) -> JSValue {
        let native = JSValue(newObjectIn: context)!
        func give(_ name: String, _ block: Any) { native.setObject(block, forKeyedSubscript: name as NSString) }
        let queue = self.queue
        let sockets = self.sockets
        let null = NSNull()

        let connect: @convention(block) (String, Int, Bool, Double, JSValue) -> Void = {
            host, port, secure, timeout, done in
            let id = sockets.open(host: host, port: port, secure: secure, timeout: timeout / 1000)
            // Whether anyone's there shows with the first read (every mail server speaks first).
            queue.async { done.call(withArguments: [null, id]) }
        }
        give("connect", connect)

        let read: @convention(block) (Int, Double, JSValue) -> Void = { id, timeout, done in
            sockets.read(id, timeout: timeout / 1000) { problem, data in
                queue.async { done.call(withArguments: [problem ?? null, data.map { done.bytes($0) } ?? null]) }
            }
        }
        give("read", read)

        let write: @convention(block) (Int, JSValue, JSValue) -> Void = { id, bytes, done in
            sockets.write(id, bytes.data) { problem in
                queue.async { done.call(withArguments: [problem ?? null]) }
            }
        }
        give("write", write)

        let startTls: @convention(block) (Int, JSValue) -> Void = { id, done in
            // Whether that works, too, shows with what's sent next.
            let there = sockets.secure(id)
            queue.async { done.call(withArguments: [there ? null : "closed"]) }
        }
        give("startTls", startTls)

        let close: @convention(block) (Int) -> Void = { id in sockets.close(id) }
        give("close", close)

        let decode: @convention(block) (JSValue, String) -> Any = { bytes, charset in
            Self.decode(bytes.data, charset) ?? null
        }
        give("decode", decode)

        let post: @convention(block) (String, String, JSValue) -> Void = { [weak self] operation, body, done in
            // Nothing says who's asking: no key, and this session has no cookies.
            guard let self, let server = self.server,
                operation.range(of: "^(vault|wake)/[a-z/]+$", options: .regularExpression) != nil,
                let url = URL(string: "/m/\(operation)", relativeTo: server)
            else {
                queue.async { done.call(withArguments: ["signed-out", 0, ""]) }
                return
            }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.httpBody = Data(body.utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            self.ask(request, done)
        }
        give("post", post)

        let readLog: @convention(block) () -> Any = { [weak context] in
            VaultFile.read().map { Self.bytes($0, in: context!) } ?? null
        }
        give("readLog", readLog)

        let appendLog: @convention(block) (JSValue) -> Bool = { bytes in VaultFile.append(bytes.data) }
        give("appendLog", appendLog)

        let writeLog: @convention(block) (JSValue) -> Bool = { bytes in
            VaultFile.write(bytes.isNull ? nil : bytes.data)
        }
        give("writeLog", writeLog)

        let postForm: @convention(block) (String, String, JSValue) -> Void = { [weak self] address, form, done in
            guard let self, let url = URL(string: address), url.scheme == "https",
                ["oauth2.googleapis.com", "login.microsoftonline.com"].contains(url.host)
            else {
                queue.async { done.call(withArguments: ["address", 0, ""]) }
                return
            }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.httpBody = Data(form.utf8)
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            self.ask(request, done)
        }
        give("postForm", postForm)

        let api: @convention(block) (String, String, String, JSValue, JSValue) -> Void = {
            [weak self] method, address, token, body, done in
            guard let self, let url = URL(string: address), url.scheme == "https",
                ["gmail.googleapis.com", "graph.microsoft.com"].contains(url.host)
            else {
                queue.async { done.call(withArguments: ["address", 0, ""]) }
                return
            }
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            if let text = body.text {
                request.httpBody = Data(text.utf8)
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            self.ask(request, done)
        }
        give("api", api)

        let random: @convention(block) (Int) -> JSValue = { [weak context] length in
            var generator = SystemRandomNumberGenerator()
            return Self.bytes(Data((0..<length).map { _ in UInt8.random(in: 0...255, using: &generator) }), in: context!)
        }
        give("random", random)

        let seal: @convention(block) (JSValue, JSValue, JSValue, JSValue) -> JSValue = {
            [weak context] key, iv, plaintext, ad in
            let context = context!
            do {
                let sealed = try AES.GCM.seal(
                    plaintext.data, using: SymmetricKey(data: key.data), nonce: AES.GCM.Nonce(data: iv.data),
                    authenticating: ad.data)
                return Self.bytes(sealed.ciphertext + sealed.tag, in: context)
            } catch {
                // Never anything unsealed: the script gets an exception.
                context.exception = JSValue(newErrorFromMessage: "Sealing failed", in: context)
                return JSValue(undefinedIn: context)
            }
        }
        give("seal", seal)

        let open: @convention(block) (JSValue, JSValue, JSValue, JSValue) -> Any = {
            [weak context] key, iv, sealed, ad in
            let data = sealed.data
            guard data.count >= 16,
                let box = try? AES.GCM.SealedBox(
                    nonce: AES.GCM.Nonce(data: iv.data), ciphertext: data.dropLast(16), tag: data.suffix(16)),
                let opened = try? AES.GCM.open(
                    box, using: SymmetricKey(data: key.data), authenticating: ad.data)
            else { return null }
            return Self.bytes(opened, in: context!)
        }
        give("open", open)
        return native
    }

    private func ask(_ request: URLRequest, _ done: JSValue) {
        let queue = self.queue
        session.dataTask(with: request) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let body = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            let problem: Any = status == 0 ? MailSockets.kind(of: error) : NSNull()
            queue.async { done.call(withArguments: [problem, status, body]) }
        }.resume()
    }

    /// Text in an IANA character set, or nil for one iOS doesn't know (or bytes that aren't in it).
    private static func decode(_ data: Data, _ charset: String) -> String? {
        if charset.lowercased() == "utf-8" || charset.lowercased() == "utf8" { return String(decoding: data, as: UTF8.self) }
        let encoding = CFStringConvertIANACharSetNameToEncoding(charset as CFString)
        guard encoding != kCFStringEncodingInvalidId else { return nil }
        return String(data: data, encoding: .init(rawValue: CFStringConvertEncodingToNSStringEncoding(encoding)))
    }

    /// A Uint8Array with these bytes, which it then owns.
    fileprivate static func bytes(_ data: Data, in context: JSContext) -> JSValue {
        let memory = UnsafeMutableRawPointer.allocate(byteCount: max(data.count, 1), alignment: 8)
        data.copyBytes(to: memory.assumingMemoryBound(to: UInt8.self), count: data.count)
        let array = JSObjectMakeTypedArrayWithBytesNoCopy(
            context.jsGlobalContextRef, kJSTypedArrayTypeUint8Array, memory, data.count,
            { bytes, _ in bytes?.deallocate() }, nil, nil)
        return JSValue(jsValueRef: array, in: context)
    }

    private final class StaysPut: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }
}

extension JSValue {
    /// Its text, or nil for null and undefined.
    fileprivate var text: String? { isNull || isUndefined ? nil : toString() }

    /// A copy of a Uint8Array's bytes. The script only hands over arrays that
    /// have their buffer to themselves (`whole` in mobile/engine/main.ts).
    fileprivate var data: Data {
        guard let context, let ref = context.jsGlobalContextRef, let object = JSValueToObject(ref, jsValueRef, nil),
            let start = JSObjectGetTypedArrayBytesPtr(ref, object, nil)
        else { return Data() }
        return Data(bytes: start, count: JSObjectGetTypedArrayByteLength(ref, object, nil))
    }

    fileprivate func bytes(_ data: Data) -> JSValue { MailScript.bytes(data, in: context) }
}

// MARK: - Connections

/// Connections to mail servers. URLSession's stream tasks can go over to TLS
/// in the middle (STARTTLS), and check the certificate against the host's name
/// as any HTTPS request does.
final class MailSockets: @unchecked Sendable {
    private struct Open {
        var task: URLSessionStreamTask
        /// For the first read: whether anyone's there at all.
        var firstTimeout: TimeInterval?
    }

    private let session = URLSession(configuration: .ephemeral)
    private let lock = NSLock()
    private var open: [Int: Open] = [:]
    private var last = 0

    func open(host: String, port: Int, secure: Bool, timeout: TimeInterval) -> Int {
        let task = session.streamTask(withHostName: host, port: port)
        if secure { task.startSecureConnection() }
        task.resume()
        return lock.withLock {
            last += 1
            open[last] = Open(task: task, firstTimeout: timeout)
            return last
        }
    }

    /// `done` gets what went wrong (MailServerErrorKind), or the next bytes: nil once the server has closed.
    func read(_ id: Int, timeout: TimeInterval, _ done: @escaping @Sendable (String?, Data?) -> Void) {
        let found = lock.withLock { () -> Open? in
            let now = open[id]
            open[id]?.firstTimeout = nil
            return now
        }
        guard let found else { return done("closed", nil) }
        let longest = min(timeout, found.firstTimeout ?? timeout)
        found.task.readData(ofMinLength: 1, maxLength: 256 * 1024, timeout: longest) { data, ended, error in
            if let error { return done(Self.kind(of: error), nil) }
            if let data, !data.isEmpty { return done(nil, data) }
            done(nil, ended ? nil : Data())
        }
    }

    func write(_ id: Int, _ data: Data, _ done: @escaping @Sendable (String?) -> Void) {
        guard let task = lock.withLock({ open[id]?.task }) else { return done("closed") }
        task.write(data, timeout: 120) { error in done(error.map { Self.kind(of: $0) }) }
    }

    func secure(_ id: Int) -> Bool {
        guard let task = lock.withLock({ open[id]?.task }) else { return false }
        task.startSecureConnection()
        return true
    }

    func close(_ id: Int) {
        lock.withLock { open.removeValue(forKey: id) }?.task.cancel()
    }

    static func kind(of error: Error?) -> String {
        guard let error = error as? URLError else { return "closed" }
        switch error.code {
        case .cannotFindHost, .dnsLookupFailed: return "address"
        case .cannotConnectToHost, .notConnectedToInternet: return "refused"
        case .timedOut: return "timeout"
        case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate,
            .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid, .clientCertificateRejected,
            .clientCertificateRequired, .appTransportSecurityRequiresSecureConnection:
            return "tls"
        default: return "closed"
        }
    }
}

// MARK: - The page's side

/// frontend/mail/lib/device_mail.ts (`Engine`) says what each does.
@objc(MailEnginePlugin)
final class MailEnginePlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "MailEnginePlugin"
    let jsName = "MailEngine"
    let pluginMethods: [CAPPluginMethod] = [
        "status", "useKeys", "signIn", "keep", "forget", "turn", "due", "vacation",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    /// Sign-ins the page never came back for go after this long.
    private static let ticketLife: TimeInterval = 10 * 60
    private struct Ticket {
        /// JSON (MailboxAccess).
        var access: String
        var at = Date()
    }
    @MainActor private var tickets: [String: Ticket] = [:]
    @MainActor private var session: ASWebAuthenticationSession?

    override func load() {
        var ids: [String: String] = [:]
        for provider in ["google", "microsoft"] {
            if let id = getConfig().getString(provider), !id.isEmpty { ids[provider] = id }
        }
        let registered = ids
        Task { @MainActor in MailEngine.shared.clientIds = registered }
    }

    @objc func status(_ call: CAPPluginCall) {
        ownSite(call) {
            let kept = DeviceMailboxes.read()
            call.resolve([
                "account": kept?.account ?? NSNull(),
                "mailboxes": kept?.mailboxes.keys.sorted() ?? [],
                "providers": MailEngine.shared.clientIds.keys.sorted(),
            ])
        }
    }

    @objc func useKeys(_ call: CAPPluginCall) {
        guard let account = call.getInt("account"), let vault = call.getString("vault"), let server = chatterServer
        else { return call.reject("Expected an account and its vault") }
        ownSite(call) {
            var kept = Self.kept(for: account, at: server)
            kept.vault = vault
            Self.save(kept, call)
        }
    }

    @objc func signIn(_ call: CAPPluginCall) {
        let access = call.getString("access")
        let provider = call.getString("provider")
        let address = call.getString("address")
        let vacation = call.getBool("vacation", false)
        ownSite(call) {
            Task { @MainActor in
                if let access, let parsed = object(access) {
                    let done = await MailEngine.shared.run(["kind": "check", "access": parsed])
                    let problem = done.problem ?? done.result.flatMap(object)?["problem"] as? String
                    self.answer(call, access: problem == nil ? access : nil, address: nil, problem: problem)
                } else if let provider {
                    await self.signIn(call, at: provider, address, vacation: vacation)
                } else {
                    self.answer(call, access: nil, address: nil, problem: "Choose a provider.")
                }
            }
        }
    }

    /// On the provider's own page, in the system's sign-in sheet.
    @MainActor
    private func signIn(_ call: CAPPluginCall, at provider: String, _ address: String?, vacation: Bool) async {
        guard let back = Self.wayBack(provider, clientId: MailEngine.shared.clientIds[provider]) else {
            return answer(call, access: nil, address: nil, problem: "This app can’t sign in there yet.")
        }
        var begin: [String: Any] = ["kind": "startSignIn", "provider": provider, "redirect": back.redirect, "vacation": vacation]
        if let address { begin["address"] = address }
        let begun = await MailEngine.shared.run(begin)
        guard let start = begun.result.flatMap(object), let page = (start["url"] as? String).flatMap(URL.init(string:))
        else { return answer(call, access: nil, address: nil, problem: begun.problem ?? "That didn’t work. Try again.") }

        let callback: URL? = await withCheckedContinuation { continuation in
            var answered = false
            let answer = { (url: URL?) -> Void in
                guard !answered else { return }
                answered = true
                continuation.resume(returning: url)
            }
            let session = ASWebAuthenticationSession(url: page, callback: .customScheme(back.scheme)) { url, _ in
                DispatchQueue.main.async { answer(url) }
            }
            session.presentationContextProvider = self
            // Nothing from this sign-in is left behind in Safari's cookies.
            session.prefersEphemeralWebBrowserSession = true
            self.session = session
            if !session.start() { answer(nil) }
        }
        session = nil
        // They closed it.
        guard let callback else { return answer(call, access: nil, address: nil, problem: nil) }
        let finished = await MailEngine.shared.run([
            "kind": "finishSignIn", "provider": provider, "redirect": back.redirect, "start": start,
            "callback": callback.absoluteString, "vacation": vacation,
        ])
        if let problem = finished.problem { return answer(call, access: nil, address: nil, problem: problem) }
        let signedIn = finished.result.flatMap(object)
        let access = (signedIn?["access"] as? [String: Any]).flatMap(json)
        answer(call, access: access, address: signedIn?["address"] as? String, problem: nil)
    }

    /// Where the provider sends the person back, as registered with it.
    private static func wayBack(_ provider: String, clientId: String?) -> (scheme: String, redirect: String)? {
        guard let clientId else { return nil }
        if provider == "google" {
            // The client ID, turned around: 123.apps.googleusercontent.com → com.googleusercontent.apps.123
            let scheme = clientId.split(separator: ".").reversed().joined(separator: ".")
            return (scheme, "\(scheme):/oauth2redirect")
        }
        guard provider == "microsoft", let bundle = Bundle.main.bundleIdentifier else { return nil }
        return ("msauth.\(bundle)", "msauth.\(bundle)://auth")
    }

    /// The page gets a ticket for the sign-in, never the sign-in.
    @MainActor
    private func answer(_ call: CAPPluginCall, access: String?, address: String?, problem: String?) {
        tickets = tickets.filter { Date().timeIntervalSince($0.value.at) < Self.ticketLife }
        var ticket: String?
        if let access {
            let new = UUID().uuidString
            tickets[new] = Ticket(access: access)
            ticket = new
        }
        call.resolve([
            "ticket": ticket ?? NSNull(), "address": address ?? NSNull(), "problem": problem ?? NSNull(),
        ])
    }

    @objc func keep(_ call: CAPPluginCall) {
        guard let ticket = call.getString("ticket"), let account = call.getInt("account"),
            let mailbox = call.getString("mailbox"), let server = chatterServer
        else { return call.reject("Expected a ticket, an account and a mailbox") }
        ownSite(call) {
            guard let signedIn = self.tickets.removeValue(forKey: ticket) else { return call.reject("Sign in again.") }
            var kept = Self.kept(for: account, at: server)
            kept.mailboxes[mailbox] = signedIn.access
            Self.save(kept, call)
        }
    }

    @objc func forget(_ call: CAPPluginCall) {
        let mailbox = call.getString("mailbox")
        ownSite(call) {
            if let mailbox {
                MailEngine.shared.sends(mailbox, in: nil)
                DeviceMailboxes.change { $0.mailboxes[mailbox] = nil }
            } else {
                // Signing out of Chatter: everything goes.
                MailEngine.shared.forget()
                DeviceMailboxes.forget()
            }
            call.resolve()
        }
    }

    @objc func turn(_ call: CAPPluginCall) {
        guard let mailbox = call.getString("mailbox") else { return call.reject("Which mailbox?") }
        let ask = MailEngine.Turn(
            older: call.getBool("older", true), inbox: call.getBool("inbox", false),
            open: call.getString("open"),
            onlySend: call.getBool("onlySend", false))
        ownSite(call) {
            Task { @MainActor in
                let done = await MailEngine.shared.turn(mailbox, ask)
                if let result = done.result {
                    call.resolve(["result": result])
                } else {
                    call.reject(done.problem ?? "That didn’t work. Try again.")
                }
            }
        }
    }

    /// Something waits to go from a mailbox, in so many ms. Null: nothing does.
    @objc func due(_ call: CAPPluginCall) {
        guard let mailbox = call.getString("mailbox") else { return call.reject("Which mailbox?") }
        let ms = call.getDouble("in")
        ownSite(call) {
            MailEngine.shared.sends(mailbox, in: ms.map { $0 / 1000 })
            call.resolve()
        }
    }

    /// Reads the provider's own vacation reply, or with `set` changes it.
    @objc func vacation(_ call: CAPPluginCall) {
        guard let mailbox = call.getString("mailbox") else { return call.reject("Which mailbox?") }
        let set = call.getString("set")
        ownSite(call) {
            Task { @MainActor in
                var job: [String: Any] = ["kind": "vacation"]
                if let set = set.flatMap(object) { job["set"] = set }
                let done = await MailEngine.shared.run(job, on: mailbox)
                if let result = done.result {
                    call.resolve(["result": result])
                } else {
                    call.reject(done.problem ?? "That didn’t work. Try again.")
                }
            }
        }
    }

    /// What's kept for someone. Another person's sign-ins aren't theirs: they go.
    private static func kept(for account: Int, at server: URL) -> DeviceMailboxes.Kept {
        guard let kept = DeviceMailboxes.read(), kept.account == account, kept.server == server else {
            return .init(server: server, account: account)
        }
        return kept
    }

    private static func save(_ kept: DeviceMailboxes.Kept, _ call: CAPPluginCall) {
        if DeviceMailboxes.save(kept) { call.resolve() } else { call.reject("The iPhone's Keychain didn't respond") }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    /// Only for the app's own page, as with SecureStorePlugin.
    private func ownSite(_ call: CAPPluginCall, _ work: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async {
            guard let site = self.bridge?.config.serverURL, let page = self.bridge?.webView?.url,
                page.scheme == site.scheme, page.host == site.host, page.port == site.port
            else {
                call.reject("Only available on the app's own site")
                return
            }
            MainActor.assumeIsolated { work() }
        }
    }
}
