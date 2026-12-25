import Capacitor
import UserNotifications

/// The calendar's alarms as notifications on this phone, where real alarms (AlarmKitPlugin) aren't
/// available or allowed (frontend/calendar/lib/alarm_notifications.ts). Each plays its tone and has
/// Snooze and Dismiss buttons.
///
/// It only ever touches notifications whose id starts with its own prefix: reminders about unread
/// messages (FollowUps) wait in the same list. Capacitor has one handler for local notifications,
/// FollowUpsPlugin, which passes the ones for alarms on to this plugin.
@objc(AlarmNotificationsPlugin)
final class AlarmNotificationsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AlarmNotificationsPlugin"
    let jsName = "AlarmNotifications"
    let pluginMethods: [CAPPluginMethod] = ["permission", "requestPermission", "sync"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    static let prefix = "chatter.alarm."
    /// With Snooze and Dismiss, and with Dismiss alone.
    private static let snoozable = "chatter.alarm"
    private static let plain = "chatter.alarm.plain"

    private var center: UNUserNotificationCenter { .current() }

    override func load() {
        // Snooze opens the app for a moment, so the page can set the next alarm.
        let snooze = UNNotificationAction(identifier: "snooze", title: "Snooze", options: [.foreground])
        let dismiss = UNNotificationAction(identifier: "dismiss", title: "Dismiss", options: [.destructive])
        let mine = [
            UNNotificationCategory(identifier: Self.snoozable, actions: [snooze, dismiss], intentIdentifiers: []),
            UNNotificationCategory(identifier: Self.plain, actions: [dismiss], intentIdentifiers: []),
        ]
        center.getNotificationCategories { existing in
            let others = existing.filter { $0.identifier != Self.snoozable && $0.identifier != Self.plain }
            UNUserNotificationCenter.current().setNotificationCategories(others.union(mine))
        }
    }

    // MARK: - From FollowUpsPlugin

    /// An alarm came while the app is open: the page shows its alarm screen, the notification plays
    /// the tone.
    func willPresent(_ notification: UNNotification) -> UNNotificationPresentationOptions {
        notifyListeners("rang", data: ["data": Self.data(of: notification)])
        return [.sound]
    }

    func didReceive(_ response: UNNotificationResponse) {
        let action: String
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier: action = "open"
        case "snooze": action = "snooze"
        default: action = "dismiss"
        }
        // Kept until the page listens: a tap can be what opened the app.
        notifyListeners(
            "action",
            data: ["action": action, "data": Self.data(of: response.notification)],
            retainUntilConsumed: true
        )
    }

    private static func data(of notification: UNNotification) -> String {
        notification.request.content.userInfo["alarm"] as? String ?? ""
    }

    // MARK: - From the page

    @objc func permission(_ call: CAPPluginCall) {
        center.getNotificationSettings { settings in
            call.resolve(["state": Self.name(of: settings.authorizationStatus)])
        }
    }

    @objc func requestPermission(_ call: CAPPluginCall) {
        center.requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            call.resolve(["state": granted ? "granted" : "denied"])
        }
    }

    private static func name(of status: UNAuthorizationStatus) -> String {
        switch status {
        case .authorized, .provisional, .ephemeral: return "granted"
        case .denied: return "denied"
        default: return "prompt"
        }
    }

    /// Makes the waiting alarms match `alarms`. An alarm with an id that's already waiting takes its
    /// place, so none is missing in between.
    @objc func sync(_ call: CAPPluginCall) {
        let requests = (call.getArray("alarms", JSObject.self) ?? []).compactMap(Self.request(for:))
        let wanted = Set(requests.map(\.identifier))
        let center = center
        center.getPendingNotificationRequests { pending in
            let old = pending.map(\.identifier).filter { $0.hasPrefix(Self.prefix) && !wanted.contains($0) }
            center.removePendingNotificationRequests(withIdentifiers: old)
            let group = DispatchGroup()
            for request in requests {
                group.enter()
                center.add(request) { _ in group.leave() }
            }
            group.notify(queue: .main) { call.resolve() }
        }
    }

    /// Nil for one that can't be read, or whose time has passed.
    private static func request(for alarm: JSObject) -> UNNotificationRequest? {
        guard let id = alarm["id"] as? String, let title = alarm["title"] as? String,
            let at = (alarm["at"] as? NSNumber)?.doubleValue
        else { return nil }
        let date = Date(timeIntervalSince1970: at / 1000)
        guard date.timeIntervalSinceNow > 0 else { return nil }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = alarm["body"] as? String ?? ""
        content.sound = (alarm["sound"] as? String).map { UNNotificationSound(named: UNNotificationSoundName($0)) } ?? .default
        content.categoryIdentifier = alarm["snoozable"] as? Bool == true ? snoozable : plain
        content.userInfo = ["alarm": alarm["data"] as? String ?? ""]
        let parts = Calendar(identifier: .gregorian).dateComponents(
            in: TimeZone(identifier: "UTC") ?? .current, from: date
        )
        var when = DateComponents()
        when.timeZone = parts.timeZone
        when.year = parts.year
        when.month = parts.month
        when.day = parts.day
        when.hour = parts.hour
        when.minute = parts.minute
        when.second = parts.second
        return UNNotificationRequest(
            identifier: prefix + id,
            content: content,
            trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
        )
    }
}
