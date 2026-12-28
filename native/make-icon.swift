// The app icon: the wheel from the homepage (site/home.html), in gold on a dark tile. Writes native/AppIcon.icns.
//   swift native/make-icon.swift
// The website's icon.png is made from the .icns (tools/build-site.mjs).
import AppKit

/// The wheel on a tile, drawn for one size. Small icons get thicker lines, or the spokes would fade away.
func icon(_ px: Int) -> NSBitmapImageRep {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  NSGraphicsContext.saveGraphicsState(); defer { NSGraphicsContext.restoreGraphicsState() }
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep); let c = NSGraphicsContext.current!.cgContext
  c.scaleBy(x: CGFloat(px) / 1024, y: CGFloat(px) / 1024)
  let tile = NSBezierPath(roundedRect: NSRect(x: 52, y: 52, width: 920, height: 920), xRadius: 205, yRadius: 205)
  NSGradient(colors: [NSColor(srgbRed: 0.15, green: 0.16, blue: 0.19, alpha: 1), NSColor(srgbRed: 0.05, green: 0.06, blue: 0.07, alpha: 1)])!.draw(in: tile, angle: -90)
  // the wheel, in the homepage's units: a rim of 42, a hub of 9 and six spokes between them
  c.translateBy(x: 512, y: 512); c.scaleBy(x: 6.9, y: 6.9); c.setLineCap(.round); c.setLineWidth(px <= 16 ? 12 : px <= 32 ? 10 : px <= 64 ? 9 : 8)
  c.setStrokeColor(NSColor(srgbRed: 1, green: 0.76, blue: 0.1, alpha: 1).cgColor)
  for r in [42.0, 9.0] { c.strokeEllipse(in: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r)) }
  for i in 0..<6 { let a = (Double(i) * 60 + 30) * .pi / 180; c.move(to: CGPoint(x: 9 * cos(a), y: 9 * sin(a))); c.addLine(to: CGPoint(x: 42 * cos(a), y: 42 * sin(a))) }
  c.strokePath(); return rep
}
let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent(), set = FileManager.default.temporaryDirectory.appendingPathComponent("viqcad-\(ProcessInfo.processInfo.processIdentifier).iconset")
try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true); defer { try? FileManager.default.removeItem(at: set) }
for s in [16, 32, 128, 256, 512] { for k in [1, 2] { try icon(s * k).representation(using: .png, properties: [:])!.write(to: set.appendingPathComponent("icon_\(s)x\(s)\(k == 2 ? "@2x" : "").png")) } }
let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil"); p.arguments = ["-c", "icns", set.path, "-o", here.appendingPathComponent("AppIcon.icns").path]; try p.run(); p.waitUntilExit()
guard p.terminationStatus == 0 else { fatalError("iconutil could not write the icon") }
print("wrote native/AppIcon.icns")
