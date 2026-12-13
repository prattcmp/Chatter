import Foundation

/// What the share extension leaves for the app: one share at a time, in the
/// app group's container, until the app takes it (or it goes stale).
///
/// Compiled into both the app and the extension.
enum ShareInbox {
    /// A share nobody came back for is dropped rather than offered later.
    static let maxAge: TimeInterval = 15 * 60

    struct Share: Codable {
        /// A link, some text, or both on separate lines.
        var text: String?
        /// A JPEG, kept beside the record rather than in it.
        var image: Data?
        var sharedAt = Date()

        var hasContent: Bool { text != nil || image != nil }

        enum CodingKeys: String, CodingKey { case text, sharedAt }
    }

    /// The app's bundle id. An extension's id is always the app's plus one part.
    private static var appBundleID: String? {
        guard var id = Bundle.main.bundleIdentifier else { return nil }
        if Bundle.main.bundleURL.pathExtension == "appex", let dot = id.lastIndex(of: ".") {
            id = String(id[..<dot])
        }
        return id
    }

    /// Opens the app (its Info.plist registers its bundle id as a URL scheme).
    static var appURL: URL? { appBundleID.flatMap { URL(string: "\($0)://share") } }

    private static var folder: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "ChatterAppGroup") as? String else { return nil }
        return FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("Share", isDirectory: true)
    }

    static func save(_ share: Share) throws {
        guard let folder else { throw CocoaError(.fileNoSuchFile) }
        let files = FileManager.default
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        // Readable only while the iPhone is unlocked.
        if let image = share.image {
            try image.write(to: folder.appendingPathComponent("image.jpg"), options: [.atomic, .completeFileProtection])
        }
        // Written last: the record is what says the share is complete.
        try JSONEncoder().encode(share)
            .write(to: folder.appendingPathComponent("share.json"), options: [.atomic, .completeFileProtection])
    }

    /// The waiting share, if any, removing it so it's only handed over once.
    static func take() -> Share? {
        guard let folder else { return nil }
        defer { try? FileManager.default.removeItem(at: folder) }
        guard
            let record = try? Data(contentsOf: folder.appendingPathComponent("share.json")),
            var share = try? JSONDecoder().decode(Share.self, from: record),
            -share.sharedAt.timeIntervalSinceNow < maxAge
        else { return nil }
        share.image = try? Data(contentsOf: folder.appendingPathComponent("image.jpg"))
        return share.hasContent ? share : nil
    }

    /// Whether a share is waiting, without taking it.
    static var hasShare: Bool {
        folder.map { FileManager.default.fileExists(atPath: $0.appendingPathComponent("share.json").path) } ?? false
    }
}
