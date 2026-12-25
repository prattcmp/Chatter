import Capacitor
import Foundation

/// The `AlarmKit` Capacitor plugin (frontend/calendar/lib/alarmkit.ts): on iOS 26 and later the
/// calendar's alarms ring as real system alarms, through Silent mode and Focus, with the alarm's
/// tone and a Snooze button. On older iOS `status` says it isn't available and the
/// app uses notifications instead (AlarmNotificationsPlugin).
@objc(AlarmKitPlugin)
public class AlarmKitPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AlarmKitPlugin"
    public let jsName = "AlarmKit"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
    ]

    /// `{ available, authorization }`; authorization is notDetermined, authorized, denied or unavailable.
    @objc func status(_ call: CAPPluginCall) {
        if #available(iOS 26.0, *) {
            call.resolve(["available": true, "authorization": AlarmKitScheduler.authorization()])
        } else {
            call.resolve(["available": false, "authorization": "unavailable"])
        }
    }

    /// Shows the system's "Allow alarms?" prompt the first time; later just reports the answer.
    @objc func requestAuthorization(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else {
            call.resolve(["available": false, "authorization": "unavailable"])
            return
        }
        Task {
            let state = await AlarmKitScheduler.requestAuthorization()
            call.resolve(["available": true, "authorization": state])
        }
    }

    /// Makes the scheduled alarms match `alarms` (the app's whole plan): alarms that already match
    /// are left alone, new ones are scheduled first, then ones no longer planned are cancelled.
    @objc func sync(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else {
            call.reject("Alarms need iOS 26 or later", "UNAVAILABLE")
            return
        }
        let planned = (call.getArray("alarms", JSObject.self) ?? []).compactMap(PlannedAlarm.init(json:))
        Task {
            do {
                let count = try await AlarmKitScheduler.sync(planned)
                call.resolve(["scheduled": count])
            } catch {
                call.reject(error.localizedDescription, "SYNC_FAILED", error)
            }
        }
    }
}

/// One alarm as the app plans it (frontend/calendar/lib/alarms.ts).
struct PlannedAlarm {
    /// When it rings.
    let date: Date
    /// Shown on the alarm (with "· in 15 min" for cascading alarms).
    let title: String
    let meetingStart: Date
    /// A tone (chime, glow…) or "system".
    let sound: String
    /// soft, medium or full.
    let volume: String
    let escalates: Bool
    /// Minutes; 0 for "until it starts", -1 for no Snooze button.
    let snooze: Int

    init?(json: JSObject) {
        guard
            let at = (json["at"] as? NSNumber)?.doubleValue,
            let start = (json["start"] as? NSNumber)?.doubleValue,
            let title = json["title"] as? String
        else { return nil }
        date = Date(timeIntervalSince1970: at / 1000)
        meetingStart = Date(timeIntervalSince1970: start / 1000)
        self.title = title
        sound = json["sound"] as? String ?? "system"
        volume = json["volume"] as? String ?? "full"
        escalates = json["escalates"] as? Bool ?? false
        snooze = (json["snooze"] as? NSNumber)?.intValue ?? -1
    }

    init(date: Date, title: String, meetingStart: Date, sound: String, volume: String, escalates: Bool, snooze: Int) {
        self.date = date
        self.title = title
        self.meetingStart = meetingStart
        self.sound = sound
        self.volume = volume
        self.escalates = escalates
        self.snooze = snooze
    }

    /// Everything that affects how it rings: a scheduled alarm with the same signature is kept.
    var signature: String {
        [
            String(Int(date.timeIntervalSince1970)),
            String(Int(meetingStart.timeIntervalSince1970)),
            title,
            sound,
            volume,
            escalates ? "escalating" : "steady",
            String(snooze),
        ].joined(separator: "|")
    }

    /// The bundled tone (App/Sounds), or nil for the system sound.
    var soundFile: String? {
        guard sound != "system" else { return nil }
        let suffix = volume == "full" ? "" : "-\(volume)"
        return escalates ? "\(sound)\(suffix)-escalating.caf" : "\(sound)\(suffix).wav"
    }
}
