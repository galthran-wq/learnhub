// PDFKit side of spike S2 (macOS; PDFKit on macOS shares its engine with
// iPadOS PDFKit -- see README for this assumption).
//
// swift run -c release S2Parity --samples ../samples.json --books <dir> --out <dir>
//
// Per sample page: boxes, rotation, display size, page.string, and for each
// quote the line rects in the canonical DISPLAY space (CropBox-relative,
// /Rotate applied, top-left origin, points). Two resolvers:
//   rects       - our normalizer on page.string -> page.selection(for: NSRange)
//                 -> selectionsByLine() -> bounds(for:)
//   find_string - PDFDocument.findString on a one-page copy (PDFKit's own search)
// Renders the page (PDFPage.draw) at SCALE and writes an overlay PNG with
// rects + grid, and an "ink" PNG drawn by PencilKit (PKDrawing.image) in
// display space: underline strokes under each quote + an orientation marker.
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import PencilKit
import UniformTypeIdentifiers

let SCALE: CGFloat = 2

// MARK: - input / output models
struct SampleQuote: Codable { let id: String; let cat: String; let exact: String }
struct SamplePage: Codable { let book: String; let page: Int; let quotes: [SampleQuote] }
struct SampleBook: Codable { let url: String?; let pages: Int; let path: String? }
struct Samples: Codable { let books: [String: SampleBook]; let pages: [SamplePage] }

struct FindOut: Codable { var found: Bool; var count: Int; var rects: [[Double]] }
struct QuoteOut: Codable {
    var id: String
    var found: Bool
    var level: String?
    var matched: String?
    var rects: [[Double]]?
    var rects_charbounds: [[Double]]?
    var find_string: FindOut?
}
struct InkStroke: Codable { var kind: String; var points: [[Double]]; var width: Double }
struct PageOut: Codable {
    var book: String
    var page: Int
    var rotation: Int
    var boxes: [String: [Double]]
    var display_size: [Double]
    var transform_for_crop: [Double]
    var transform_vs_manual_max_diff: Double
    var render: [String: String]
    var ink: [InkStroke]
    var text: String
    var quotes: [QuoteOut]
}
struct ResultsOut: Codable {
    var engine = "pdfkit"
    var os: String
    var scale: Double
    var pages: [PageOut]
}

// MARK: - args
var argMap: [String: String] = [:]
do {
    let a = CommandLine.arguments
    var i = 1
    while i < a.count {
        if a[i].hasPrefix("--"), i + 1 < a.count { argMap[String(a[i].dropFirst(2))] = a[i + 1]; i += 2 } else { i += 1 }
    }
}
guard let samplesPath = argMap["samples"], let booksDir = argMap["books"], let outDir = argMap["out"] else {
    FileHandle.standardError.write("usage: S2Parity --samples s.json --books dir --out dir [--only book,book]\n".data(using: .utf8)!)
    exit(2)
}
let only: Set<String>? = argMap["only"].map { Set($0.split(separator: ",").map(String.init)) }
let samplesURL = URL(fileURLWithPath: samplesPath)
let samples = try JSONDecoder().decode(Samples.self, from: Data(contentsOf: samplesURL))
let outURL = URL(fileURLWithPath: outDir)
try FileManager.default.createDirectory(at: outURL.appendingPathComponent("png"), withIntermediateDirectories: true)

// MARK: - geometry
func r6(_ v: CGFloat) -> Double { (Double(v) * 1000).rounded() / 1000 }
func arr(_ r: CGRect) -> [Double] { [r6(r.minX), r6(r.minY), r6(r.maxX), r6(r.maxY)] }

/// Canonical display space: point in PDF user space -> (CropBox-relative,
/// rotated by /Rotate clockwise, top-left origin). `crop` is the effective
/// CropBox (PDFKit's bounds(for: .cropBox), already clipped to the MediaBox).
func toDisplay(_ p: CGPoint, crop: CGRect, rotation: Int) -> CGPoint {
    let ux = p.x - crop.minX, uy = crop.maxY - p.y   // unrotated, top-left
    let cw = crop.width, ch = crop.height
    switch (rotation % 360 + 360) % 360 {
    case 90: return CGPoint(x: ch - uy, y: ux)
    case 180: return CGPoint(x: cw - ux, y: ch - uy)
    case 270: return CGPoint(x: uy, y: cw - ux)
    default: return CGPoint(x: ux, y: uy)
    }
}

func rectToDisplay(_ r: CGRect, crop: CGRect, rotation: Int) -> CGRect {
    let pts = [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY),
               CGPoint(x: r.maxX, y: r.maxY), CGPoint(x: r.minX, y: r.maxY)]
        .map { toDisplay($0, crop: crop, rotation: rotation) }
    let xs = pts.map(\.x), ys = pts.map(\.y)
    return CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
}

/// Same mapping via PDFKit's own transform(for:) (bottom-left origin) + flip.
func toDisplayViaPDFKit(_ p: CGPoint, page: PDFPage, displayHeight: CGFloat) -> CGPoint {
    let q = p.applying(page.transform(for: .cropBox))
    return CGPoint(x: q.x, y: displayHeight - q.y)
}

func lineRects(_ sel: PDFSelection, page: PDFPage, crop: CGRect, rotation: Int) -> [[Double]] {
    sel.selectionsByLine().compactMap { line -> [Double]? in
        let b = line.bounds(for: page)
        if b.isEmpty || b.isNull { return nil }
        return arr(rectToDisplay(b, crop: crop, rotation: rotation))
    }
}

/// Per-character bounds (PDFPage.characterBounds(at:)) grouped into lines,
/// independent of PDFSelection's own line building.
func charBoundRects(_ range: NSRange, text: NSString, page: PDFPage, crop: CGRect, rotation: Int) -> [[Double]] {
    var rects: [CGRect] = []
    for i in range.location..<(range.location + range.length) {
        if let u = UnicodeScalar(text.character(at: i)), u.properties.isWhitespace { continue }
        let b = page.characterBounds(at: i)
        if b.isEmpty || b.isNull || b.width <= 0 { continue }
        rects.append(rectToDisplay(b, crop: crop, rotation: rotation))
    }
    var lines: [CGRect] = []
    var cur: CGRect?
    for r in rects {
        if let c = cur {
            let sameLine = abs(c.midY - r.midY) < 0.5 * max(c.height, r.height) && r.minX > c.minX - 2
            if sameLine { cur = c.union(r); continue }
            lines.append(c)
        }
        cur = r
    }
    if let c = cur { lines.append(c) }
    return lines.map(arr)
}

// MARK: - rendering
func makeContext(_ w: Int, _ h: Int) -> CGContext {
    let cs = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    return ctx
}

func writePNG(_ img: CGImage, _ url: URL) {
    let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, img, nil)
    CGImageDestinationFinalize(dest)
}

/// Switches the context to display space (top-left origin, points).
func enterDisplaySpace(_ ctx: CGContext, heightPx: Int) {
    ctx.translateBy(x: 0, y: CGFloat(heightPx))
    ctx.scaleBy(x: SCALE, y: -SCALE)
}

func drawGrid(_ ctx: CGContext, w: CGFloat, h: CGFloat, color: CGColor) {
    ctx.setStrokeColor(color)
    ctx.setLineWidth(0.5)
    var x: CGFloat = 36
    while x < w {
        var y: CGFloat = 36
        while y < h {
            ctx.move(to: CGPoint(x: x - 6, y: y)); ctx.addLine(to: CGPoint(x: x + 6, y: y))
            ctx.move(to: CGPoint(x: x, y: y - 6)); ctx.addLine(to: CGPoint(x: x, y: y + 6))
            y += 72
        }
        x += 72
    }
    ctx.strokePath()
}

// MARK: - PencilKit "ink"
let inkColor = NSColor(srgbRed: 1, green: 0, blue: 0, alpha: 1)

func stroke(_ pts: [CGPoint], width: CGFloat) -> PKStroke {
    // densify so the B-spline follows the polyline
    var dense: [CGPoint] = []
    for (a, b) in zip(pts, pts.dropFirst()) {
        let n = max(2, Int(hypot(b.x - a.x, b.y - a.y) / 2))
        for k in 0..<n { let t = CGFloat(k) / CGFloat(n); dense.append(CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)) }
    }
    dense.append(pts.last!)
    let points = dense.enumerated().map { i, p in
        PKStrokePoint(location: p, timeOffset: Double(i) * 0.01, size: CGSize(width: width, height: width),
                      opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
    }
    let path = PKStrokePath(controlPoints: points, creationDate: Date())
    return PKStroke(ink: PKInk(.pen, color: inkColor), path: path, transform: .identity, mask: nil)
}

func renderInk(_ strokes: [InkStroke], size: CGSize) -> CGImage? {
    let drawing = PKDrawing(strokes: strokes.map { s in
        stroke(s.points.map { CGPoint(x: $0[0], y: $0[1]) }, width: CGFloat(s.width))
    })
    var img: NSImage?
    NSAppearance(named: .aqua)!.performAsCurrentDrawingAppearance {
        img = drawing.image(from: CGRect(origin: .zero, size: size), scale: SCALE)
    }
    guard let img else { return nil }
    // draw into a bitmap of exactly size*SCALE pixels (transparent background)
    let w = Int((size.width * SCALE).rounded()), h = Int((size.height * SCALE).rounded())
    let ctx = makeContext(w, h)
    ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
    let ns = NSGraphicsContext(cgContext: ctx, flipped: false)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = ns
    img.draw(in: NSRect(x: 0, y: 0, width: w, height: h), from: .zero, operation: .copy, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()
    return ctx.makeImage()
}

// MARK: - ink debug mode: --ink-debug <dir> renders stroke variants and exits
func countInk(_ img: CGImage) -> Int {
    let w = img.width, h = img.height
    let ctx = makeContext(w, h)
    ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    guard let data = ctx.data else { return -1 }
    let p = data.bindMemory(to: UInt8.self, capacity: ctx.bytesPerRow * h)
    var n = 0
    for y in 0..<h { for x in 0..<w where p[y * ctx.bytesPerRow + x * 4 + 3] > 60 { n += 1 } }
    return n
}

if let dbg = argMap["ink-debug"] {
    let dir = URL(fileURLWithPath: dbg)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let line = [CGPoint(x: 20, y: 50), CGPoint(x: 180, y: 50)]
    func pts(_ size: CGFloat, dt: Double, n: Int = 40) -> [PKStrokePoint] {
        (0..<n).map { i in
            let t = CGFloat(i) / CGFloat(n - 1)
            return PKStrokePoint(location: CGPoint(x: line[0].x + (line[1].x - line[0].x) * t, y: 50 + 30 * t),
                                 timeOffset: Double(i) * dt, size: CGSize(width: size, height: size),
                                 opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
    }
    var variants: [(String, PKInk, [PKStrokePoint])] = [
        ("pen-1.5-dt0.01", PKInk(.pen, color: inkColor), pts(1.5, dt: 0.01)),
        ("pen-6-dt0.01", PKInk(.pen, color: inkColor), pts(6, dt: 0.01)),
        ("pen-6-dt0", PKInk(.pen, color: inkColor), pts(6, dt: 0)),
        ("marker-10", PKInk(.marker, color: inkColor), pts(10, dt: 0.01)),
        ("pencil-6", PKInk(.pencil, color: inkColor), pts(6, dt: 0.01)),
        ("pen-black-6", PKInk(.pen, color: .black), pts(6, dt: 0.01)),
    ]
    if #available(macOS 14.0, *) {
        variants.append(("monoline-4", PKInk(.monoline, color: inkColor), pts(4, dt: 0.01)))
    }
    for (name, ink, p) in variants {
        let stroke = PKStroke(ink: ink, path: PKStrokePath(controlPoints: p, creationDate: Date()), transform: .identity, mask: nil)
        let d = PKDrawing(strokes: [stroke])
        let rect = CGRect(x: 0, y: 0, width: 200, height: 100)
        var msg = "\(name): bounds=\(d.bounds) renderBounds=\(stroke.renderBounds) pathCount=\(stroke.path.count)"
        for (mode, scale) in [("s1", CGFloat(1)), ("s2", CGFloat(2))] {
            let img = d.image(from: rect, scale: scale)
            var r = CGRect(origin: .zero, size: img.size)
            if let cg = img.cgImage(forProposedRect: &r, context: nil, hints: nil) {
                msg += " \(mode):\(cg.width)x\(cg.height) ink=\(countInk(cg))"
                writePNG(cg, dir.appendingPathComponent("\(name)-\(mode).png"))
            }
            if let tiff = img.tiffRepresentation { try? tiff.write(to: dir.appendingPathComponent("\(name)-\(mode).tiff")) }
        }
        // interpolated points sanity
        let ip = Array(stroke.path.interpolatedPoints(by: .distance(5)))
        msg += " interp=\(ip.count) first=\(ip.first.map { "\($0.location) size \($0.size)" } ?? "-")"
        print(msg)
    }
    exit(0)
}

// MARK: - main loop
var docs: [String: PDFDocument] = [:]
var pagesOut: [PageOut] = []
let samplesDir = samplesURL.deletingLastPathComponent()

for sp in samples.pages {
    if let only, !only.contains(sp.book) { continue }
    if docs[sp.book] == nil {
        let b = samples.books[sp.book]!
        let url = b.path.map { samplesDir.appendingPathComponent($0) }
            ?? URL(fileURLWithPath: booksDir).appendingPathComponent(sp.book).appendingPathComponent("book.pdf")
        guard let d = PDFDocument(url: url) else { fatalError("cannot open \(url.path)") }
        docs[sp.book] = d
    }
    let doc = docs[sp.book]!
    guard let page = doc.page(at: sp.page) else { fatalError("no page \(sp.page) in \(sp.book)") }
    let rotation = page.rotation
    let crop = page.bounds(for: .cropBox)
    var boxes: [String: [Double]] = [:]
    for (name, box) in [("media", PDFDisplayBox.mediaBox), ("crop", .cropBox), ("bleed", .bleedBox),
                        ("trim", .trimBox), ("art", .artBox)] {
        boxes[name] = arr(page.bounds(for: box))
    }
    let rotated = rotation % 180 != 0
    let dw = rotated ? crop.height : crop.width
    let dh = rotated ? crop.width : crop.height

    // cross-check manual mapping against PDFKit's transform(for:)
    var maxDiff: CGFloat = 0
    for p in [CGPoint(x: crop.minX, y: crop.minY), CGPoint(x: crop.maxX, y: crop.minY),
              CGPoint(x: crop.minX + 17, y: crop.maxY - 5), CGPoint(x: crop.midX, y: crop.midY)] {
        let a = toDisplay(p, crop: crop, rotation: rotation)
        let b = toDisplayViaPDFKit(p, page: page, displayHeight: dh)
        maxDiff = max(maxDiff, abs(a.x - b.x), abs(a.y - b.y))
    }
    let t = page.transform(for: .cropBox)

    let text = page.string ?? ""
    let oneDoc = PDFDocument()
    if let copy = page.copy() as? PDFPage { oneDoc.insert(copy, at: 0) }

    var quotes: [QuoteOut] = []
    var ink: [InkStroke] = []
    for q in sp.quotes {
        var out = QuoteOut(id: q.id, found: false)
        if let hit = findQuote(text, q.exact), let sel = page.selection(for: hit.1) {
            let range = hit.1
            out.found = true
            out.level = hit.0
            out.matched = (text as NSString).substring(with: range)
            out.rects = lineRects(sel, page: page, crop: crop, rotation: rotation)
            out.rects_charbounds = charBoundRects(range, text: text as NSString, page: page, crop: crop, rotation: rotation)
            // NB: PencilKit pen strokes thinner than ~2 pt rendered empty in PKDrawing.image (see README)
            for r in out.rects ?? [] {
                ink.append(InkStroke(kind: "underline", points: [[r[0], r[3] + 3], [r[2], r[3] + 3]], width: 4))
            }
        }
        // PDFKit's own search on the normalized quote
        let hits = oneDoc.findString(q.exact, withOptions: [])
        if let cp = oneDoc.page(at: 0) {
            out.find_string = FindOut(found: !hits.isEmpty, count: hits.count,
                                      rects: hits.first.map { lineRects($0, page: cp, crop: crop, rotation: rotation) } ?? [])
        }
        quotes.append(out)
    }
    // orientation marker "F" near the top-left, plus crosses on the grid
    ink.append(InkStroke(kind: "marker", points: [[20, 60], [20, 20], [44, 20]], width: 4))
    ink.append(InkStroke(kind: "marker", points: [[20, 38], [36, 38]], width: 4))
    var gx: CGFloat = 36
    while gx < dw {
        var gy: CGFloat = 36
        while gy < dh {
            ink.append(InkStroke(kind: "cross", points: [[Double(gx - 4), Double(gy)], [Double(gx + 4), Double(gy)]], width: 3))
            ink.append(InkStroke(kind: "cross", points: [[Double(gx), Double(gy - 4)], [Double(gx), Double(gy + 4)]], width: 3))
            gy += 72
        }
        gx += 72
    }

    // render page
    let W = Int((dw * SCALE).rounded()), H = Int((dh * SCALE).rounded())
    let ctx = makeContext(W, H)
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
    ctx.saveGState()
    ctx.scaleBy(x: SCALE, y: SCALE)
    page.draw(with: .cropBox, to: ctx)
    ctx.restoreGState()
    let base = String(format: "%@-p%04d", sp.book, sp.page)
    writePNG(ctx.makeImage()!, outURL.appendingPathComponent("png/\(base).png"))
    ctx.saveGState()
    enterDisplaySpace(ctx, heightPx: H)
    ctx.setFillColor(CGColor(red: 0, green: 0.4, blue: 1, alpha: 0.3))
    for q in quotes { for r in q.rects ?? [] { ctx.fill(CGRect(x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1])) } }
    drawGrid(ctx, w: dw, h: dh, color: CGColor(red: 0, green: 0, blue: 1, alpha: 1))
    ctx.restoreGState()
    writePNG(ctx.makeImage()!, outURL.appendingPathComponent("png/\(base)-overlay.png"))
    if let inkImg = renderInk(ink, size: CGSize(width: dw, height: dh)) {
        writePNG(inkImg, outURL.appendingPathComponent("png/\(base)-ink.png"))
    }

    pagesOut.append(PageOut(
        book: sp.book, page: sp.page, rotation: rotation, boxes: boxes,
        display_size: [r6(dw), r6(dh)],
        transform_for_crop: [t.a, t.b, t.c, t.d, t.tx, t.ty].map { r6($0) },
        transform_vs_manual_max_diff: r6(maxDiff),
        render: ["file": "png/\(base).png", "overlay": "png/\(base)-overlay.png", "ink": "png/\(base)-ink.png"],
        ink: ink, text: text, quotes: quotes))
    print("\(base) rot=\(rotation) crop=\(arr(crop)) media=\(boxes["media"]!) found=\(quotes.filter(\.found).count)/\(quotes.count) findString=\(quotes.filter { $0.find_string?.found == true }.count) tdiff=\(r6(maxDiff))")
}

let os = ProcessInfo.processInfo.operatingSystemVersionString
let enc = JSONEncoder()
enc.outputFormatting = [.prettyPrinted, .sortedKeys]
try enc.encode(ResultsOut(os: os, scale: Double(SCALE), pages: pagesOut))
    .write(to: outURL.appendingPathComponent("results.json"))
print("done: \(pagesOut.count) pages")
