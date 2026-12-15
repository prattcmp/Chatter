import UserNotifications

/// Puts the sender's name and their message in place of "New message",
/// from the preview that came with the notification (NotificationPreviews).
///
/// Whatever goes wrong (no preview, no key for it, a bad signature), the
/// notification stays as the server sent it. Nothing here is ever logged.
final class NotificationService: UNNotificationServiceExtension {
    private var deliver: ((UNNotificationContent) -> Void)?
    private var original: UNNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        deliver = contentHandler
        original = request.content
        finish(with: preview(of: request.content) ?? request.content)
    }

    /// iOS is about to give up: show it as it came.
    override func serviceExtensionTimeWillExpire() {
        if let original { finish(with: original) }
    }

    private func finish(with content: UNNotificationContent) {
        deliver?(content)
        deliver = nil
    }

    private func preview(of content: UNNotificationContent) -> UNNotificationContent? {
        guard let ref = content.userInfo["ref"] as? String,
            let peek = content.userInfo["peek"] as? String,
            let opened = NotificationPreviews.open(peek: peek, ref: ref, chats: NotificationPreviews.load()),
            let shown = content.mutableCopy() as? UNMutableNotificationContent
        else { return nil }

        let name = opened.chat.name ? opened.sender.name : nil
        let text = opened.chat.text && !opened.text.isEmpty ? opened.text : nil
        if let name { shown.title = name }
        if let text { shown.body = text }
        // So the app can clear it once it's read, deleted or expired.
        shown.threadIdentifier = opened.chat.thread
        var info = shown.userInfo
        info["thread"] = opened.chat.thread
        info["message"] = opened.message
        // Nothing the server or Apple saw is needed any more.
        info["peek"] = nil
        shown.userInfo = info
        return shown
    }
}
