import ImageIO
import UIKit
import UniformTypeIdentifiers

/// "Chatter" in the share sheet, for links, text, an image or a video.
///
/// The extension can't send anything itself: the keys live in the app's
/// WebView. So it leaves what was shared in the app group's inbox (read by
/// ShareInboxPlugin in the app) and opens the app, where you pick a chat and
/// the message waits in its box until you send it.
///
/// Images are redrawn here as a JPEG of at most 3072px, the size the page
/// sends anyway. That keeps the hand-off small and leaves out everything else
/// the file carried, like where the photo was taken.
final class ShareViewController: UIViewController {
    private static let maxSide = 3072

    /// Read while the extension comes on screen, so the app opens sooner.
    private var reading: Task<ShareInbox.Share, Never>?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        reading = Task { await Self.collect(from: providers) }
    }

    /// There's nothing to show, but iOS puts every share extension in a
    /// sheet. The sheet is drawn in this process, so hiding the window keeps
    /// it from flashing up empty while the app opens.
    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        view.window?.alpha = 0
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Task { @MainActor in
            guard let share = await reading?.value, share.hasContent, (try? ShareInbox.save(share)) != nil else {
                return fail("Chatter couldn't open that. Try sharing a link, some text, a photo or a video.")
            }
            guard let url = ShareInbox.appURL, openApp(url) else {
                return fail("Open Chatter to choose who to send it to.")
            }
            extensionContext?.completeRequest(returningItems: nil)
        }
    }

    private func fail(_ message: String) {
        view.window?.alpha = 1
        view.backgroundColor = .systemBackground
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak self] _ in
            self?.extensionContext?.completeRequest(returningItems: nil)
        })
        present(alert, animated: true)
    }

    // MARK: - Reading what was shared

    private static func collect(from providers: [NSItemProvider]) async -> ShareInbox.Share {
        var share = ShareInbox.Share()
        var texts: [String] = []
        var link: URL?

        for provider in providers {
            if share.video == nil, share.image == nil,
                provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
            {
                share.video = await video(from: provider)
            } else if share.image == nil, share.video == nil,
                provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            {
                share.image = await image(from: provider)
            } else if link == nil, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL,
                !url.isFileURL
            {
                link = url
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String
            {
                texts.append(text)
            }
        }

        // Apps often share a page as its title plus the link: one message.
        var text = texts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        if let link, !text.contains(where: { $0.contains(link.absoluteString) }) {
            text.append(link.absoluteString)
        }
        share.text = text.isEmpty ? nil : text.joined(separator: "\n")
        return share
    }

    /// A video is copied as it is, file to file: it can be gigabytes, far
    /// more than an extension may hold in memory. The app re-encodes it.
    /// The file iOS hands over is deleted once the callback returns, so the
    /// copy happens inside it.
    private static func video(from provider: NSItemProvider) async -> URL? {
        guard let destination = ShareInbox.incomingVideo else { return nil }
        return await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.movie.identifier) { url, _ in
                guard let url else { return continuation.resume(returning: nil) }
                try? FileManager.default.removeItem(at: destination)
                do {
                    try FileManager.default.copyItem(at: url, to: destination)
                    continuation.resume(returning: destination)
                } catch {
                    continuation.resume(returning: nil)
                }
            }
        }
    }

    /// Photos hands over a file, other apps a UIImage or the bytes.
    private static func image(from provider: NSItemProvider) async -> Data? {
        guard let item = try? await provider.loadItem(forTypeIdentifier: UTType.image.identifier) else { return nil }
        let source: CGImageSource?
        switch item {
        case let url as URL: source = CGImageSourceCreateWithURL(url as CFURL, nil)
        case let data as Data: source = CGImageSourceCreateWithData(data as CFData, nil)
        case let image as UIImage: source = image.pngData().flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }
        default: source = nil
        }
        return source.flatMap(jpeg)
    }

    /// Upright, at most `maxSide`, on white (JPEGs have no transparency), and
    /// with none of the original's metadata.
    private static func jpeg(from source: CGImageSource) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSide,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }

        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        guard
            let context = CGContext(
                data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            )
        else { return nil }
        context.setFillColor(UIColor.white.cgColor)
        context.fill(rect)
        context.draw(image, in: rect)
        guard let flat = context.makeImage() else { return nil }

        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, flat, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    // MARK: - Opening the app

    /// Extensions may not call UIApplication.open directly, but the
    /// application is still in the responder chain and accepts the call.
    private func openApp(_ url: URL) -> Bool {
        let selector = NSSelectorFromString("openURL:options:completionHandler:")
        var responder: UIResponder? = self
        while let current = responder {
            if let application = current as? UIApplication, application.responds(to: selector) {
                typealias Open = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, AnyObject?) -> Void
                let open = unsafeBitCast(application.method(for: selector), to: Open.self)
                open(application, selector, url as NSURL, NSDictionary(), nil)
                return true
            }
            responder = current.next
        }
        return false
    }
}
