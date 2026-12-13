import Capacitor
import UIKit

/// Hands the page whatever was shared to Chatter from another app (see
/// ShareExtension). The page asks with `take()` when it starts, and again
/// whenever this plugin says a share has arrived, i.e. when the extension
/// brought the app back to the front.
@objc(ShareInboxPlugin)
final class ShareInboxPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShareInboxPlugin"
    let jsName = "ShareInbox"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise)
    ]

    override func load() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(didBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil
        )
    }

    @objc private func didBecomeActive() {
        // Kept until the page listens, in case it's still loading.
        if ShareInbox.hasShare { notifyListeners("shared", data: [:], retainUntilConsumed: true) }
    }

    @objc func take(_ call: CAPPluginCall) {
        guard let share = ShareInbox.take() else {
            call.resolve([:])
            return
        }
        var result: [String: Any] = [:]
        if let text = share.text { result["text"] = text }
        if let image = share.image { result["image"] = image.base64EncodedString() }
        call.resolve(result)
    }
}
