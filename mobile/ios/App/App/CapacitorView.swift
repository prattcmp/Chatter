import AuthenticationServices
import BackgroundTasks
import Capacitor
import LinkPresentation
import Photos
import SwiftUI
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
    private var privacyCover: UIView?
    private var leftAt: ContinuousClock.Instant?
    private var serverErrors: ServerErrorDelegate?

    override func capacitorDidLoad() {
        // WebKit only holds its delegate weakly, so it's kept here.
        if let webView, let capacitor = webView.navigationDelegate {
            serverErrors = ServerErrorDelegate(capacitor: capacitor)
            webView.navigationDelegate = serverErrors
        }

        bridge?.registerPluginInstance(secureStore)
        bridge?.registerPluginInstance(WebAuthSessionPlugin())
        bridge?.registerPluginInstance(AppearancePlugin())
        bridge?.registerPluginInstance(PhotosPlugin())
        bridge?.registerPluginInstance(ShareInboxPlugin())
        bridge?.registerPluginInstance(LinkPreviewPlugin())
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

        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(willResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    // MARK: - PIN lock

    /// With a PIN on, the app switcher shows the launch screen, not the chats.
    @objc private func willResignActive() {
        if secureStore.isUnlocked, privacyCover == nil { privacyCover = addLaunchCover() }
    }

    @objc private func didEnterBackground() {
        leftAt = .now
        // iOS freezes the page within seconds of leaving the app. Asking for
        // background time lets a message being sent finish going out.
        let application = UIApplication.shared
        let task = BackgroundTaskBox()
        task.id = application.beginBackgroundTask(withName: "Send pending messages") {
            task.end()
        }
        Task { @MainActor in
            BackgroundSender.schedule(after: await sendPendingInPage())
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
    @objc private func willEnterForeground() {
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

/// Shows the offline page (mobile/www) when a page load gets a 5xx, for example
/// from the proxy while the server restarts. WebKit counts that as a successful
/// load and would show the proxy's own page, with no way back. Refusing the
/// response makes the load fail, and Capacitor then opens `server.errorPath`.
///
/// Everything else goes to Capacitor's own delegate.
final class ServerErrorDelegate: NSObject, WKNavigationDelegate {
    private let capacitor: WKNavigationDelegate

    init(capacitor: WKNavigationDelegate) {
        self.capacitor = capacitor
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
    ) {
        let status = (navigationResponse.response as? HTTPURLResponse)?.statusCode ?? 200
        decisionHandler(navigationResponse.isForMainFrame && status >= 500 ? .cancel : .allow)
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || capacitor.responds(to: selector)
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        capacitor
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
        // Only the site the app is showing may start a sign-in.
        guard host == bridge?.config.serverURL.host else {
            call.reject("Sign-in must start on the app's own site")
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

/// Saves an image someone opened in a chat to the photo library.
///
/// The page decrypts it and hands over the bytes; nothing is written anywhere
/// else. Asks only for add-only access, so the app can never read the
/// library: a chat can't learn anything about the photos already there.
@objc(PhotosPlugin)
final class PhotosPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PhotosPlugin"
    let jsName = "Photos"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)
    ]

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

/// Wakes the app now and then, while messages are unsent or people we wrote
/// to haven't joined, so the page can try again. iOS decides when (later
/// with Low Power Mode, never for an app the person swiped away); the page
/// only says when it would like to (see `chatterSendPending`).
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

    /// Asks to be woken at `next` (ms since 1970), or not at all if nil.
    static func schedule(after next: Double?) {
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
        guard let next else { return }
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        let wanted = Date(timeIntervalSince1970: next / 1000)
        request.earliestBeginDate = max(wanted, Date().addingTimeInterval(soonest))
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            // Background App Refresh is off, or this is the simulator: the
            // next time the app is opened sends everything anyway.
        }
    }

    private func handle(_ task: BGAppRefreshTask) {
        // The page isn't loaded (the app was relaunched in the background):
        // nothing to do until it's opened, which sends everything.
        guard let controller else {
            task.setTaskCompleted(success: true)
            return
        }
        var done = false
        let finish = { (success: Bool) in
            guard !done else { return }
            done = true
            task.setTaskCompleted(success: success)
        }
        let work = Task { @MainActor in
            let next = await controller.sendPendingInPage()
            BackgroundSender.schedule(after: next)
            finish(true)
        }
        task.expirationHandler = {
            work.cancel()
            MainActor.assumeIsolated { finish(false) }
        }
    }
}

