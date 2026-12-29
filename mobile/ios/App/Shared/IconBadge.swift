import Foundation

/// The number on the app's icon: chats with something unread, plus unread
/// mail in the Inbox. The same as the Messages and Email tabs show together
/// (frontend/lib/areas.ts).
///
/// The server can't work it out, since it never learns which messages were
/// read, so this phone keeps count, from what each part of the app knows:
///
/// - the page, while the app is open: all of it (IconBadgePlugin);
/// - the notification extension, for a message that comes while it's closed:
///   its chat, by the series of reminders that FollowUps keeps for each chat
///   with an unread message;
/// - whatever fetches mail in the background (MailInBackground.swift,
///   MailEngine.swift): the unread mail.
///
/// What's kept, in one file in the app group's container: the tags of the
/// chats that were unread when the page last said, and counts. No names and
/// no content. Readable after the first unlock, like the reminders.
///
/// Compiled into both the app and the notification extension.
enum IconBadge {
    struct State: Codable {
        /// Notification tags of the chats with something unread, as the page last said.
        var chats: [String] = []
        /// First messages from new people since then: they have no chat here yet.
        var newcomers = 0
        /// Unread mail in the Inbox: what the server has, and Private mail.
        var serverMail = 0
        var privateMail = 0
        /// The number the icon was last given.
        var shown = 0

        /// A chat counts once, however many messages are waiting in it.
        var total: Int {
            Set(chats).union(FollowUps.loadSeries().keys).count + newcomers + serverMail + privateMail
        }
    }

    private static var file: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "ChatterAppGroup") as? String else { return nil }
        return FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("IconBadge.json")
    }

    /// Nil when it can't be read (the phone wasn't unlocked since it started):
    /// better the number there was than a wrong one.
    static func load() -> State? {
        guard let file else { return nil }
        do {
            let data = try Data(contentsOf: file)
            return (try? JSONDecoder().decode(State.self, from: data)) ?? State()
        } catch CocoaError.fileReadNoSuchFile {
            return State()
        } catch {
            return nil
        }
    }

    static func save(_ state: State) {
        guard let file, let data = try? JSONEncoder().encode(state) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// The number for a notification that's about to show, once
    /// `FollowUps.messageArrived` has noted its chat. `newcomer`: it's a first
    /// message from someone new. Nil: the icon stays as it is.
    static func messageArrived(newcomer: Bool = false) -> Int? {
        guard var state = load() else { return nil }
        if newcomer { state.newcomers += 1 }
        state.shown = state.total
        save(state)
        return state.shown
    }
}
