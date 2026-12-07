// Generates the iOS app icon and launch-screen logo from the web app's SVGs.
//
//   swift mobile/scripts/generate_assets.swift   (from the repo root)
//
// Rerun after changing frontend/img/chatter-app-icon.svg. Needs only macOS:
// AppKit rasterizes the SVG, so no image tools have to be installed.
import AppKit

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let source = root.appendingPathComponent("frontend/img/chatter-app-icon.svg")
let assets = root.appendingPathComponent("mobile/ios/App/App/Assets.xcassets")

guard var svg = try? String(contentsOf: source, encoding: .utf8) else {
    fatalError("Run from the repo root (couldn't read \(source.path))")
}

/// Renders `svg` into a `size`×`size` PNG. App Store icons must be opaque.
func render(_ svg: String, size: Int, opaque: Bool, to url: URL) {
    guard let image = NSImage(data: Data(svg.utf8)) else { fatalError("Couldn't parse the SVG") }
    // AppKit only draws into bitmaps with alpha, so render RGBA first...
    var rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    rep.size = NSSize(width: size, height: size)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
    NSGraphicsContext.restoreGraphicsState()

    // ...then, for the icon, flatten onto an opaque context (no alpha channel at all).
    if opaque {
        let context = CGContext(
            data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        )!
        context.draw(rep.cgImage!, in: CGRect(x: 0, y: 0, width: size, height: size))
        rep = NSBitmapImageRep(cgImage: context.makeImage()!)
    }
    try! rep.representation(using: .png, properties: [:])!.write(to: url)
    print("wrote \(url.path.replacingOccurrences(of: root.path + "/", with: ""))")
}

// Launch screen: the rounded tile as the web shows it, 120pt at 1x/2x/3x.
let logo = assets.appendingPathComponent("LaunchLogo.imageset")
try FileManager.default.createDirectory(at: logo, withIntermediateDirectories: true)
for scale in 1...3 {
    render(svg, size: 120 * scale, opaque: false,
           to: logo.appendingPathComponent("launch-logo@\(scale)x.png"))
}

// App icon: full-bleed square. iOS applies its own rounded mask, so the
// SVG's corner radius comes off (otherwise the corners would show white).
svg = svg.replacingOccurrences(of: #" rx="104""#, with: "")
render(svg, size: 1024, opaque: true,
       to: assets.appendingPathComponent("AppIcon.appiconset/AppIcon-1024.png"))
