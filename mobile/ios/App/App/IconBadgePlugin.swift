import Capacitor
import UIKit
import UserNotifications

extension IconBadge {
    /// Changes what's counted, and puts the new number on the icon. iOS shows
    /// it only if the person allows badges for the app.
    @MainActor
    static func update(_ change: (inout State) -> Void) {
        guard var state = load() else { return }
        let before = state.shown
        change(&state)
        state.shown = state.total
        save(state)
        // Not 0 over and over: iOS may take it as a wish to clear Notification Center too.
        guard state.shown > 0 || before > 0 else { return }
        UNUserNotificationCenter.current().setBadgeCount(state.shown, withCompletionHandler: nil)
    }

    /// Unread mail, as found while the app is closed. With the app open, the
    /// page knows better: it may have a change that isn't out yet.
    @MainActor
    static func mailFetched(server: Int? = nil, own: Int? = nil) {
        guard UIApplication.shared.applicationState == .background else { return }
        update { state in
            if let server { state.serverMail = server }
            if let own { state.privateMail = own }
        }
    }
}

/// How the page says what's unread (frontend/lib/native.ts).
@objc(IconBadgePlugin)
final class IconBadgePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "IconBadgePlugin"
    let jsName = "IconBadge"
    let pluginMethods: [CAPPluginMethod] = ["chats", "mail", "clear"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    /// The chats with something unread, by their notification tags: all of them.
    @objc func chats(_ call: CAPPluginCall) {
        guard let unread = call.getArray("unread", String.self) else { return call.reject("Expected the unread chats") }
        ownSite(call) {
            IconBadge.update { state in
                state.chats = unread
                state.newcomers = 0
            }
            call.resolve()
        }
    }

    /// Unread mail in the Inbox. What's left out stays as it was.
    @objc func mail(_ call: CAPPluginCall) {
        let server = call.getInt("server")
        let own = call.getInt("own")
        ownSite(call) {
            IconBadge.update { state in
                if let server { state.serverMail = server }
                if let own { state.privateMail = own }
            }
            call.resolve()
        }
    }

    /// Signed out: nothing of this account's is counted. (Its reminders went first: FollowUpsPlugin.)
    @objc func clear(_ call: CAPPluginCall) {
        ownSite(call) {
            IconBadge.update { $0 = IconBadge.State() }
            call.resolve()
        }
    }

    /// Only for the app's own page, as with SecureStorePlugin.
    private func ownSite(_ call: CAPPluginCall, _ work: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async {
            guard let site = self.bridge?.config.serverURL, let page = self.bridge?.webView?.url,
                page.scheme == site.scheme, page.host == site.host, page.port == site.port
            else {
                call.reject("Only available on the app's own site")
                return
            }
            MainActor.assumeIsolated { work() }
        }
    }
}
