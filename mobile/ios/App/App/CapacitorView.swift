import AuthenticationServices
import BackgroundTasks
import Capacitor
import CryptoKit
import LinkPresentation
import LocalAuthentication
import Photos
import SwiftUI
import UserNotifications
import WebKit

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        ChatterBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

/// Registers the app's own (local) plugins with the bridge, and keeps the
/// WebView from flashing white before the site's first paint.
final class ChatterBridgeViewController: CAPBridgeViewController {
    /// With a PIN on, ask for it again after this long in the background.
    private static let relockAfter: Duration = .seconds(5 * 60)

    private let secureStore = SecureStorePlugin()
    private let appLock = AppLockPlugin()
    private var privacyCover: UIView?
    private var leftAt: ContinuousClock.Instant?
    /// The Face ID lock's screen, over the page while it's locked.
    private var lockScreen: AppLockView?
    /// Ask for Face ID as soon as the app is active (it just opened or came back).
    private var unlockWhenActive = false
    /// Face ID is showing: its sheet makes the app inactive and active again.
    private var unlocking = false

    override func capacitorDidLoad() {
        appLock.controller = self
        bridge?.registerPluginInstance(secureStore)
        bridge?.registerPluginInstance(appLock)
        bridge?.registerPluginInstance(WebAuthSessionPlugin())
        bridge?.registerPluginInstance(AppearancePlugin())
        bridge?.registerPluginInstance(PhotosPlugin())
        bridge?.registerPluginInstance(PasskeyPlugin())
        bridge?.registerPluginInstance(ShareInboxPlugin())
        bridge?.registerPluginInstance(LinkPreviewPlugin())
        bridge?.registerPluginInstance(OneTimeCodePlugin())
        // The calendar's alarms: real ones on iOS 26, else notifications.
        let alarms = AlarmNotificationsPlugin()
        let followUps = FollowUpsPlugin()
        followUps.alarms = alarms
        bridge?.registerPluginInstance(followUps)
        bridge?.registerPluginInstance(IconBadgePlugin())
        bridge?.registerPluginInstance(alarms)
        bridge?.registerPluginInstance(AlarmKitPlugin())
        bridge?.registerPluginInstance(ReadyMailPlugin())
        bridge?.registerPluginInstance(MailEnginePlugin())
        BackgroundSender.shared.controller = self

        // An opaque WKWebView paints white until a page renders. Capacitor makes
        // it transparent for the first load only, then restores the saved value,
        // so saving "transparent" here covers later full-page loads too. What
        // shows through is the --paper color behind it (App.swift), the same
        // as the launch screen and the page.
        let background = UIColor(named: "LaunchBackground") ?? .systemBackground
        webView?.isOpaque = false
        webView?.backgroundColor = background
        webView?.scrollView.backgroundColor = background

        if let cover = addLaunchCover() { removeWhenRendered(cover) }
        if AppLockPlugin.isOn { showLockScreen() }

        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    // MARK: - PIN lock

    /// With a PIN or Face ID on, the app switcher shows the launch screen, not the chats.
    @objc private func willResignActive() {
        guard !unlocking else { return }
        if secureStore.isUnlocked || AppLockPlugin.isOn, privacyCover == nil { privacyCover = addLaunchCover() }
    }

    @objc private func didEnterBackground() {
        leftAt = .now
        // iOS freezes the page within seconds of leaving the app. Asking for
        // background time lets a message being sent finish going out, and
        // brings the mail kept for next time up to date (MailInBackground.swift).
        let application = UIApplication.shared
        let task = BackgroundTaskBox()
        task.id = application.beginBackgroundTask(withName: "Send pending messages") {
            task.end()
        }
        Task { @MainActor in
            let mail = Task { await MailFetcher.shared.fetch() }
            BackgroundSender.schedule(after: await sendPendingInPage())
            _ = await mail.value
            // An email sent a moment ago still waits for its Undo to run out.
            while MailEngine.shared.sendsSoon(within: 25), task.id != .invalid {
                try? await Task.sleep(for: .milliseconds(250))
            }
            task.end()
        }
    }

    // MARK: - Sending in the background

    /// Whether the page may work while the app is in the background. With a
    /// PIN, not past the time it would have locked: the key is in memory
    /// only until the app is reopened, and is never used longer than chosen.
    private var mayWorkInBackground: Bool {
        guard secureStore.isUnlocked, let leftAt else { return true }
        return .now - leftAt < Self.relockAfter
    }

    /// Lets the page send what's unsent and look again for people who haven't
    /// joined. Returns when to do it next (ms since 1970), or nil.
    func sendPendingInPage() async -> Double? {
        guard mayWorkInBackground, let webView else { return nil }
        let result = try? await webView.callAsyncJavaScript(
            "return window.chatterSendPending ? await window.chatterSendPending() : null",
            contentWorld: .page
        )
        return (result as? NSNumber)?.doubleValue
    }

    /// Away too long: forget the key, and reload so the page forgets it too.
    /// With Face ID on, it's asked for again first.
    @objc private func willEnterForeground() {
        if AppLockPlugin.isOn, let leftAt, .now - leftAt >= Self.relockAfter { showLockScreen() }
        guard let leftAt, secureStore.isUnlocked, .now - leftAt >= Self.relockAfter, let webView else { return }
        secureStore.lockNow()
        let cover = privacyCover ?? addLaunchCover()
        privacyCover = nil
        Task { @MainActor in
            // The old page must not count as rendered while the new one loads.
            _ = try? await webView.evaluateJavaScript("window.chatterRelocking = true")
            webView.reload()
            if let cover { removeWhenRendered(cover) }
        }
    }

    @objc private func didBecomeActive() {
        privacyCover?.removeFromSuperview()
        privacyCover = nil
        if unlockWhenActive {
            unlockWhenActive = false
            unlock()
        }
    }

    // MARK: - Face ID lock

    /// Covers the page until Face ID (or the passcode) unlocks it. Only ever
    /// over a signed-in app: the page turns the lock off when it's signed
    /// out (frontend/lib/app_lock.ts), so this never stands in for signing in.
    func showLockScreen() {
        guard let webView else { return }
        unlockWhenActive = true
        guard lockScreen == nil else { return }
        // Nothing typed may reach the page underneath.
        webView.endEditing(true)
        let lock = AppLockView(biometry: AppLockPlugin.biometry) { [weak self] in self?.unlock() }
        lock.frame = webView.bounds
        lock.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.addSubview(lock)
        // VoiceOver reads only the lock screen.
        webView.scrollView.accessibilityElementsHidden = true
        lockScreen = lock
        UIAccessibility.post(notification: .screenChanged, argument: lock)
    }

    func hideLockScreen() {
        unlockWhenActive = false
        guard let lock = lockScreen else { return }
        lockScreen = nil
        webView?.scrollView.accessibilityElementsHidden = false
        UIView.animate(withDuration: 0.2, animations: { lock.alpha = 0 }) { _ in lock.removeFromSuperview() }
    }

    /// Face ID first; after failed tries, iOS offers the passcode.
    private func unlock() {
        guard lockScreen != nil, !unlocking else { return }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            // No passcode on this iPhone any more: nothing could unlock it.
            if (error as? LAError)?.code == .passcodeNotSet {
                AppLockPlugin.isOn = false
                hideLockScreen()
            }
            return
        }
        unlocking = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Chatter") { success, _ in
            DispatchQueue.main.async {
                self.unlocking = false
                if success { self.hideLockScreen() }
            }
        }
    }

    // MARK: - Launch screen

    /// True once there's something to see: Vue has filled #app, or a page
    /// without one (the offline page) has loaded.
    private static let hasRendered = """
        (() => {
          if (location.protocol === 'about:' || window.chatterRelocking) return false
          const app = document.getElementById('app')
          return app ? app.childElementCount > 0 : document.readyState === 'complete'
        })()
        """

    /// Resolves once the browser has drawn the current page.
    private static let nextFrameDrawn = """
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve))))
        """

    /// A copy of the launch screen on top of the page.
    private func addLaunchCover() -> UIView? {
        guard
            let webView,
            let cover = UIStoryboard(name: "LaunchScreen", bundle: nil).instantiateInitialViewController()?.view
        else { return nil }
        cover.frame = webView.bounds
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.addSubview(cover)
        // The Face ID lock stays on top, so its button can be reached.
        if let lockScreen { webView.bringSubviewToFront(lockScreen) }
        return cover
    }

    /// iOS drops its launch screen as soon as the app starts, but the page still
    /// has to come over the network. Keeps the copy on top until it has rendered,
    /// so there's no empty (in dark mode, black) screen in between.
    private func removeWhenRendered(_ cover: UIView) {
        Task { @MainActor [weak webView, weak cover] in
            var loadedAt: Date?
            while let webView {
                if (try? await webView.evaluateJavaScript(Self.hasRendered)) as? Bool == true {
                    // In the page, but not on screen until a frame is drawn.
                    _ = try? await webView.callAsyncJavaScript(Self.nextFrameDrawn, contentWorld: .page)
                    break
                }
                // Never get stuck on the cover if a loaded page fails to render.
                if webView.url != nil, !webView.isLoading {
                    let since = loadedAt ?? Date()
                    loadedAt = since
                    if Date().timeIntervalSince(since) > 3 { break }
                } else {
                    loadedAt = nil
                }
                try? await Task.sleep(for: .milliseconds(50))
            }
            UIView.animate(withDuration: 0.2, animations: { cover?.alpha = 0 }) { _ in
                cover?.removeFromSuperview()
            }
        }
    }
}

/// The Face ID lock (frontend/lib/app_lock.ts): with it on, the app asks for
/// Face ID, Touch ID or the passcode when it opens and after `relockAfter`
/// in the background, before showing the page. It's an extra step on a
/// session that stays signed in, never a way to sign in: the page turns it
/// off whenever it finds itself signed out, and on logging out.
///
/// Whether it's on is kept in UserDefaults, so it goes with the app if it's
/// deleted; the session it guards (the Keychain jar) is cleared then too.
@objc(AppLockPlugin)
final class AppLockPlugin: CAPPlugin, CAPBridgedPlugin {
    static let key = "chatterAppLock"

    let identifier = "AppLockPlugin"
    let jsName = "AppLock"
    let pluginMethods: [CAPPluginMethod] = ["status", "turnOn", "turnOff"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    weak var controller: ChatterBridgeViewController?

    static var isOn: Bool {
        get { UserDefaults.standard.bool(forKey: key) }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    /// What the iPhone checks with first (the passcode is the fallback).
    static var biometry: LABiometryType {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return context.biometryType
    }

    @objc func status(_ call: CAPPluginCall) {
        ownPage(call) {
            let names: [LABiometryType: String] = [.faceID: "faceID", .touchID: "touchID", .opticID: "opticID"]
            call.resolve([
                "available": LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil),
                "biometry": names[Self.biometry] ?? "none",
                "on": Self.isOn,
            ])
        }
    }

    /// Asks for Face ID once, so it's known to work before the app relies on it.
    @objc func turnOn(_ call: CAPPluginCall) {
        ownPage(call) {
            LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Lock Chatter") { success, _ in
                DispatchQueue.main.async {
                    if success { Self.isOn = true }
                    call.resolve(["on": success])
                }
            }
        }
    }

    @objc func turnOff(_ call: CAPPluginCall) {
        ownPage(call) {
            Self.isOn = false
            self.controller?.hideLockScreen()
            call.resolve()
        }
    }

    /// Only the app's own pages may change it.
    private func ownPage(_ call: CAPPluginCall, _ work: @escaping () -> Void) {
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

/// What shows while the Face ID lock is on: the logo and an unlock button.
final class AppLockView: UIView {
    private let onUnlock: () -> Void

    init(biometry: LABiometryType, onUnlock: @escaping () -> Void) {
        self.onUnlock = onUnlock
        super.init(frame: .zero)
        backgroundColor = UIColor(named: "LaunchBackground") ?? .systemBackground
        accessibilityViewIsModal = true

        let logo = UIImageView(image: UIImage(named: "LaunchLogo"))
        logo.contentMode = .scaleAspectFit
        logo.isAccessibilityElement = false

        let title = UILabel()
        title.text = "Chatter is locked"
        title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        title.textColor = .label

        let name: String
        let symbol: String
        switch biometry {
        case .faceID: (name, symbol) = ("Face ID", "faceid")
        case .touchID: (name, symbol) = ("Touch ID", "touchid")
        case .opticID: (name, symbol) = ("Optic ID", "opticid")
        default: (name, symbol) = ("Passcode", "lock")
        }
        var config = UIButton.Configuration.filled()
        config.title = "Unlock with \(name)"
        config.image = UIImage(systemName: symbol)
        config.imagePadding = 8
        config.cornerStyle = .large
        let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.onUnlock() })

        let stack = UIStackView(arrangedSubviews: [logo, title, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 20
        stack.setCustomSpacing(32, after: title)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: layoutMarginsGuide.leadingAnchor),
            logo.heightAnchor.constraint(lessThanOrEqualToConstant: 96),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
}

extension CAPPlugin {
    /// The Chatter server the bundled page talks to (`plugins.<name>.server`
    /// in capacitor.config.ts, from CHATTER_CAPACITOR_URL). Sign-in and
    /// passkeys only ever go to this host.
    var chatterServer: URL? {
        getConfig().getString("server").flatMap(URL.init(string:))
    }
}

/// The site's theme toggle (System / Light / Dark), mirrored natively so the
/// window (status bar, loading background, sheets) matches the page.
///
/// Saved in UserDefaults under `AppearancePlugin.key`; App.swift reads it with
/// @AppStorage, so it already applies on the next launch before the page loads.
@objc(AppearancePlugin)
final class AppearancePlugin: CAPPlugin, CAPBridgedPlugin {
    static let key = "chatterTheme"

    let identifier = "AppearancePlugin"
    let jsName = "Appearance"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setTheme", returnType: CAPPluginReturnPromise)
    ]

    @objc func setTheme(_ call: CAPPluginCall) {
        let theme = call.getString("theme") ?? "system"
        guard ["system", "light", "dark"].contains(theme) else {
            call.reject("theme must be system, light or dark")
            return
        }
        DispatchQueue.main.async {
            UserDefaults.standard.set(theme, forKey: Self.key)
            // Also set the window directly: SwiftUI doesn't always undo an
            // override when preferredColorScheme goes back to nil (System).
            let style: UIUserInterfaceStyle = theme == "light" ? .light : theme == "dark" ? .dark : .unspecified
            for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
                scene.windows.forEach { $0.overrideUserInterfaceStyle = style }
            }
            call.resolve()
        }
    }
}

/// Social sign-in in the system's authentication sheet.
///
/// Google, Microsoft and Facebook refuse to sign in inside an embedded WebView,
/// so the page asks this plugin to run the OAuth flow in an
/// ASWebAuthenticationSession instead. The server finishes by redirecting to
/// `https://<host><callbackPath>?token=…`; iOS only hands that URL back to
/// this app because the host is in its associated domains (webcredentials),
/// so no other app can intercept it. The token is still bound to a verifier
/// that never leaves the WebView (see /auth/app-handoff on the server).
@objc(WebAuthSessionPlugin)
final class WebAuthSessionPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "WebAuthSessionPlugin"
    let jsName = "WebAuthSession"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise)
    ]

    private var session: ASWebAuthenticationSession?

    @objc func start(_ call: CAPPluginCall) {
        guard
            let urlString = call.getString("url"), let url = URL(string: urlString),
            let host = url.host, url.scheme == "https",
            let callbackPath = call.getString("callbackPath"), callbackPath.hasPrefix("/")
        else {
            call.reject("Expected an https url and a callbackPath")
            return
        }
        // Only the app's own server may start a sign-in.
        guard host == chatterServer?.host else {
            call.reject("Sign-in must start on the app's own server")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self else {
                call.reject("Sign-in is unavailable")
                return
            }
            let session = ASWebAuthenticationSession(
                url: url,
                callback: .https(host: host, path: callbackPath)
            ) { [weak self] callbackURL, error in
                self?.session = nil
                if let callbackURL {
                    call.resolve(["url": callbackURL.absoluteString])
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.resolve(["cancelled": true])
                } else {
                    call.reject(error?.localizedDescription ?? "Sign-in failed")
                }
            }
            session.presentationContextProvider = self
            // Nothing from this sign-in is left behind in Safari's cookies.
            session.prefersEphemeralWebBrowserSession = true
            self.session = session
            session.start()
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}

/// Saves an image or video someone opened in a chat to the photo library.
///
/// The page decrypts it and hands over the bytes; nothing is written anywhere
/// else. Asks only for add-only access, so the app can never read the
/// library: a chat can't learn anything about the photos already there.
@objc(PhotosPlugin)
final class PhotosPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PhotosPlugin"
    let jsName = "Photos"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appendVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishVideo", returnType: CAPPluginReturnPromise),
    ]

    /// A video arrives in pieces (it's too big for one bridge call), into a
    /// temporary file that's deleted once it's in the library.
    private static func videoFile(_ id: String?) -> URL? {
        guard let id, UUID(uuidString: id) != nil else { return nil }
        return FileManager.default.temporaryDirectory.appendingPathComponent("save-\(id).mp4")
    }

    @objc func startVideo(_ call: CAPPluginCall) {
        let id = UUID().uuidString
        guard let file = Self.videoFile(id),
            FileManager.default.createFile(
                atPath: file.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
        else {
            call.reject("Couldn't save the video")
            return
        }
        call.resolve(["id": id])
    }

    @objc func appendVideo(_ call: CAPPluginCall) {
        guard let file = Self.videoFile(call.getString("id")),
            let base64 = call.getString("data"), let data = Data(base64Encoded: base64),
            let handle = try? FileHandle(forWritingTo: file)
        else {
            call.reject("Couldn't save the video")
            return
        }
        defer { try? handle.close() }
        do {
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
            call.resolve()
        } catch {
            try? FileManager.default.removeItem(at: file)
            call.reject("Couldn't save the video")
        }
    }

    @objc func finishVideo(_ call: CAPPluginCall) {
        guard let file = Self.videoFile(call.getString("id")), FileManager.default.fileExists(atPath: file.path) else {
            call.reject("Couldn't save the video")
            return
        }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                try? FileManager.default.removeItem(at: file)
                call.resolve(["saved": false, "denied": true])
                return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetCreationRequest.forAsset().addResource(with: .video, fileURL: file, options: nil)
            }) { success, error in
                try? FileManager.default.removeItem(at: file)
                if success {
                    call.resolve(["saved": true])
                } else {
                    call.reject(error?.localizedDescription ?? "Couldn't save the video")
                }
            }
        }
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let base64 = call.getString("data"), let data = Data(base64Encoded: base64), UIImage(data: data) != nil else {
            call.reject("Expected an image")
            return
        }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                call.resolve(["saved": false, "denied": true])
                return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }) { success, error in
                if success {
                    call.resolve(["saved": true])
                } else {
                    call.reject(error?.localizedDescription ?? "Couldn't save the image")
                }
            }
        }
    }
}

/// Passkeys that unlock encryption keys, through the WebAuthn PRF extension
/// (see frontend/lib/e2ee/passkey.ts). The bundled page runs on
/// capacitor://localhost, where WebKit won't use passkeys for the server's
/// domain, so the page asks this plugin instead. The relying party is the
/// server's host, which the app's associated domains (webcredentials) allow:
/// the same passkeys as on the website, with the same PRF output.
///
/// Not for signing in: the challenge is random and nothing is sent anywhere.
@objc(PasskeyPlugin)
final class PasskeyPlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding
{
    let identifier = "PasskeyPlugin"
    let jsName = "Passkey"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "create", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "evaluate", returnType: CAPPluginReturnPromise),
    ]

    private var pending: CAPPluginCall?
    private var controller: ASAuthorizationController?

    private var provider: ASAuthorizationPlatformPublicKeyCredentialProvider? {
        chatterServer?.host.map(ASAuthorizationPlatformPublicKeyCredentialProvider.init(relyingPartyIdentifier:))
    }

    private static func random(_ count: Int) -> Data {
        Data((0..<count).map { _ in UInt8.random(in: .min ... .max) })
    }

    /// Creates a passkey and evaluates PRF with `salt` (base64). Resolves with
    /// `credentialId`, whether PRF is `supported`, and `output` if it was evaluated.
    @objc func create(_ call: CAPPluginCall) {
        guard let provider,
            let name = call.getString("name"), let displayName = call.getString("displayName"),
            let userId = call.getString("userId").flatMap({ Data(base64Encoded: $0) }),
            let salt = call.getString("salt").flatMap({ Data(base64Encoded: $0) })
        else {
            call.reject("Expected a name, displayName, userId and salt")
            return
        }
        let request = provider.createCredentialRegistrationRequest(
            challenge: Self.random(32), name: name, userID: userId)
        request.displayName = displayName
        request.userVerificationPreference = .required
        request.prf = .inputValues(.init(saltInput1: salt))
        perform(request, for: call)
    }

    /// Asks for one of `passkeys` ([{ credentialId, salt }], base64) and resolves
    /// with the one used and its PRF `output`.
    @objc func evaluate(_ call: CAPPluginCall) {
        guard let provider, let passkeys = call.getArray("passkeys") as? [[String: String]], !passkeys.isEmpty
        else {
            call.reject("Expected passkeys")
            return
        }
        var salts: [Data: ASAuthorizationPublicKeyCredentialPRFAssertionInput.InputValues] = [:]
        for passkey in passkeys {
            guard let id = passkey["credentialId"].flatMap({ Data(base64Encoded: $0) }),
                let salt = passkey["salt"].flatMap({ Data(base64Encoded: $0) })
            else {
                call.reject("Expected a credentialId and salt for each passkey")
                return
            }
            salts[id] = .init(saltInput1: salt)
        }
        let request = provider.createCredentialAssertionRequest(challenge: Self.random(32))
        request.allowedCredentials = salts.keys.map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
        request.userVerificationPreference = .required
        request.prf = .perCredentialInputValues(salts)
        perform(request, for: call)
    }

    private func perform(_ request: ASAuthorizationRequest, for call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.pending?.reject("Replaced by a newer passkey request")
            self.pending = call
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.controller = controller
            controller.performRequests()
        }
    }

    private func finish(_ result: Result<[String: Any], Error>) {
        guard let call = pending else { return }
        pending = nil
        controller = nil
        switch result {
        case .success(let value): call.resolve(value)
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code == .canceled {
                call.resolve(["cancelled": true])
            } else {
                call.reject(error.localizedDescription)
            }
        }
    }

    private static func base64(_ key: SymmetricKey?) -> Any {
        key.map { $0.withUnsafeBytes { Data($0).base64EncodedString() } } ?? NSNull()
    }

    func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        switch authorization.credential {
        case let created as ASAuthorizationPlatformPublicKeyCredentialRegistration:
            finish(.success([
                "credentialId": created.credentialID.base64EncodedString(),
                "supported": created.prf?.isSupported ?? false,
                "output": Self.base64(created.prf?.first),
            ]))
        case let used as ASAuthorizationPlatformPublicKeyCredentialAssertion:
            finish(.success([
                "credentialId": used.credentialID.base64EncodedString(),
                "output": Self.base64(used.prf?.first),
            ]))
        default:
            finish(.failure(ASAuthorizationError(.failed)))
        }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        finish(.failure(error))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.webView?.window ?? ASPresentationAnchor()
    }
}

/// Reminders about unread messages (FollowUps.swift): which are on, taking
/// back the ones whose message was read, and opening a tapped one's chat.
///
/// Reminders are local notifications, which Capacitor hands to a local
/// notification handler, not to @capacitor/push-notifications: this plugin
/// is that handler, and passes the calendar's alarms on to theirs. Like
/// notifications, reminders don't show while the app is open.
@objc(FollowUpsPlugin)
final class FollowUpsPlugin: CAPPlugin, CAPBridgedPlugin, NotificationHandlerProtocol {
    let identifier = "FollowUpsPlugin"
    let jsName = "FollowUps"
    let pluginMethods: [CAPPluginMethod] = ["configure", "list", "cancel", "showing", "reset"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    /// The calendar's alarms, when they're notifications.
    weak var alarms: AlarmNotificationsPlugin?

    override func load() {
        bridge?.notificationRouter.localNotificationHandler = self
    }

    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        guard notification.request.identifier.hasPrefix(AlarmNotificationsPlugin.prefix) else { return [] }
        return alarms?.willPresent(notification) ?? []
    }

    func didReceive(response: UNNotificationResponse) {
        let request = response.notification.request
        if request.identifier.hasPrefix(AlarmNotificationsPlugin.prefix) {
            alarms?.didReceive(response)
            return
        }
        guard request.identifier.hasPrefix(FollowUps.prefix) else { return }
        var data: [String: Any] = [:]
        for key in ["ref", "ring"] {
            if let value = request.content.userInfo[key] as? String { data[key] = value }
        }
        // Kept until the page listens: a tap can be what opened the app.
        notifyListeners("tap", data: data, retainUntilConsumed: true)
    }

    @objc func configure(_ call: CAPPluginCall) {
        let on = (call.getArray("on", String.self) ?? []).compactMap(FollowUps.Interval.init(rawValue:))
        ownSite(call) { FollowUps.configure(on) { call.resolve() } }
    }

    @objc func list(_ call: CAPPluginCall) {
        ownSite(call) {
            FollowUps.pending { requests in
                let pending: [[String: String]] = requests.compactMap { request in
                    let info = request.content.userInfo
                    guard let thread = info["thread"] as? String, let ref = info["ref"] as? String else { return nil }
                    return ["id": request.identifier, "thread": thread, "ref": ref]
                }
                let series = FollowUps.loadSeries().map { ["thread": $0.key, "ref": $0.value.ref] }
                call.resolve(["pending": pending, "series": series])
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        let threads = call.getArray("threads", String.self) ?? []
        ownSite(call) { FollowUps.cancel(ids: ids, threads: threads) { call.resolve() } }
    }

    @objc func showing(_ call: CAPPluginCall) {
        let thread = call.getString("thread")
        ownSite(call) {
            FollowUps.showing = thread
            call.resolve()
        }
    }

    @objc func reset(_ call: CAPPluginCall) {
        ownSite(call) { FollowUps.reset { call.resolve() } }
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

/// Makes the preview for a link someone is about to send: its title and a
/// small JPEG. The phone fetches the page itself, like Messages does, and the
/// preview goes inside the encrypted message, so readers never contact the
/// site and our server never sees the link.
@objc(LinkPreviewPlugin)
final class LinkPreviewPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LinkPreviewPlugin"
    let jsName = "LinkPreview"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "fetch", returnType: CAPPluginReturnPromise)
    ]

    /// Longest side of the thumbnail, in pixels.
    private static let thumbSide: CGFloat = 360
    /// Base64 characters; the page drops anything larger (MAX_PREVIEW_THUMB).
    private static let maxThumb = 24_000

    @objc func fetch(_ call: CAPPluginCall) {
        guard let string = call.getString("url"), let url = URL(string: string),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http"
        else {
            call.reject("Expected a web address")
            return
        }
        Task { @MainActor in
            let provider = LPMetadataProvider()
            provider.timeout = 8
            do {
                let metadata = try await provider.startFetchingMetadata(for: url)
                var result: [String: Any] = [:]
                if let title = metadata.title { result["title"] = title }
                if let image = await Self.image(from: metadata.imageProvider ?? metadata.iconProvider),
                   let thumb = Self.thumbnail(image) {
                    result["thumb"] = thumb
                }
                call.resolve(result)
            } catch {
                call.reject("No preview")
            }
        }
    }

    private static func image(from provider: NSItemProvider?) async -> UIImage? {
        guard let provider, provider.canLoadObject(ofClass: UIImage.self) else { return nil }
        return await withCheckedContinuation { continuation in
            provider.loadObject(ofClass: UIImage.self) { object, _ in
                continuation.resume(returning: object as? UIImage)
            }
        }
    }

    /// Scaled down and re-encoded, which also drops any metadata it carried.
    private static func thumbnail(_ image: UIImage) -> String? {
        let size = image.size
        guard size.width > 0, size.height > 0 else { return nil }
        var side = thumbSide
        while side >= 120 {
            let scale = min(1, side / max(size.width, size.height))
            let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let scaled = UIGraphicsImageRenderer(size: target, format: format).image { context in
                UIColor.white.setFill()
                context.fill(CGRect(origin: .zero, size: target))
                image.draw(in: CGRect(origin: .zero, size: target))
            }
            for quality in [0.7, 0.5, 0.35] as [CGFloat] {
                if let data = scaled.jpegData(compressionQuality: quality) {
                    let base64 = data.base64EncodedString()
                    if base64.count <= maxThumb { return base64 }
                }
            }
            side *= 0.75
        }
        return nil
    }
}

/// Typing a texted code, so iOS offers to fill it in from Messages.
///
/// The texts end with "@<server host> #123456" (app/services/bird_verify.ts),
/// which tells iOS to offer the code only on that site or in an app
/// associated with it. The bundled page runs on capacitor://localhost, and
/// WebKit holds the code back there even though the app is associated with
/// the server (webcredentials). A native field gets it, so while the page's
/// code field is in use, the keyboard really types into an invisible native
/// field, and each change is handed back to the page (see frontend/lib/native.ts).
@objc(OneTimeCodePlugin)
final class OneTimeCodePlugin: CAPPlugin, CAPBridgedPlugin, UITextFieldDelegate {
    let identifier = "OneTimeCodePlugin"
    let jsName = "OneTimeCode"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private var field: UITextField?
    /// The page's number for this takeover, given back when it ends.
    private var session = 0

    /// Brings up the keyboard for a code, starting from `value`. `numeric`
    /// for a number pad, otherwise letters too (recovery codes).
    @objc func start(_ call: CAPPluginCall) {
        let value = call.getString("value") ?? ""
        let numeric = call.getBool("numeric") ?? true
        let session = call.getInt("session") ?? 0
        DispatchQueue.main.async {
            self.session = session
            guard let webView = self.bridge?.webView else {
                call.reject("No page to type into")
                return
            }
            let field = self.field ?? self.makeField(in: webView)
            field.keyboardType = numeric ? .asciiCapableNumberPad : .asciiCapable
            field.text = value
            if field.isFirstResponder {
                field.reloadInputViews()
            } else {
                field.becomeFirstResponder()
            }
            call.resolve()
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.field?.resignFirstResponder()
            call.resolve()
        }
    }

    /// In the corner and nearly see-through, but in the window: iOS won't
    /// give the keyboard to a hidden field.
    private func makeField(in webView: WKWebView) -> UITextField {
        let field = UITextField(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        field.textContentType = .oneTimeCode
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartInsertDeleteType = .no
        field.returnKeyType = .go
        field.alpha = 0.02
        field.textColor = .clear
        field.tintColor = .clear
        field.isAccessibilityElement = false
        field.delegate = self
        field.addTarget(self, action: #selector(changed), for: .editingChanged)
        field.addTarget(self, action: #selector(ended), for: .editingDidEnd)
        webView.addSubview(field)
        self.field = field
        return field
    }

    /// Typed, deleted, or filled in from Messages.
    @objc private func changed() {
        notifyListeners("change", data: ["value": field?.text ?? ""])
    }

    /// The keyboard went away, or something on the page took it.
    @objc private func ended() {
        notifyListeners("end", data: ["session": session])
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        notifyListeners("submit", data: [:])
        return false
    }
}

/// Ends a background task once, whichever comes first: the work, or iOS
/// running out of patience.
@MainActor
private final class BackgroundTaskBox {
    var id: UIBackgroundTaskIdentifier = .invalid

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

/// Wakes the app now and then: while messages are unsent or people we wrote
/// to haven't joined, so the page can try again, and to fetch mail
/// (MailInBackground.swift). iOS decides when (not in Low Power Mode, never
/// for an app the person swiped away); the page only says when it would
/// like to (see `chatterSendPending`). One request does both, since iOS
/// takes only one of these from an app at a time.
@MainActor
final class BackgroundSender {
    static let shared = BackgroundSender()
    /// A constant string, so safe to read from `register()` off the main actor.
    nonisolated static let identifier = "\(Bundle.main.bundleIdentifier ?? "app.tochatter.chatter").send"
    /// iOS rarely wakes an app more often than this anyway.
    private static let soonest: TimeInterval = 15 * 60

    weak var controller: ChatterBridgeViewController?

    /// Called from `didFinishLaunching`: iOS requires it before launch ends.
    nonisolated static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            MainActor.assumeIsolated {
                BackgroundSender.shared.handle(task as! BGAppRefreshTask)
            }
        }
    }

    /// Asks to be woken at `next` (ms since 1970) for the page, or as soon
    /// as iOS likes when this phone fetches mail. With neither, not at all.
    static func schedule(after next: Double?) {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        let earliest = Date().addingTimeInterval(soonest)
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        if ReadyMail.access != nil || DeviceMailboxes.read()?.mailboxes.isEmpty == false {
            request.earliestBeginDate = earliest
        } else if let next {
            request.earliestBeginDate = max(Date(timeIntervalSince1970: next / 1000), earliest)
        } else {
            return
        }
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // Background App Refresh is off, or this is the simulator: the
            // next time the app is opened sends everything anyway.
        }
    }

    private func handle(_ task: BGAppRefreshTask) {
        // The next one for mail, now: this one may be cut short.
        BackgroundSender.schedule(after: nil)
        var done = false
        let finish = { (success: Bool) in
            guard !done else { return }
            done = true
            task.setTaskCompleted(success: success)
        }
        let work = Task { @MainActor in
            let mail = Task {
                await MailEngine.shared.work(for: 12)
                return await MailFetcher.shared.fetch()
            }
            // With no page loaded (the app was relaunched in the background),
            // sending waits until it's opened, which sends everything.
            if let controller { BackgroundSender.schedule(after: await controller.sendPendingInPage()) }
            _ = await mail.value
            finish(true)
        }
        task.expirationHandler = {
            work.cancel()
            MainActor.assumeIsolated { finish(false) }
        }
    }
}
