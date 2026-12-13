import AppKit
let S: CGFloat = 1024
let img = NSImage(size: NSSize(width: S, height: S))
img.lockFocus()
let ctx = NSGraphicsContext.current!.cgContext
let tile = NSBezierPath(roundedRect: NSRect(x: 52, y: 52, width: 920, height: 920), xRadius: 205, yRadius: 205)
tile.addClip()
NSGradient(colors: [NSColor(srgbRed: 0.13, green: 0.14, blue: 0.17, alpha: 1), NSColor(srgbRed: 0.05, green: 0.06, blue: 0.07, alpha: 1)])!.draw(in: tile.bounds, angle: -90)
// grid
ctx.setStrokeColor(NSColor(white: 1, alpha: 0.05).cgColor); ctx.setLineWidth(2)
for i in stride(from: 52, through: 972, by: 46) {
  ctx.move(to: CGPoint(x: i, y: 52)); ctx.addLine(to: CGPoint(x: i, y: 972))
  ctx.move(to: CGPoint(x: 52, y: i)); ctx.addLine(to: CGPoint(x: 972, y: i))
}
ctx.strokePath()
// gear
let c = CGPoint(x: 512, y: 512)
let gear = NSBezierPath()
let teeth = 12
for i in 0..<teeth {
  let a0 = CGFloat(i) / CGFloat(teeth) * 2 * .pi
  let w = 2 * CGFloat.pi / CGFloat(teeth)
  let pts: [(CGFloat, CGFloat)] = [(0.0, 280), (0.18, 280), (0.28, 355), (0.58, 355), (0.68, 280)]
  for (k, p) in pts.enumerated() {
    let a = a0 + p.0 * w * 1.5 - 0.0
    let pt = CGPoint(x: c.x + cos(a) * p.1, y: c.y + sin(a) * p.1)
    if i == 0 && k == 0 { gear.move(to: pt) } else { gear.line(to: pt) }
  }
}
gear.close()
gear.append(NSBezierPath(ovalIn: NSRect(x: c.x - 120, y: c.y - 120, width: 240, height: 240)).reversed)
NSColor(srgbRed: 1.0, green: 0.8, blue: 0.1, alpha: 1).setFill()
gear.windingRule = .evenOdd
gear.fill()
// green beam
ctx.saveGState()
ctx.translateBy(x: c.x, y: c.y); ctx.rotate(by: -.pi / 4)
let beam = NSBezierPath(roundedRect: NSRect(x: -400, y: -48, width: 800, height: 96), xRadius: 48, yRadius: 48)
for i in 0..<7 { beam.append(NSBezierPath(ovalIn: NSRect(x: -330 + CGFloat(i) * 110 - 20, y: -20, width: 40, height: 40)).reversed) }
beam.windingRule = .evenOdd
NSColor(srgbRed: 0.18, green: 0.8, blue: 0.4, alpha: 1).setFill()
beam.fill()
ctx.restoreGState()
img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
