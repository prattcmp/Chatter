import AuthenticationServices
import Capacitor
import CryptoKit
import Foundation
import JavaScriptCore
import Security
import UIKit

/// Mailboxes this iPhone fetches and sends from itself, so the Chatter server
/// only ever keeps what it can't read.
///
/// The mail code is the same as the desktop app's (shared/mail/device), built
/// into one script (mobile/engine) that runs in a JavaScriptCore context of
/// its own, not in the page: it works in the background, with no page, and
/// nothing on the page can reach a mailbox's sign-in. Swift gives it what
/// JavaScript can't do alone (mobile/engine/native.ts), and does the rest
/// here: what's kept, when to look, and what waits to be sent.
///
/// Nothing here is ever logged.
@MainActor
final class MailEngine {
    static let shared = MailEngine()

    /// How this app is registered with Google and Microsoft (`plugins.MailEngine`
    /// in capacitor.config.ts), as the engine takes it.
    var clientIds: [String: String] = [:]
    private var apps: String {
        json(clientIds.mapValues { ["clientId": $0] }) ?? "{}"
    }

    private let script = MailScript()
    /// One look at a mailbox at a time. Asked again meanwhile, it answers both.
    private var syncing: [Int: Task<MailScript.Done, Never>] = [:]

    /// Runs a job that needs no mailbox this phone has.
    func run(_ job: [String: Any]) async -> MailScript.Done {
        guard let text = json(job) else { return .failed }
        return await script.run(job: text, apps: apps, access: ReadyMail.access)
    }

    /// Runs a job on a mailbox this phone is signed in to.
    func run(_ job: [String: Any], on mailbox: Int) async -> MailScript.Done {
        guard let access = DeviceMailboxes.read()?.mailboxes[String(mailbox)], let parsed = object(access) else {
            return .init(problem: "This iPhone isn’t signed in to that mailbox.")
        }
        var whole = job
        whole["access"] = parsed
        let done = await run(whole)
        if let token = done.refreshToken {
            // Microsoft gives a new one each time, and the old one ends.
            DeviceMailboxes.change { kept in
                guard kept.mailboxes[String(mailbox)] == access else { return }
                var renewed = parsed
                var login = renewed["login"] as? [String: Any] ?? [:]
                login["refreshToken"] = token
                renewed["login"] = login
                if let text = json(renewed) { kept.mailboxes[String(mailbox)] = text }
            }
        }
        return done
    }

    // MARK: - Fetching

    func sync(_ mailbox: Int, older: Bool, until: Date? = nil) async -> MailScript.Done {
        if let under = syncing[mailbox] { return await under.value }
        let task = Task { () -> MailScript.Done in
            guard let kept = DeviceMailboxes.read(), let publicKey = kept.publicKey, let hashKey = kept.hashKey,
                let key = object(publicKey)
            else { return .init(problem: "Open the Email tab and unlock your messages to fetch mail here.") }
            var job: [String: Any] = [
                "kind": "sync", "accountId": mailbox, "publicKey": key, "hashKey": hashKey, "older": older,
            ]
            if let until { job["until"] = until.timeIntervalSince1970 * 1000 }
            return await run(job, on: mailbox)
        }
        syncing[mailbox] = task
        let done = await task.value
        syncing[mailbox] = nil
        return done
    }

    /// In the background: what waits goes out, and new mail comes in, in the
    /// little time iOS gives.
    func work(for seconds: TimeInterval) async {
        guard let kept = DeviceMailboxes.read(), !kept.mailboxes.isEmpty else { return }
        let until = Date().addingTimeInterval(seconds)
        // What waits first: the look for new mail may use up the time.
        sendDue()
        await withTaskGroup(of: Void.self) { group in
            for id in kept.mailboxes.keys.compactMap(Int.init) {
                group.addTask { _ = await self.sync(id, older: false, until: until) }
            }
        }
        while held.values.contains(where: \.going), Date() < until {
            try? await Task.sleep(for: .milliseconds(200))
        }
    }

    // MARK: - Sending

    /// An email that waits to go, as the page handed it over. Only in memory.
    /// Whether this iPhone is the one that sends it is settled with the Chatter
    /// server at each attempt (shared/mail/device/outbox.ts), so having it
    /// here and on a computer does no harm.
    private struct Held {
        var salt: String
        var mailbox: Int
        /// JSON (OutgoingDraft).
        var draft: String
        var sentFolder: String?
        var at: Date
        /// Why it hasn't gone yet.
        var problem: String?
        /// How an attempt went that the server couldn't be told of (JSON): said
        /// first, before anything else.
        var report: String?
        var going = false
    }

    private var held: [Int: Held] = [:]
    private var alarm: Task<Void, Never>?
    private static let retry: TimeInterval = 30

    func hold(message: Int, salt: String, mailbox: Int, after: TimeInterval, draft: String, sentFolder: String?) {
        // The same again, or one that's just going: nothing new.
        if let now = held[message], now.salt == salt || now.going || now.report != nil { return }
        held[message] = Held(
            salt: salt, mailbox: mailbox, draft: draft, sentFolder: sentFolder,
            at: Date().addingTimeInterval(max(0, after)))
        lookAgain()
    }

    func letGo(message: Int) {
        guard let now = held[message], !now.going, now.report == nil else { return }
        held[message] = nil
    }

    func forgetHeld() {
        held = held.filter { $0.value.going || $0.value.report != nil }
    }

    var waiting: [[String: Any]] {
        held.map { ["message": $0.key, "salt": $0.value.salt, "problem": $0.value.problem ?? NSNull()] }
    }

    /// Whether anything goes within `seconds`, or is just going.
    func sendsSoon(within seconds: TimeInterval) -> Bool {
        let until = Date().addingTimeInterval(seconds)
        return held.values.contains { $0.going || $0.report != nil || ($0.problem == nil && $0.at <= until) }
    }

    private func lookAgain() {
        alarm?.cancel()
        alarm = nil
        guard let next = held.values.filter({ !$0.going }).map(\.at).min() else { return }
        alarm = Task { [weak self] in
            // In short steps: one long sleep may stand still while the phone sleeps.
            try? await Task.sleep(for: .seconds(min(max(0, next.timeIntervalSinceNow), 10)))
            guard !Task.isCancelled else { return }
            self?.sendDue()
        }
    }

    func sendDue() {
        for (id, message) in held where !message.going && message.at <= Date() {
            held[id]?.going = true
            Task { await self.send(id) }
        }
        lookAgain()
    }

    private func send(_ id: Int) async {
        guard let message = held[id] else { return }
        let done: MailScript.Done
        if let report = message.report.flatMap(object) {
            done = await run(["kind": "report", "id": id, "report": report])
        } else {
            done = await run(
                [
                    "kind": "send",
                    "message": ["id": id, "salt": message.salt],
                    "draft": object(message.draft) ?? [:],
                    "sentFolder": message.sentFolder ?? NSNull(),
                ], on: message.mailbox)
        }
        let attempt = done.result.flatMap(object) ?? ["state": "waiting", "problem": done.problem ?? NSNull()]
        switch attempt["state"] as? String {
        case "waiting", "unreported":
            held[id]?.going = false
            held[id]?.report = (attempt["report"] as? [String: Any]).flatMap(json)
            held[id]?.problem = attempt["problem"] as? String
            held[id]?.at = Date().addingTimeInterval(Self.retry)
        default:
            held[id] = nil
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

/// The mailboxes' sign-ins, and what their mail is sealed with, in the
/// Keychain: readable after the first unlock, so a locked phone can fetch, and
/// never synced or restored to another phone. Nothing here opens any mail.
enum DeviceMailboxes {
    struct Kept: Codable {
        /// Whose, on the Chatter server.
        var account: Int
        /// JSON (MailPublicKey).
        var publicKey: String?
        var hashKey: String?
        /// By id on the Chatter server, JSON (MailboxAccess).
        var mailboxes: [String: String] = [:]
    }

    private static let item: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: "app.chatter.device-mail",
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

    static func forget() { SecItemDelete(item as CFDictionary) }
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
    /// For requests to the Chatter server. Only used on `queue`.
    private var access: ReadyMail.Access?

    /// Keeps nothing on disk, and follows no redirects: the key and the
    /// sign-ins only ever go where they're for.
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 60
        return URLSession(configuration: config, delegate: StaysPut(), delegateQueue: nil)
    }()

    func run(job: String, apps: String, access: ReadyMail.Access?) async -> Done {
        await withCheckedContinuation { continuation in
            queue.async {
                self.access = access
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

        let request: @convention(block) (String, String, JSValue, JSValue) -> Void = {
            [weak self] method, path, body, done in
            guard let self, var request = self.toChatter(method, path) else {
                queue.async { done.call(withArguments: ["signed-out", 0, ""]) }
                return
            }
            if let text = body.text {
                request.httpBody = Data(text.utf8)
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            self.ask(request, done)
        }
        give("request", request)

        let upload: @convention(block) (String, JSValue, JSValue) -> Void = { [weak self] path, bytes, done in
            guard let self, var request = self.toChatter("POST", path) else {
                queue.async { done.call(withArguments: ["signed-out", 0, ""]) }
                return
            }
            let boundary = "chatter-\(UUID().uuidString)"
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            var form = Data(
                "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"file\"\r\nContent-Type: application/octet-stream\r\n\r\n"
                    .utf8)
            form.append(bytes.data)
            form.append(Data("\r\n--\(boundary)--\r\n".utf8))
            request.httpBody = form
            self.ask(request, done)
        }
        give("upload", upload)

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
        return native
    }

    /// Only what devices ask the Chatter server for (start/routes_mail.ts).
    private func toChatter(_ method: String, _ path: String) -> URLRequest? {
        guard let access, path.hasPrefix("/api/mail/courier/"), let url = URL(string: path, relativeTo: access.server)
        else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(access.key)", forHTTPHeaderField: "Authorization")
        return request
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
        "status", "useKeys", "signIn", "keep", "forget", "sync", "hold", "letGo", "held", "vacation",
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
                "mailboxes": (kept?.mailboxes.keys.compactMap(Int.init) ?? []).sorted(),
                "providers": MailEngine.shared.clientIds.keys.sorted(),
                "hasKey": ReadyMail.access != nil,
            ])
        }
    }

    @objc func useKeys(_ call: CAPPluginCall) {
        guard let account = call.getInt("account") else { return call.reject("Expected an account") }
        let publicKey = call.getString("publicKey")
        let hashKey = call.getString("hashKey")
        ownSite(call) {
            var kept = Self.kept(for: account)
            if let publicKey, let hashKey { (kept.publicKey, kept.hashKey) = (publicKey, hashKey) }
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
            let mailbox = call.getInt("mailbox")
        else { return call.reject("Expected a ticket, an account and a mailbox") }
        ownSite(call) {
            guard let signedIn = self.tickets.removeValue(forKey: ticket) else { return call.reject("Sign in again.") }
            var kept = Self.kept(for: account)
            kept.mailboxes[String(mailbox)] = signedIn.access
            Self.save(kept, call)
        }
    }

    @objc func forget(_ call: CAPPluginCall) {
        let mailbox = call.getInt("mailbox")
        ownSite(call) {
            if let mailbox {
                DeviceMailboxes.change { $0.mailboxes[String(mailbox)] = nil }
            } else {
                // Signing out of Chatter: everything goes.
                DeviceMailboxes.forget()
                MailEngine.shared.forgetHeld()
            }
            call.resolve()
        }
    }

    @objc func sync(_ call: CAPPluginCall) {
        guard let mailbox = call.getInt("mailbox") else { return call.reject("Which mailbox?") }
        let older = call.getBool("older", true)
        ownSite(call) {
            Task { @MainActor in
                let done = await MailEngine.shared.sync(mailbox, older: older)
                if let result = done.result {
                    call.resolve(["result": result])
                } else {
                    call.reject(done.problem ?? "That didn’t work. Try again.")
                }
            }
        }
    }

    /// Reads the provider's own vacation reply, or with `set` changes it.
    @objc func vacation(_ call: CAPPluginCall) {
        guard let mailbox = call.getInt("mailbox") else { return call.reject("Which mailbox?") }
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

    @objc func hold(_ call: CAPPluginCall) {
        guard let message = call.getInt("message"), let salt = call.getString("salt"),
            let mailbox = call.getInt("mailbox"), let draft = call.getString("draft")
        else { return call.reject("Which message?") }
        let after = (call.getDouble("in") ?? 0) / 1000
        let sentFolder = call.getString("sentFolder")
        ownSite(call) {
            MailEngine.shared.hold(
                message: message, salt: salt, mailbox: mailbox, after: after, draft: draft, sentFolder: sentFolder)
            call.resolve()
        }
    }

    @objc func letGo(_ call: CAPPluginCall) {
        guard let message = call.getInt("message") else { return call.reject("Which message?") }
        ownSite(call) {
            MailEngine.shared.letGo(message: message)
            call.resolve()
        }
    }

    @objc func held(_ call: CAPPluginCall) {
        ownSite(call) { call.resolve(["messages": MailEngine.shared.waiting]) }
    }

    /// What's kept for someone. Another person's sign-ins aren't theirs: they go.
    private static func kept(for account: Int) -> DeviceMailboxes.Kept {
        guard let kept = DeviceMailboxes.read(), kept.account == account else { return .init(account: account) }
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
