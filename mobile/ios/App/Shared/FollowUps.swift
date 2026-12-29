import Foundation
import UserNotifications

/// Reminders about unread messages (shared/chat/follow_ups.ts), kept and
/// scheduled on this phone alone: the server never learns what was read.
///
/// The notification extension calls `messageArrived` for each notification
/// about a chat it recognizes. That schedules, as local notifications:
///
/// - 10 minutes: one for that message.
/// - 1 hour, 24 hours, 3 days, 7 days, 1 month: one series per chat, counted
///   from the oldest message there that's still unread. While a series is
///   running, newer messages don't start another.
///
/// The app takes reminders back once their message is read, deleted or
/// gone, and ends a chat's series then, so its next message starts a new one
/// (FollowUpsPlugin, and `syncFollowUps` in frontend/lib/native.ts). Like the
/// notifications they follow, reminders say nothing about the message.
///
/// What's kept, in one file in the app group's container: which reminders
/// are on, each chat's running series (its notification tag, mailbox ref,
/// ring and when it started) and the chat on screen. No names and no
/// content. Readable after the first unlock, like the chats' ring keys.
///
/// The app's icon counts the chats with a running series (IconBadge).
///
/// Compiled into both the app and the notification extension.
enum FollowUps {
    enum Interval: String, CaseIterable {
        case tenMinutes = "10m"
        case hour = "1h"
        case day = "24h"
        case threeDays = "3d"
        case week = "7d"
        case month = "1mo"

        /// One for every message, rather than one per chat's series.
        var perMessage: Bool { self == .tenMinutes }

        func due(after start: Date) -> Date {
            let calendar = Calendar.current
            switch self {
            case .tenMinutes: return start.addingTimeInterval(10 * 60)
            case .hour: return start.addingTimeInterval(60 * 60)
            case .day: return start.addingTimeInterval(24 * 60 * 60)
            case .threeDays: return calendar.date(byAdding: .day, value: 3, to: start) ?? start
            case .week: return calendar.date(byAdding: .day, value: 7, to: start) ?? start
            case .month: return calendar.date(byAdding: .month, value: 1, to: start) ?? start
            }
        }

        var body: String {
            switch self {
            case .tenMinutes: return "A message from 10 minutes ago is still unread."
            case .hour: return "A message from an hour ago is still unread."
            case .day: return "A message from 24 hours ago is still unread."
            case .threeDays: return "A message from 3 days ago is still unread."
            case .week: return "A message from a week ago is still unread."
            case .month: return "A message from a month ago is still unread."
            }
        }
    }

    /// Until the app says otherwise: as DEFAULT_FOLLOW_UPS in shared/chat/follow_ups.ts.
    static let defaults: [Interval] = [.tenMinutes, .hour, .day]

    /// A chat's reminders, counted from its oldest unread message.
    struct Series: Codable {
        /// The mailbox ref and ring the message's notification came with:
        /// a tapped reminder opens the chat the same way, and the app can
        /// tell when that message has been read.
        var ref: String
        var ring: String
        var start: Date
    }

    /// Every reminder's id starts with this. Then the chat's notification tag,
    /// the interval and (10 minutes) the mailbox ref, all without dots.
    static let prefix = "chatter.follow-up."

    private struct State: Codable {
        /// Interval ids; nil until the app says (the defaults).
        var on: [String]?
        var series: [String: Series] = [:]
        var showing: String?
    }

    private static var file: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "ChatterAppGroup") as? String else { return nil }
        return FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("FollowUps.json")
    }

    private static func load() -> State {
        guard let file, let data = try? Data(contentsOf: file) else { return State() }
        return (try? JSONDecoder().decode(State.self, from: data)) ?? State()
    }

    private static func update(_ change: (inout State) -> Void) {
        var state = load()
        change(&state)
        guard let file, let data = try? JSONEncoder().encode(state) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private static var center: UNUserNotificationCenter { .current() }

    // MARK: - Settings

    static var enabled: [Interval] {
        guard let saved = load().on else { return defaults }
        return Interval.allCases.filter { saved.contains($0.rawValue) }
    }

    /// The chat on screen in the app: its messages are read as they come in.
    static var showing: String? {
        get { load().showing }
        set { update { $0.showing = newValue } }
    }

    static func loadSeries() -> [String: Series] { load().series }

    // MARK: - Scheduling (the notification extension)

    /// A notification about chat `thread` arrived for the message sent as `ref`.
    static func messageArrived(thread: String, ref: String, ring: String, at now: Date = Date(), done: @escaping () -> Void) {
        guard showing != thread else { return done() }
        let on = enabled
        var requests: [UNNotificationRequest] = []
        if on.contains(.tenMinutes),
            let reminder = request(thread: thread, interval: .tenMinutes, series: Series(ref: ref, ring: ring, start: now))
        {
            requests.append(reminder)
        }
        if loadSeries()[thread] == nil {
            let series = Series(ref: ref, ring: ring, start: now)
            update { $0.series[thread] = series }
            requests += on.filter { !$0.perMessage }.compactMap { request(thread: thread, interval: $0, series: series) }
        }
        add(requests, done: done)
    }

    static func id(thread: String, interval: Interval, ref: String) -> String {
        interval.perMessage ? "\(prefix)\(thread).\(interval.rawValue).\(ref)" : "\(prefix)\(thread).\(interval.rawValue)"
    }

    /// Nil once it's too late for it.
    static func request(thread: String, interval: Interval, series: Series) -> UNNotificationRequest? {
        let wait = interval.due(after: series.start).timeIntervalSinceNow
        guard wait >= 1 else { return nil }
        let content = UNMutableNotificationContent()
        content.title = "Chatter"
        content.body = interval.body
        content.sound = .default
        content.threadIdentifier = thread
        content.userInfo = ["thread": thread, "ref": series.ref, "ring": series.ring, "followUp": interval.rawValue]
        return UNNotificationRequest(
            identifier: id(thread: thread, interval: interval, ref: series.ref),
            content: content,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false)
        )
    }

    private static func add(_ requests: [UNNotificationRequest], done: @escaping () -> Void) {
        let group = DispatchGroup()
        for request in requests {
            group.enter()
            center.add(request) { _ in group.leave() }
        }
        group.notify(queue: .main, execute: done)
    }

    // MARK: - The app's side (FollowUpsPlugin)

    /// Which reminders are on. Ones turned off are taken back; ones turned on
    /// join the running series, if it isn't too late for them.
    static func configure(_ on: [Interval], done: @escaping () -> Void) {
        update { $0.on = on.map(\.rawValue) }
        pending { requests in
            let off = Set(Interval.allCases.map(\.rawValue)).subtracting(on.map(\.rawValue))
            center.removePendingNotificationRequests(
                withIdentifiers: requests.filter { off.contains($0.content.userInfo["followUp"] as? String ?? "") }
                    .map(\.identifier)
            )
            let scheduled = Set(requests.map(\.identifier))
            var added: [UNNotificationRequest] = []
            for (thread, series) in loadSeries() {
                for interval in on where !interval.perMessage {
                    guard !scheduled.contains(id(thread: thread, interval: interval, ref: series.ref)),
                        let reminder = request(thread: thread, interval: interval, series: series)
                    else { continue }
                    added.append(reminder)
                }
            }
            add(added, done: done)
        }
    }

    /// Reminders still to come.
    static func pending(_ done: @escaping ([UNNotificationRequest]) -> Void) {
        center.getPendingNotificationRequests { requests in
            done(requests.filter { $0.identifier.hasPrefix(prefix) })
        }
    }

    /// Takes back these reminders, and ends these chats' series.
    static func cancel(ids: [String], threads: [String], done: @escaping () -> Void) {
        let ending = Set(threads)
        update { state in for thread in ending { state.series[thread] = nil } }
        pending { requests in
            let series = requests.filter { request in
                guard let thread = request.content.userInfo["thread"] as? String,
                    let interval = Interval(rawValue: request.content.userInfo["followUp"] as? String ?? "")
                else { return false }
                return ending.contains(thread) && !interval.perMessage
            }
            let gone = Array(Set(ids).union(series.map(\.identifier)))
            center.removePendingNotificationRequests(withIdentifiers: gone)
            center.removeDeliveredNotifications(withIdentifiers: gone)
            done()
        }
    }

    /// Signing out: nothing about this account's chats stays.
    static func reset(done: @escaping () -> Void) {
        if let file { try? FileManager.default.removeItem(at: file) }
        pending { requests in
            center.removePendingNotificationRequests(withIdentifiers: requests.map(\.identifier))
            done()
        }
    }
}
