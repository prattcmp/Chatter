import UserNotifications

/// Works out which chat a notification is about (NotificationChats), groups
/// it with that chat's others, and sets up the reminders about unread
/// messages (FollowUps).
///
/// The notification carries nothing about the message, and nothing here
/// adds any: it still says "New message". Whatever goes wrong (no matching
/// chat, the phone not unlocked since it started), it's shown as it came.
/// Nothing here is ever logged.
final class NotificationService: UNNotificationServiceExtension {
    private var deliver: ((UNNotificationContent) -> Void)?
    private var original: UNNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        deliver = contentHandler
        original = request.content
        let content = request.content
        guard let ref = content.userInfo["ref"] as? String,
            let ring = content.userInfo["ring"] as? String,
            let chat = NotificationChats.chat(ref: ref, ring: ring, chats: NotificationChats.load()),
            let shown = content.mutableCopy() as? UNMutableNotificationContent
        else { return finish(with: content) }

        // So the app can clear it once it's read, deleted or expired.
        shown.threadIdentifier = chat.thread
        var info = shown.userInfo
        info["thread"] = chat.thread
        shown.userInfo = info
        FollowUps.messageArrived(thread: chat.thread, ref: ref, ring: ring) {
            self.finish(with: shown)
        }
    }

    /// iOS is about to give up: show it as it came.
    override func serviceExtensionTimeWillExpire() {
        if let original { finish(with: original) }
    }

    private func finish(with content: UNNotificationContent) {
        deliver?(content)
        deliver = nil
    }
}
