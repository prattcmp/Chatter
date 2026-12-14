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
        /// A video file, as it was shared: too big to read into memory, so
        /// it's moved, not copied, and the page reads it in pieces and
        /// re-encodes it (which leaves its metadata behind).
        var video: URL?
        var videoSize: Int?
        var sharedAt = Date()

        var hasContent: Bool { text != nil || image != nil || video != nil }

        enum CodingKeys: String, CodingKey { case text, videoSize, sharedAt }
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

    /// Where the extension copies a shared video before `save` moves it in.
    static var incomingVideo: URL? {
        folder?.deletingLastPathComponent().appendingPathComponent("ShareIncoming.video")
    }

    static func save(_ share: Share) throws {
        guard let folder else { throw CocoaError(.fileNoSuchFile) }
        let files = FileManager.default
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        var share = share
        // Readable only while the iPhone is unlocked.
        if let image = share.image {
            try image.write(to: folder.appendingPathComponent("image.jpg"), options: [.atomic, .completeFileProtection])
        }
        if let video = share.video {
            let kept = folder.appendingPathComponent("video")
            try files.moveItem(at: video, to: kept)
            try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: kept.path)
            share.videoSize = (try files.attributesOfItem(atPath: kept.path)[.size] as? NSNumber)?.intValue
        }
        // Written last: the record is what says the share is complete.
        try JSONEncoder().encode(share)
            .write(to: folder.appendingPathComponent("share.json"), options: [.atomic, .completeFileProtection])
    }

    /// The waiting share, if any, removing it so it's only handed over once.
    /// A video is moved to `videoDestination` (the app's own storage), where
    /// the page reads it from.
    static func take(videoDestination: URL? = nil) -> Share? {
        guard let folder else { return nil }
        defer { try? FileManager.default.removeItem(at: folder) }
        guard
            let record = try? Data(contentsOf: folder.appendingPathComponent("share.json")),
            var share = try? JSONDecoder().decode(Share.self, from: record),
            -share.sharedAt.timeIntervalSinceNow < maxAge
        else { return nil }
        share.image = try? Data(contentsOf: folder.appendingPathComponent("image.jpg"))
        let video = folder.appendingPathComponent("video")
        if let videoDestination, share.videoSize != nil, FileManager.default.fileExists(atPath: video.path) {
            try? FileManager.default.removeItem(at: videoDestination)
            if (try? FileManager.default.moveItem(at: video, to: videoDestination)) != nil {
                share.video = videoDestination
            }
        }
        if share.video == nil { share.videoSize = nil }
        return share.hasContent ? share : nil
    }

    /// Whether a share is waiting, without taking it.
    static var hasShare: Bool {
        folder.map { FileManager.default.fileExists(atPath: $0.appendingPathComponent("share.json").path) } ?? false
    }
}
