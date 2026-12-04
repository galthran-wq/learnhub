import XCTest
import UIKit

/// Shared helpers for the S1 ink tests: debug command channel, page<->screen mapping, pixel analysis.
class InkTestCase: XCTestCase {
    var app: XCUIApplication!
    private var seq = 0
    /// Everything measured, attached as JSON at the end of each test (for S1-RESULTS.md).
    var measurements: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = true
    }

    override func tearDownWithError() throws {
        if !measurements.isEmpty, let data = try? JSONSerialization.data(withJSONObject: measurements, options: [.prettyPrinted, .sortedKeys]) {
            let a = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
            a.name = "\(name.replacingOccurrences(of: "-[", with: "").split(separator: " ").last?.dropLast() ?? "test")-measurements.json"
            a.lifetime = .keepAlways
            add(a)
        }
    }

    func launch(reset: Bool, doc: String = "longbook", extra: [String] = []) {
        app = XCUIApplication()
        app.launchArguments = ["-uiTestDebug", "-uiTestAnyInput", "-doc", doc] + (reset ? ["-uiTestResetInk"] : []) + extra
        app.launch()
        // The PDFView's accessibility subtree is hidden in debug mode (see InkReaderViewController).
        XCTAssertTrue(app.textFields["dbgCmd"].waitForExistence(timeout: 40), "debug field not found")
        sleep(2)
    }

    /// Sends a debug command and returns the parsed JSON result.
    @discardableResult
    func cmd(_ command: String, timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        seq += 1
        let field = app.textFields["dbgCmd"]
        // The tap occasionally doesn't give the field keyboard focus (typeText then fails): retry.
        for _ in 0..<4 {
            field.tap()
            if (field.value(forKey: "hasKeyboardFocus") as? Bool) == true { break }
            usleep(500_000)
        }
        field.typeText("\(seq) \(command)\n")
        let out = app.staticTexts["dbgOut"]
        let prefix = "\(seq)|"
        let deadline = Date().addingTimeInterval(timeout)
        var label = out.label
        while !label.hasPrefix(prefix) && Date() < deadline {
            usleep(200_000)
            label = out.label
        }
        guard label.hasPrefix(prefix),
              let obj = try? JSONSerialization.jsonObject(with: Data(label.dropFirst(prefix.count).utf8)) as? [String: Any] else {
            XCTFail("no result for '\(command)': \(label.prefix(200))", file: file, line: line)
            return [:]
        }
        if let err = obj["error"] { XCTFail("command '\(command)' failed: \(err)", file: file, line: line) }
        return obj
    }

    func pageInfo(_ page: Int) -> [String: Any] {
        let d = cmd("dump \(page)")
        return ((d["pages"] as? [[String: Any]]) ?? []).first ?? [:]
    }

    func strokes(_ info: [String: Any]) -> [[String: Any]] { info["strokes"] as? [[String: Any]] ?? [] }

    func rect(_ v: Any?) -> CGRect {
        guard let a = v as? [Double], a.count == 4 else { return .null }
        return CGRect(x: a[0], y: a[1], width: a[2], height: a[3])
    }

    func arr(_ r: CGRect) -> [Double] {
        r.isNull ? [] : [r.minX, r.minY, r.width, r.height].map { $0.isFinite ? (Double($0) * 100).rounded() / 100 : -1 }
    }

    // MARK: Page <-> screen

    struct PageMap {
        let frame: CGRect   // page in window points
        let W: CGFloat, H: CGFloat
        var s: CGFloat { frame.width / W }
        func screen(_ p: CGPoint) -> CGPoint { CGPoint(x: frame.minX + p.x * s, y: frame.minY + p.y * s) }
        func screen(_ r: CGRect) -> CGRect {
            let a = screen(r.origin)
            return CGRect(x: a.x, y: a.y, width: r.width * s, height: r.height * s)
        }
        func page(_ r: CGRect) -> CGRect {
            CGRect(x: (r.minX - frame.minX) / s, y: (r.minY - frame.minY) / s, width: r.width / s, height: r.height / s)
        }
    }

    func map(_ info: [String: Any]) -> PageMap {
        PageMap(frame: rect(info["pageFrameWin"]), W: CGFloat(info["W"] as? Double ?? 612), H: CGFloat(info["H"] as? Double ?? 792))
    }

    /// Finger drag in window points (with -uiTestAnyInput this draws a stroke).
    func drag(_ a: CGPoint, _ b: CGPoint) {
        let o = app.coordinate(withNormalizedOffset: .zero)
        let s = o.withOffset(CGVector(dx: a.x, dy: a.y))
        let e = o.withOffset(CGVector(dx: b.x, dy: b.y))
        s.press(forDuration: 0.05, thenDragTo: e, withVelocity: XCUIGestureVelocity(rawValue: 300), thenHoldForDuration: 0.05)
    }

    func drawPolyline(_ pts: [CGPoint], on m: PageMap) {
        for i in 0..<(pts.count - 1) { drag(m.screen(pts[i]), m.screen(pts[i + 1])) }
    }

    // MARK: Screenshots

    @discardableResult
    func shot(_ name: String) -> XCUIScreenshot {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        return s
    }

    func attach(data: Data, name: String, type: String) {
        let a = XCTAttachment(data: data, uniformTypeIdentifier: type)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func attachJSON(_ obj: Any, name: String) {
        if let d = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]) {
            attach(data: d, name: name, type: "public.json")
        }
    }
}

/// RGBA8 pixel buffer with a point->pixel scale.
struct Pixels {
    let w: Int, h: Int
    let data: [UInt8]
    let scale: CGFloat   // pixels per point

    init?(cgImage cg: CGImage, scale: CGFloat) {
        w = cg.width; h = cg.height
        var buf = [UInt8](repeating: 0, count: w * h * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { p in
            guard let ctx = CGContext(data: p.baseAddress, width: cg.width, height: cg.height, bitsPerComponent: 8,
                                      bytesPerRow: cg.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            return true
        }
        guard ok else { return nil }
        data = buf
        self.scale = scale
    }

    init?(screenshot: XCUIScreenshot, windowWidth: CGFloat) {
        guard let cg = screenshot.image.cgImage else { return nil }
        self.init(cgImage: cg, scale: CGFloat(cg.width) / windowWidth)
    }

    struct Stats { var bbox: CGRect; var count: Int; var meanAlpha: Double; var stdAlpha: Double }

    /// Pixels matching `pred(r,g,b,a)` inside `region` (points). Returns bbox in points.
    func stats(in region: CGRect, _ pred: (Int, Int, Int, Int) -> Bool) -> Stats {
        let x0 = max(0, Int((region.minX * scale).rounded(.down))), x1 = min(w, Int((region.maxX * scale).rounded(.up)))
        let y0 = max(0, Int((region.minY * scale).rounded(.down))), y1 = min(h, Int((region.maxY * scale).rounded(.up)))
        var minX = Int.max, minY = Int.max, maxX = -1, maxY = -1, n = 0
        var sa = 0.0, sa2 = 0.0
        if x0 < x1 && y0 < y1 {
            for y in y0..<y1 {
                for x in x0..<x1 {
                    let i = (y * w + x) * 4
                    let r = Int(data[i]), g = Int(data[i + 1]), b = Int(data[i + 2]), a = Int(data[i + 3])
                    if pred(r, g, b, a) {
                        n += 1
                        minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
                        let af = Double(a) / 255; sa += af; sa2 += af * af
                    }
                }
            }
        }
        guard n > 0 else { return Stats(bbox: .null, count: 0, meanAlpha: 0, stdAlpha: 0) }
        let mean = sa / Double(n)
        let bbox = CGRect(x: CGFloat(minX) / scale, y: CGFloat(minY) / scale,
                          width: CGFloat(maxX - minX + 1) / scale, height: CGFloat(maxY - minY + 1) / scale)
        return Stats(bbox: bbox, count: n, meanAlpha: mean, stdAlpha: sqrt(max(0, sa2 / Double(n) - mean * mean)))
    }
}

enum Ink {
    static func magenta(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r > 170 && g < 120 && b > 170 }
    static func cyan(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r < 100 && g > 110 && b > 200 }
    /// Any clearly coloured (non-grey) pixel.
    static func saturated(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { max(r, g, b) - min(r, g, b) > 60 }
    static func orange(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r > 200 && g > 90 && g < 180 && b < 90 }
    /// Any trace of magenta ink (grey text has r = g = b), for faint thin strokes.
    static func pinkish(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r - g > 12 && b - g > 12 }
    static func alpha(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { a > 8 }
}
