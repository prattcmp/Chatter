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
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readVideo", returnType: CAPPluginReturnPromise),
    ]

    /// The last shared video, kept in the app's own temporary storage while
    /// the page re-encodes it. Replaced by the next share.
    private static let video = FileManager.default.temporaryDirectory.appendingPathComponent("shared-video")
    /// The most the page asks for at once (base64 makes it a third bigger).
    private static let maxRead = 8 * 1024 * 1024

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
        guard let share = ShareInbox.take(videoDestination: Self.video) else {
            call.resolve([:])
            return
        }
        var result: [String: Any] = [:]
        if let text = share.text { result["text"] = text }
        if let image = share.image { result["image"] = image.base64EncodedString() }
        if share.video != nil, let size = share.videoSize { result["video"] = ["size": size] }
        call.resolve(result)
    }

    /// Part of the shared video, as base64.
    @objc func readVideo(_ call: CAPPluginCall) {
        guard
            let offset = call.getInt("offset"), offset >= 0,
            let length = call.getInt("length"), length > 0, length <= Self.maxRead,
            let handle = try? FileHandle(forReadingFrom: Self.video)
        else {
            call.reject("No shared video")
            return
        }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: UInt64(offset))
            let data = try handle.read(upToCount: length) ?? Data()
            call.resolve(["data": data.base64EncodedString()])
        } catch {
            call.reject("Couldn't read the shared video")
        }
    }
}
