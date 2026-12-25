import ActivityKit
import AlarmKit
import AppIntents
import Foundation
import SwiftUI

/// Schedules the calendar's alarms with AlarmKit. AlarmKit keeps alarms in the system, so they
/// ring while the app is closed; the app only keeps them in step with its plan whenever it runs.
@available(iOS 26.0, *)
enum AlarmKitScheduler {
    /// The app's button color (--btn), as a literal since the system draws the alarm.
    private static let tintColor = Color(red: 0x4A / 255, green: 0x63 / 255, blue: 0xE8 / 255)

    static func authorization() -> String {
        name(of: AlarmManager.shared.authorizationState)
    }

    static func requestAuthorization() async -> String {
        do {
            return name(of: try await AlarmManager.shared.requestAuthorization())
        } catch {
            return authorization()
        }
    }

    private static func name(of state: AlarmManager.AuthorizationState) -> String {
        switch state {
        case .authorized: "authorized"
        case .denied: "denied"
        case .notDetermined: "notDetermined"
        @unknown default: "notDetermined"
        }
    }

    /// An alarm that hasn't rung yet.
    private static func isPending(_ alarm: Alarm) -> Bool {
        alarm.state == .scheduled || alarm.state == .countdown
    }

    // MARK: - Syncing

    private static var queue: Task<Void, Never>?

    /// Runs changes one at a time so two syncs can't schedule duplicates.
    private static func serialized<T>(_ work: @escaping () async throws -> T) async throws -> T {
        let previous = queue
        let task = Task {
            await previous?.value
            return try await work()
        }
        queue = Task { _ = try? await task.value }
        return try await task.value
    }

    /// Brings the scheduled alarms in line with `planned`. Snoozed alarms aren't tracked, so a sync
    /// never cancels them. Progress is saved after each step.
    static func sync(_ planned: [PlannedAlarm]) async throws -> Int {
        try await serialized {
            let manager = AlarmManager.shared
            if !planned.isEmpty {
                guard try await manager.requestAuthorization() == .authorized else {
                    throw AlarmAccessDenied()
                }
            }
            let alarms = (try? manager.alarms) ?? []
            let existing = Set(alarms.map(\.id))
            let waiting = Set(alarms.filter(isPending).map(\.id))

            // Forget alarms that already rang or were removed outside the app.
            var records = TrackedAlarms.load().filter { existing.contains($0.id) }
            TrackedAlarms.save(records)

            let now = Date()
            let upcoming = planned.filter { $0.date > now }
            var scheduled = Set(records.map(\.signature))
            for alarm in upcoming where !scheduled.contains(alarm.signature) {
                let id = try await schedule(alarm, using: manager)
                records.append(TrackedAlarm(id: id, signature: alarm.signature))
                scheduled.insert(alarm.signature)
                TrackedAlarms.save(records)
            }

            // Remove alarms that are no longer planned, and duplicates.
            let wanted = Set(upcoming.map(\.signature))
            var kept = Set<String>()
            for record in records {
                if wanted.contains(record.signature), kept.insert(record.signature).inserted { continue }
                // Never cancel an alarm that's ringing right now.
                if waiting.contains(record.id) {
                    try? manager.cancel(id: record.id)
                }
                records.removeAll { $0.id == record.id }
                TrackedAlarms.save(records)
            }
            return records.count
        }
    }

    // MARK: - One alarm

    /// The alert, with a Snooze button when `snoozable`. iOS 26.1 added initializers without a
    /// stop button (iOS draws its own); iOS 26.0 needs one passed in.
    private static func alertPresentation(title: String, snoozable: Bool) -> AlarmPresentation.Alert {
        // iOS fills this button with the tint, so the label must contrast with it.
        let snooze = AlarmButton(text: "Snooze", textColor: .white, systemImageName: "zzz")
        if #available(iOS 26.1, *) {
            guard snoozable else { return AlarmPresentation.Alert(title: "\(title)") }
            // `.custom` runs SnoozeIntent, which can snooze until an exact time (the start).
            return AlarmPresentation.Alert(title: "\(title)", secondaryButton: snooze, secondaryButtonBehavior: .custom)
        } else {
            let stop = AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.circle")
            return AlarmPresentation.Alert(
                title: "\(title)",
                stopButton: stop,
                secondaryButton: snoozable ? snooze : nil,
                secondaryButtonBehavior: snoozable ? .custom : nil
            )
        }
    }

    /// Schedules one alarm, with a Snooze button unless snoozing is off or would have nothing to
    /// wait for ("until it starts" on an alarm that rings at the start).
    @discardableResult
    static func schedule(_ alarm: PlannedAlarm, using manager: AlarmManager) async throws -> UUID {
        let id = UUID()
        let snoozeMinutes: Int? = switch alarm.snooze {
        case ..<0: nil
        case 0: alarm.meetingStart > alarm.date ? 0 : nil
        default: alarm.snooze
        }

        let alert = alertPresentation(title: alarm.title, snoozable: snoozeMinutes != nil)
        let snoozeIntent = snoozeMinutes.map {
            SnoozeIntent(alarmID: id, alarm: alarm, snoozeMinutes: $0)
        }

        let attributes = AlarmAttributes<MeetingMetadata>(
            presentation: AlarmPresentation(alert: alert, countdown: nil),
            metadata: MeetingMetadata(meetingTitle: alarm.title, meetingStart: alarm.meetingStart),
            tintColor: tintColor
        )
        let sound: AlertConfiguration.AlertSound = alarm.soundFile.map { .named($0) } ?? .default
        _ = try await manager.schedule(
            id: id,
            configuration: AlarmManager.AlarmConfiguration(
                countdownDuration: nil,
                schedule: .fixed(alarm.date),
                attributes: attributes,
                secondaryIntent: snoozeIntent,
                sound: sound
            )
        )
        return id
    }

    /// Called by SnoozeIntent: silences the ringing alarm and schedules it again later.
    static func snooze(alarmID: UUID?, alarm: PlannedAlarm, minutes: Int) async throws {
        let manager = AlarmManager.shared
        if let alarmID {
            try? manager.stop(id: alarmID)
        }
        let fireDate = minutes == 0 ? alarm.meetingStart : Date.now.addingTimeInterval(Double(minutes) * 60)
        guard fireDate > .now else { return }
        try await schedule(
            PlannedAlarm(
                date: fireDate,
                title: alarm.title,
                meetingStart: alarm.meetingStart,
                sound: alarm.sound,
                volume: alarm.volume,
                escalates: alarm.escalates,
                // Rung again at the start: nothing left to wait for.
                snooze: minutes == 0 ? -1 : minutes
            ),
            using: manager
        )
    }
}

@available(iOS 26.0, *)
struct AlarmAccessDenied: LocalizedError {
    var errorDescription: String? { "Alarm access is off for this app. Turn it on in Settings." }
}

/// Extra details attached to each alarm.
@available(iOS 26.0, *)
struct MeetingMetadata: AlarmMetadata {
    var meetingTitle: String?
    var meetingStart: Date?
}

/// Runs when an alarm's Snooze button is tapped: stops the alarm and schedules a new one, when the
/// event starts or some minutes from now. iOS runs it in the app's process without opening the app.
@available(iOS 26.0, *)
struct SnoozeIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Snooze Alarm"
    static let isDiscoverable = false

    @Parameter(title: "Alarm ID")
    var alarmID: String

    @Parameter(title: "Alarm Title")
    var alarmTitle: String

    @Parameter(title: "Event Start")
    var meetingStart: Date

    /// 0 means "until the event starts".
    @Parameter(title: "Snooze Minutes")
    var snoozeMinutes: Int

    @Parameter(title: "Sound")
    var sound: String

    @Parameter(title: "Volume")
    var volume: String

    @Parameter(title: "Gradually Louder")
    var escalates: Bool

    init() {}

    init(alarmID: UUID, alarm: PlannedAlarm, snoozeMinutes: Int) {
        self.alarmID = alarmID.uuidString
        alarmTitle = alarm.title
        meetingStart = alarm.meetingStart
        self.snoozeMinutes = snoozeMinutes
        sound = alarm.sound
        volume = alarm.volume
        escalates = alarm.escalates
    }

    func perform() async throws -> some IntentResult {
        try await AlarmKitScheduler.snooze(
            alarmID: UUID(uuidString: alarmID),
            alarm: PlannedAlarm(
                date: .now,
                title: alarmTitle,
                meetingStart: meetingStart,
                sound: sound,
                volume: volume,
                escalates: escalates,
                snooze: snoozeMinutes
            ),
            minutes: snoozeMinutes
        )
        return .result()
    }
}

/// A scheduled AlarmKit alarm and the signature of what it was scheduled for.
private struct TrackedAlarm: Codable {
    let id: UUID
    let signature: String
}

/// The app's scheduled alarms, so a sync changes only what it must.
private enum TrackedAlarms {
    private static let storageKey = "alarmKitTrackedAlarms"

    static func load() -> [TrackedAlarm] {
        guard let data = UserDefaults.standard.data(forKey: storageKey) else { return [] }
        return (try? JSONDecoder().decode([TrackedAlarm].self, from: data)) ?? []
    }

    static func save(_ records: [TrackedAlarm]) {
        UserDefaults.standard.set(try? JSONEncoder().encode(records), forKey: storageKey)
    }
}
