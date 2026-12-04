import XCTest
import UIKit

/// Spike S8: PencilKit ink over a WKWebView-hosted TipTap note (decision 0017). Note coordinates are CSS px
/// of the 720 pt column, origin at the column's top-left.
///
/// The note has 12 teal marker boxes (DOM rects reported over the bridge). `seed` puts a magenta stroke under
/// each one. In any screenshot, even mid-scroll, the ink-to-marker offset must equal the model's: that is the
/// drift measurement, independent of when the app reports its scroll position. At rest, ink and markers are
/// also compared with the model mapped to the screen (absolute placement).
///
/// Shared steps live here; S8OverlayTests and S8ContentTests run them for the two ink-layer architectures.
class S8NoteInkBase: InkTestCase {
    var mode: String { "overlay" }
    static let absTol: CGFloat = 1.0     // at rest: ink/markers vs model on screen (note pt), as S6
    static let driftTol: CGFloat = 0.5   // ink-to-marker offset vs the model, any frame (note pt)

    func launchNote(reset: Bool, extra: [String] = []) {
        app = XCUIApplication()
        app.launchArguments = ["-uiTestDebug", "-note", "-noteMode", mode] + (reset ? ["-uiTestResetNote"] : []) + extra
        app.launch()
        XCTAssertTrue(app.textFields["dbgCmd"].waitForExistence(timeout: 40), "debug field not found")
        let deadline = Date().addingTimeInterval(40)
        while Date() < deadline {
            if (cmd("dump")["ready"] as? Bool) == true { break }
            sleep(1)
        }
        sleep(1)
    }

    // MARK: Model helpers

    func markers(_ d: [String: Any]) -> [(id: String, rect: CGRect)] {
        ((d["measure"] as? [String: Any])?["markers"] as? [[String: Any]] ?? []).map { ($0["id"] as? String ?? "", rect($0["rect"])) }
    }

    func strokeRects(_ d: [String: Any], _ key: String = "model") -> [CGRect] {
        (d["strokes"] as? [[String: Any]] ?? []).map { rect($0[key]) }
    }

    func num(_ v: Any?) -> CGFloat { CGFloat((v as? NSNumber)?.doubleValue ?? .nan) }

    func edgeDelta(_ a: CGRect, _ b: CGRect) -> CGFloat {
        guard !a.isNull, !b.isNull else { return 999 }
        return [abs(a.minX - b.minX), abs(a.minY - b.minY), abs(a.maxX - b.maxX), abs(a.maxY - b.maxY)].max()!
    }

    /// Note <-> window through the text layer (WebKit's content view), from a dump.
    struct NoteMap {
        let frame: CGRect      // note (0, 0, 720, h) in window pt
        let z: CGFloat
        func win(_ p: CGPoint) -> CGPoint { CGPoint(x: frame.minX + p.x * z, y: frame.minY + p.y * z) }
        func win(_ r: CGRect) -> CGRect { CGRect(origin: win(r.origin), size: CGSize(width: r.width * z, height: r.height * z)) }
        func note(_ r: CGRect) -> CGRect {
            CGRect(x: (r.minX - frame.minX) / z, y: (r.minY - frame.minY) / z, width: r.width / z, height: r.height / z)
        }
    }

    func nmap(_ d: [String: Any]) -> NoteMap {
        let f = rect(d["noteFrameWin"])
        return NoteMap(frame: f, z: f.width / 720)
    }

    /// Visible part of the note (note pt).
    func visibleNote(_ d: [String: Any]) -> CGRect {
        nmap(d).note(rect(d["webFrameWin"]))
    }

    /// Model offset (note pt) from a marker's centre to the centre of the seeded stroke under it.
    func expectedOffset(_ d: [String: Any]) -> CGPoint? {
        let ms = markers(d), paths = strokeRects(d, "path")
        for m in ms {
            if let p = paths.first(where: { abs($0.minX - m.rect.minX) < 1 && abs($0.midY - (m.rect.maxY + 5)) < 1 }) {
                return CGPoint(x: p.midX - m.rect.midX, y: p.midY - m.rect.midY)
            }
        }
        return nil
    }

    // MARK: Pixels

    /// Screenshot pixels in window points. If the screenshot comes back in the other orientation than the
    /// window (landscape), it is rotated; the rotation that shows the note's markers is kept.
    func pixels(_ shot: XCUIScreenshot, _ d: [String: Any]? = nil) -> Pixels? {
        let img = shot.image
        func render(_ size: CGSize, _ draw: (CGContext) -> Void) -> Pixels? {
            let fmt = UIGraphicsImageRendererFormat()
            fmt.scale = img.scale
            fmt.opaque = true
            let out = UIGraphicsImageRenderer(size: size, format: fmt).image { ctx in draw(ctx.cgContext) }
            guard let cg = out.cgImage else { return nil }
            return Pixels(cgImage: cg, scale: CGFloat(cg.width) / size.width)
        }
        let win = (d?["windowSize"] as? [Double]).map { CGSize(width: $0[0], height: $0[1]) }
        let upright = render(img.size) { _ in img.draw(at: .zero) }
        guard let win, let d, (win.width > win.height) != (img.size.width > img.size.height) else { return upright }
        let size = CGSize(width: img.size.height, height: img.size.width)
        let cands: [Pixels?] = [CGFloat.pi / 2, -CGFloat.pi / 2].map { a in
            render(size) { c in
                c.translateBy(x: size.width / 2, y: size.height / 2)
                c.rotate(by: a)
                img.draw(at: CGPoint(x: -img.size.width / 2, y: -img.size.height / 2))
            }
        }
        let m = nmap(d)
        let view = rect(d["webFrameWin"])
        let scored = cands.compactMap { $0 }.map { ($0, pairs($0, z: m.z, noteX: m.frame.minX, view: view).count) }
        measurements["rotatedScreenshot"] = scored.map { $0.1 }
        return scored.max { $0.1 < $1.1 }?.0 ?? upright
    }

    static func teal(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r < 70 && g > 115 && g < 185 && b > 115 && b < 185 && abs(g - b) < 30 }
    static func magenta(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r > 170 && g < 120 && b > 170 }

    struct Blob { var bbox: CGRect; var centroid: CGPoint; var n: Int }

    /// Pixels matching `pred` in `region` (window pt): bbox and centroid in window pt.
    func blob(_ px: Pixels, _ region: CGRect, _ pred: (Int, Int, Int, Int) -> Bool) -> Blob? {
        let s = px.scale
        let x0 = max(0, Int((region.minX * s).rounded(.down))), x1 = min(px.w, Int((region.maxX * s).rounded(.up)))
        let y0 = max(0, Int((region.minY * s).rounded(.down))), y1 = min(px.h, Int((region.maxY * s).rounded(.up)))
        guard x0 < x1, y0 < y1 else { return nil }
        var mnx = Int.max, mny = Int.max, mxx = -1, mxy = -1, n = 0
        var sx = 0.0, sy = 0.0
        for y in y0..<y1 {
            for x in x0..<x1 {
                let i = (y * px.w + x) * 4
                if pred(Int(px.data[i]), Int(px.data[i + 1]), Int(px.data[i + 2]), Int(px.data[i + 3])) {
                    n += 1; sx += Double(x) + 0.5; sy += Double(y) + 0.5
                    mnx = min(mnx, x); mxx = max(mxx, x); mny = min(mny, y); mxy = max(mxy, y)
                }
            }
        }
        guard n > 0 else { return nil }
        return Blob(bbox: CGRect(x: CGFloat(mnx) / s, y: CGFloat(mny) / s, width: CGFloat(mxx - mnx + 1) / s, height: CGFloat(mxy - mny + 1) / s),
                    centroid: CGPoint(x: sx / Double(n) / s, y: sy / Double(n) / s), n: n)
    }

    struct PairSeen { let teal: Blob; let ink: Blob; let offset: CGPoint }   // offset in note pt

    /// Every fully visible teal marker in the screenshot and the magenta ink under it. Needs no scroll
    /// position: only the column's x range (unchanged by vertical scrolling) and the zoom.
    func pairs(_ px: Pixels, z: CGFloat, noteX: CGFloat, view: CGRect) -> [PairSeen] {
        let s = px.scale
        let xa = max(view.minX, noteX + 40 * z), xb = min(view.maxX, noteX + 120 * z)
        let ya = Int((view.minY * s).rounded(.up)), yb = Int((view.maxY * s).rounded(.down))
        let xs = Int(xa * s), xe = Int(xb * s)
        guard xs < xe, ya < yb else { return [] }
        var runs: [(Int, Int)] = []
        var start: Int?
        for y in ya..<yb {
            var c = 0
            for x in xs..<xe {
                let i = (y * px.w + x) * 4
                if Self.teal(Int(px.data[i]), Int(px.data[i + 1]), Int(px.data[i + 2]), 255) { c += 1; if c >= 4 { break } }
            }
            if c >= 4 { if start == nil { start = y } } else if let st = start { runs.append((st, y)); start = nil }
        }
        if let st = start { runs.append((st, yb)) }
        var out: [PairSeen] = []
        for (a, b) in runs where b - a >= 10 && a > ya + 1 && b < yb - 1 {
            let region = CGRect(x: xa, y: CGFloat(a) / s - 1, width: xb - xa, height: CGFloat(b - a) / s + 2)
            guard let t = blob(px, region, Self.teal) else { continue }
            let below = CGRect(x: t.bbox.minX - 12 * z, y: t.bbox.maxY + 1 * z, width: t.bbox.width + 57 * z, height: 11 * z)
            guard below.maxY < view.maxY - 1, let ink = blob(px, below, Self.magenta) else { continue }
            out.append(PairSeen(teal: t, ink: ink, offset: CGPoint(x: (ink.centroid.x - t.centroid.x) / z, y: (ink.centroid.y - t.centroid.y) / z)))
        }
        return out
    }

    /// Checks one screenshot: (a) drift of every visible ink/marker pair vs the model offset; (b) when `d`
    /// describes this very frame (at rest), ink and markers vs the model mapped to the screen.
    @discardableResult
    func check(_ shot: XCUIScreenshot, _ d: [String: Any], expected: CGPoint, label: String, atRest: Bool,
               minPairs: Int = 1, file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        guard let px = pixels(shot, d) else { XCTFail("no pixels", file: file, line: line); return [:] }
        let m = nmap(d)
        let view = rect(d["webFrameWin"])
        guard m.z.isFinite, m.z > 0, !view.isNull else { XCTFail("\(label): no geometry in dump", file: file, line: line); return [:] }
        let ps = pairs(px, z: m.z, noteX: m.frame.minX, view: view)
        var worst: CGFloat = 0, worstScreen: CGFloat = 0
        var rows: [[String: Any]] = []
        for p in ps {
            let dx = p.offset.x - expected.x, dy = p.offset.y - expected.y
            let e = hypot(dx, dy)
            worst = max(worst, e)
            worstScreen = max(worstScreen, e * m.z)
            rows.append(["tealWin": arr(p.teal.bbox), "inkWin": arr(p.ink.bbox), "offset": [Double(p.offset.x), Double(p.offset.y)].map { ($0 * 1000).rounded() / 1000 },
                         "drift": (Double(e) * 1000).rounded() / 1000])
        }
        var res: [String: Any] = ["pairs": rows.count, "driftMax": Double(worst), "driftMaxScreenPt": Double(worstScreen),
                                  "zoom": Double(m.z), "expected": [Double(expected.x), Double(expected.y)], "rows": rows]
        XCTAssertGreaterThanOrEqual(ps.count, minPairs, "\(label): ink/marker pairs found", file: file, line: line)
        XCTAssertLessThanOrEqual(worst, Self.driftTol, "\(label): ink drifted from the text by \(worst) note pt", file: file, line: line)
        if atRest {
            let vis = visibleNote(d).insetBy(dx: 0, dy: 2)
            var inkWorst: CGFloat = 0, markWorst: CGFloat = 0, nInk = 0, nMark = 0
            for r in strokeRects(d) where vis.contains(r) {
                let seen = blob(px, m.win(r.insetBy(dx: -6, dy: -6)), Self.magenta)
                let e = seen.map { edgeDelta(m.note($0.bbox), r) } ?? 999
                inkWorst = max(inkWorst, e); nInk += 1
            }
            for (_, r) in markers(d) where vis.contains(r) {
                let seen = blob(px, m.win(r.insetBy(dx: -4, dy: -4)), Self.teal)
                let e = seen.map { edgeDelta(m.note($0.bbox), r) } ?? 999
                markWorst = max(markWorst, e); nMark += 1
            }
            res["inkVsModel"] = ["n": nInk, "maxEdge": Double(inkWorst)] as [String: Any]
            res["markersVsDom"] = ["n": nMark, "maxEdge": Double(markWorst)] as [String: Any]
            res["modelDrift"] = d["modelDrift"]
            XCTAssertGreaterThan(nInk, 0, "\(label): no stroke fully visible", file: file, line: line)
            XCTAssertLessThanOrEqual(inkWorst, Self.absTol, "\(label): ink vs model \(inkWorst) pt", file: file, line: line)
            XCTAssertLessThanOrEqual(markWorst, Self.absTol, "\(label): markers vs DOM \(markWorst) pt", file: file, line: line)
        }
        measurements[label] = res
        return res
    }

    func restCheck(_ label: String, expected: CGPoint, minPairs: Int = 1) {
        let d = cmd("dump")
        check(shot("s8-\(mode)-\(label)"), d, expected: expected, label: label, atRest: true, minPairs: minPairs)
    }

    /// Finger drag in note pt (draws with `input any`).
    func drawNote(_ d: [String: Any], _ a: CGPoint, _ b: CGPoint) {
        let m = nmap(d)
        drag(m.win(a), m.win(b))
    }

    func tapNote(_ d: [String: Any], _ p: CGPoint) {
        let w = nmap(d).win(p)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w.x, dy: w.y)).tap()
    }

    // MARK: Shared steps

    /// Seeds ink under every marker; returns the model offset.
    func seed() -> CGPoint {
        cmd("tool pen 4 #FF00FF")
        cmd("seed 4")
        let d = cmd("dump")
        XCTAssertEqual(strokeRects(d).count, markers(d).count, "one stroke per marker")
        XCTAssertEqual(markers(d).count, 12)
        let e = expectedOffset(d) ?? CGPoint(x: 15, y: 16.5)
        measurements["expectedOffset"] = [Double(e.x), Double(e.y)]
        measurements["noteHeight"] = d["noteHeight"]
        measurements["measure0"] = ["fonts": (d["measure"] as? [String: Any])?["fonts"] ?? NSNull(), "scale": (d["measure"] as? [String: Any])?["scale"] ?? NSNull(),
                                    "innerWidth": (d["measure"] as? [String: Any])?["innerWidth"] ?? NSNull(), "noteOrigin": (d["measure"] as? [String: Any])?["noteOrigin"] ?? NSNull(),
                                    "zoom": d["zoom"] ?? 0, "fit": d["fit"] ?? 0, "contentViewBounds": d["contentViewBounds"] ?? [], "loadMs": d["loadMs"] ?? 0] as [String: Any]
        return e
    }

    /// Goal 1: programmatic scrolls, fast constant-speed scroll, finger flicks with momentum.
    func runScroll() {
        launchNote(reset: true)
        var d = cmd("dump")
        let m0 = d["measure"] as? [String: Any] ?? [:]
        XCTAssertEqual((m0["noteOrigin"] as? [Double]) ?? [], [0, 0], "note column at the document origin")
        XCTAssertEqual((m0["fonts"] as? [String: Any])?["serif"] as? Bool, true, "bundled font loaded")
        XCTAssertEqual(num(d["zoom"]), num(d["fit"]), accuracy: 0.002, "column scaled to fit the width")
        let exp = seed()
        cmd("input any")
        // A finger stroke placed from the DOM rect of M01 (right of it): the stored stroke must be where drawn.
        d = cmd("dump")
        let m1 = markers(d).first!.rect
        let a = CGPoint(x: m1.maxX + 300, y: m1.minY), b = CGPoint(x: m1.maxX + 380, y: m1.maxY)
        drawNote(d, a, b)
        sleep(1)
        d = cmd("dump")
        let last = strokeRects(d, "path").last ?? .null
        let want = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
        measurements["fingerStrokeVsDom"] = ["path": arr(last), "want": arr(want), "maxEdge": Double(edgeDelta(last, want))] as [String: Any]
        XCTAssertLessThanOrEqual(edgeDelta(last, want), Self.absTol, "finger stroke vs DOM-derived target")
        cmd("input pencil")

        restCheck("1a-top", expected: exp, minPairs: 1)
        for y in [700.5, 1501.25, 2333.0] {
            cmd("scroll \(y)")
            restCheck("1b-scroll-\(Int(y))", expected: exp)
        }
        cmd("scroll bottom")
        restCheck("1c-bottom", expected: exp)

        // Constant-speed scroll at 6000 pt/s, down and back up, screenshots while it moves.
        cmd("scroll 0")
        d = cmd("dump")
        cmd("autoscroll 6000 5")
        var moving: [[String: Any]] = []
        for i in 0..<5 {
            let s = shot("s8-\(mode)-1d-autoscroll-\(i)")
            moving.append(check(s, d, expected: exp, label: "1d-autoscroll-\(i)", atRest: false, minPairs: 0))
            usleep(250_000)
        }
        sleep(4)
        d = cmd("dump")
        measurements["1d-autoscroll-track"] = d["autoscroll"]
        let auto = d["autoscroll"] as? [String: Any] ?? [:]
        XCTAssertGreaterThan(num(auto["frames"]), 30, "autoscroll frames")
        XCTAssertLessThanOrEqual(num(auto["driftMax"]), 0.01, "layers disagreed during autoscroll (window pt)")
        XCTAssertGreaterThan(moving.map { $0["pairs"] as? Int ?? 0 }.reduce(0, +), 0, "no pairs in mid-scroll frames")

        // Finger flicks (fingers scroll; momentum), screenshots right after each flick, per-frame tracking.
        cmd("scroll 0")
        d = cmd("dump")
        cmd("track start")
        let web = app.webViews["noteWeb"].exists ? app.webViews["noteWeb"] : app.windows.firstMatch
        var flick: [[String: Any]] = []
        for (i, up) in [true, true, false, true].enumerated() {
            if up { web.swipeUp(velocity: .fast) } else { web.swipeDown(velocity: .fast) }
            for j in 0..<2 {
                flick.append(check(shot("s8-\(mode)-1e-flick-\(i)-\(j)"), d, expected: exp, label: "1e-flick-\(i)-\(j)", atRest: false, minPairs: 0))
            }
        }
        sleep(2)
        let tr = cmd("track stop")
        measurements["1e-flick-track"] = tr
        XCTAssertGreaterThan(num(tr["framesMoving"]), 10, "the flicks did not scroll")
        XCTAssertLessThanOrEqual(num(tr["driftMax"]), 0.01, "layers disagreed during flicks (window pt)")
        XCTAssertGreaterThan(flick.map { $0["pairs"] as? Int ?? 0 }.reduce(0, +), 0, "no pairs in flick frames")
        restCheck("1f-after-flicks", expected: exp)
        attachJSON(cmd("dump"), name: "s8-\(mode)-1-dump.json")
    }

    /// Goal 2: zoom, rotation, narrower widths: same note y -> same place.
    func runZoom() {
        launchNote(reset: true)
        let exp = seed()
        var d = cmd("dump")
        let m3 = markers(d)[2].rect
        for z in [2.0, 3.0] {
            d = cmd("zoom \(z) \(Int(m3.midX + 60)) \(Int(m3.midY))")
            XCTAssertEqual(num(d["zoom"]), num(d["fit"]) * CGFloat(z), accuracy: 0.01, "zoom \(z)")
            restCheck("2a-zoom\(Int(z))", expected: exp)
        }
        // Write while zoomed: a stroke above M03, placed from its DOM rect.
        cmd("input any")
        d = cmd("dump")
        let a = CGPoint(x: m3.minX, y: m3.minY - 6), b = CGPoint(x: m3.maxX + 20, y: m3.minY - 6)
        drawNote(d, a, b)
        sleep(1)
        d = cmd("dump")
        let p = strokeRects(d, "path").last ?? .null
        let want = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: 0)
        measurements["2b-zoomed-stroke"] = ["path": arr(p), "want": arr(want), "maxEdge": Double(edgeDelta(p, want)), "zoom": d["zoom"] ?? 0] as [String: Any]
        XCTAssertLessThanOrEqual(edgeDelta(p, want), Self.absTol, "stroke written at 3x")
        cmd("input pencil")
        restCheck("2b-zoom3-written", expected: exp)
        cmd("zoom 1")
        restCheck("2c-back-to-fit", expected: exp)

        // Landscape, then narrower widths (iPad mini portrait = 744 pt, Split View third = 507 pt).
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(3)
        d = cmd("dump")
        measurements["2d-landscape-geometry"] = ["zoom": d["zoom"] ?? 0, "fit": d["fit"] ?? 0, "windowSize": d["windowSize"] ?? []] as [String: Any]
        XCTAssertEqual(num(d["zoom"]), num(d["fit"]), accuracy: 0.01, "landscape refit")
        cmd("scroll 400")
        restCheck("2d-landscape", expected: exp)
        for w in [744, 507] {
            d = cmd("width \(w)")
            XCTAssertEqual(num(d["fit"]), CGFloat(w) / 720, accuracy: 0.002)
            XCTAssertEqual(num(d["zoom"]), num(d["fit"]), accuracy: 0.01, "width \(w) refit")
            cmd("scroll 900")
            restCheck("2e-width\(w)", expected: exp)
        }
        cmd("width full")
        XCUIDevice.shared.orientation = .portrait
        sleep(3)
        d = cmd("dump")
        XCTAssertEqual(num(d["zoom"]), num(d["fit"]), accuracy: 0.01, "portrait refit")
        restCheck("2f-portrait-again", expected: exp)
        attachJSON(d, name: "s8-\(mode)-2-dump.json")
    }

    /// Goal 4: text inserted above the ink; the note grows; ink keeps its note coordinates; the canvas extends.
    func runGrowth() {
        launchNote(reset: true)
        let exp = seed()
        let d0 = cmd("dump")
        let strokes0 = strokeRects(d0, "path")
        let marks0 = markers(d0)
        let h0 = num(d0["noteHeight"])

        let ins = cmd("insert 20")
        measurements["4a-insert-cmd"] = ["webContentSizeBefore": ins["webContentSizeBefore"] ?? [], "contentSize": ins["contentSize"] ?? []] as [String: Any]
        var d = cmd("dump")
        let strokes1 = strokeRects(d, "path")
        let marks1 = markers(d)
        let shifts = zip(marks0, marks1).map { $1.rect.minY - $0.rect.minY }
        let inkMoved = zip(strokes0, strokes1).map { edgeDelta($0, $1) }.max() ?? 999
        let h1 = num(d["noteHeight"])
        let cs = d["contentSize"] as? [Double] ?? [0, 0]
        let canvas = d["canvas"] as? [String: Any] ?? [:]
        measurements["4a-insert"] = ["markerShift": shifts.map(Double.init), "inkMovedMax": Double(inkMoved), "noteHeight": [Double(h0), Double(h1)],
                                     "webContentSize": cs, "canvas": canvas] as [String: Any]
        XCTAssertEqual(strokes1.count, strokes0.count)
        XCTAssertLessThanOrEqual(inkMoved, 0.01, "ink must keep its note coordinates (0017)")
        XCTAssertGreaterThan(shifts.min() ?? 0, 100, "text moved down")
        XCTAssertLessThan((shifts.max() ?? 0) - (shifts.min() ?? 0), 0.5, "all markers moved by the same amount")
        XCTAssertGreaterThan(h1, h0 + 100, "note grew")
        if mode == "overlay" {
            let ccs = canvas["contentSize"] as? [Double] ?? [0, 0]
            XCTAssertEqual(ccs.last ?? 0, cs.last ?? -1, accuracy: 0.5, "canvas content follows the web content")
        } else {
            let b = rect(canvas["bounds"])
            XCTAssertGreaterThanOrEqual(b.height, h1 - 0.5, "canvas covers the grown note")
        }
        // Ink at its old note coordinates on screen, markers at their new DOM rects.
        cmd("scroll 0")
        d = cmd("dump")
        let s = shot("s8-\(mode)-4b-after-insert")
        guard let px = pixels(s, d) else { return }
        let m = nmap(d)
        let vis = visibleNote(d)
        var inkWorst: CGFloat = 0, n = 0
        for r in strokeRects(d) where vis.contains(r) {
            let seen = blob(px, m.win(r.insetBy(dx: -6, dy: -6)), Self.magenta)
            inkWorst = max(inkWorst, seen.map { edgeDelta(m.note($0.bbox), r) } ?? 999); n += 1
        }
        var markWorst: CGFloat = 0
        for (_, r) in markers(d) where vis.contains(r) {
            let seen = blob(px, m.win(r.insetBy(dx: -4, dy: -4)), Self.teal)
            markWorst = max(markWorst, seen.map { edgeDelta(m.note($0.bbox), r) } ?? 999)
        }
        measurements["4b-screen"] = ["inkVsModel": Double(inkWorst), "strokes": n, "markersVsDom": Double(markWorst)] as [String: Any]
        XCTAssertGreaterThan(n, 0)
        XCTAssertLessThanOrEqual(inkWorst, Self.absTol)
        XCTAssertLessThanOrEqual(markWorst, Self.absTol)

        // Typing Return at the start of the title (keyboard): more text above, ink still unmoved.
        cmd("input pencil")
        d = cmd("dump")
        tapNote(d, CGPoint(x: 57, y: 20 * 26 + 60))   // inside the inserted paragraphs
        sleep(1)
        app.typeText("\n\n\n")
        sleep(1)
        d = cmd("dump")
        let strokes2 = strokeRects(d, "path")
        let moved2 = zip(strokes0, strokes2).map { edgeDelta($0, $1) }.max() ?? 999
        let h2 = num(d["noteHeight"])
        measurements["4c-typed-returns"] = ["inkMovedMax": Double(moved2), "noteHeight": Double(h2)] as [String: Any]
        XCTAssertGreaterThan(h2, h1 + 20, "typing Return grew the note")
        XCTAssertLessThanOrEqual(moved2, 0.01)

        // Write in the newly added space at the bottom: below the old note's end.
        cmd("input any")
        cmd("tool pen 4 #FF00FF")
        cmd("scroll bottom")
        d = cmd("dump")
        let v = visibleNote(d)
        let y = v.maxY - 120
        XCTAssertGreaterThan(y, h0, "drawing below the original note end")
        drawNote(d, CGPoint(x: 200, y: y), CGPoint(x: 420, y: y))
        sleep(1)
        d = cmd("dump")
        let p = strokeRects(d, "path").last ?? .null
        let want = CGRect(x: 200, y: y, width: 220, height: 0)
        let mm = d["measure"] as? [String: Any] ?? [:]
        measurements["4d-bottom-stroke"] = ["path": arr(p), "want": arr(want), "maxEdge": Double(edgeDelta(p, want)), "oldNoteHeight": Double(h0),
                                            "noteHeight": d["noteHeight"] ?? 0, "inkExtent": mm["inkExtent"] ?? 0] as [String: Any]
        XCTAssertLessThanOrEqual(edgeDelta(p, want), Self.absTol)
        XCTAssertGreaterThanOrEqual(num(d["noteHeight"]), max(num(mm["textBottom"]), p.maxY) + 400, "room to keep writing below the ink")
        cmd("input pencil")
        d = cmd("dump")
        let s2 = shot("s8-\(mode)-4d-bottom-stroke")
        if let px2 = pixels(s2, d) {
            let mp = nmap(d)
            let r = strokeRects(d).last ?? .null
            let seen = blob(px2, mp.win(r.insetBy(dx: -6, dy: -6)), Self.magenta)
            let e = seen.map { edgeDelta(mp.note($0.bbox), r) } ?? 999
            measurements["4d-bottom-stroke-screen"] = Double(e)
            XCTAssertLessThanOrEqual(e, Self.absTol)
        }
        _ = exp
        attachJSON(d, name: "s8-\(mode)-4-dump.json")
    }
}

/// The recommended architecture: canvas over the web view, synced to its scroll view. Full suite.
final class S8OverlayTests: S8NoteInkBase {
    override var mode: String { "overlay" }

    @MainActor func test1_ScrollAlignment() throws { runScroll() }
    @MainActor func test2_ZoomAndWidths() throws { runZoom() }

    /// Goal 3: fingers edit text (tap, type, select, scroll) without drawing; the drawing policy is Pencil-only.
    @MainActor
    func test3_TextEditingWithFingers() throws {
        launchNote(reset: true)
        _ = seed()
        cmd("input pencil")
        var d = cmd("dump")
        XCTAssertEqual(d["drawingPolicy"] as? String, "pencilOnly")
        XCTAssertGreaterThan(d["pencilFilteredRecognizers"] as? Int ?? 0, 0, "WebKit recognizers were not restricted to fingers")
        let n0 = strokeRects(d).count
        let m2 = markers(d)[1].rect
        // Tap in the text right of marker M02: caret there.
        tapNote(d, CGPoint(x: m2.maxX + 120, y: m2.midY))
        sleep(1)
        app.typeText("S8typed ")
        sleep(1)
        d = cmd("dump")
        var mm = d["measure"] as? [String: Any] ?? [:]
        let sel = mm["selection"] as? [String: Any] ?? [:]
        measurements["3a-tap-type"] = ["selection": sel, "chars": mm["chars"] ?? 0, "strokes": strokeRects(d).count] as [String: Any]
        XCTAssertTrue((sel["around"] as? String ?? "").contains("S8typed"), "typed text not at the tapped spot: \(sel)")
        XCTAssertEqual(strokeRects(d).count, n0, "a finger tap drew")
        shot("s8-overlay-3a-typed")

        // Double-tap a word in the same (visible) paragraph: selected. The keyboard is up now and WebKit has
        // scrolled the caret into view, so positions come from a fresh dump.
        d = cmd("dump")
        let m2b = markers(d)[1].rect
        let w = nmap(d).win(CGPoint(x: m2b.maxX + 200, y: m2b.midY))
        let tapAt = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w.x, dy: w.y))
        tapAt.tap()
        sleep(1)
        tapAt.doubleTap()
        sleep(1)
        shot("s8-overlay-3b-selected")
        d = cmd("dump")
        mm = d["measure"] as? [String: Any] ?? [:]
        var sel2 = mm["selection"] as? [String: Any] ?? [:]
        var how = "doubleTap"
        if sel2["empty"] as? Bool != false {
            // Fallback gesture: long press (WebKit selects the word under a long press in editable text).
            tapAt.press(forDuration: 1.2)
            sleep(1)
            shot("s8-overlay-3b-longpress")
            d = cmd("dump")
            mm = d["measure"] as? [String: Any] ?? [:]
            sel2 = mm["selection"] as? [String: Any] ?? [:]
            how = "longPress"
        }
        measurements["3b-select"] = ["selection": sel2, "gesture": how] as [String: Any]
        XCTAssertEqual(sel2["empty"] as? Bool, false, "finger did not select a word: \(sel2)")
        XCTAssertGreaterThan((sel2["text"] as? String ?? "").count, 1)
        XCTAssertEqual(strokeRects(d).count, n0, "selecting drew")

        // A finger swipe over the text scrolls and does not draw.
        let before = d["contentOffset"] as? [Double] ?? [0, 0]
        app.webViews["noteWeb"].swipeUp(velocity: .default)
        sleep(2)
        d = cmd("dump")
        let after = d["contentOffset"] as? [Double] ?? [0, 0]
        measurements["3c-finger-swipe"] = ["offsetBefore": before, "offsetAfter": after, "strokes": strokeRects(d).count] as [String: Any]
        XCTAssertGreaterThan(abs((after.last ?? 0) - (before.last ?? 0)), 50, "finger swipe did not scroll")
        XCTAssertEqual(strokeRects(d).count, n0, "a finger swipe drew")
        // The typed text was saved with the note.
        let f = cmd("flush", timeout: 60)
        measurements["3d-files"] = f["files"]
        attachJSON(d, name: "s8-overlay-3-dump.json")
    }

    @MainActor func test4_DocumentGrows() throws { runGrowth() }

    /// Goal 5: PencilKit's lasso moves ink; saved as .pkdrawing first, then PNG + .ink.json, in note pt.
    @MainActor
    func test5_LassoMoveAndSave() throws {
        launchNote(reset: true)
        cmd("input any")
        cmd("tool pen 4 #FF00FF")
        cmd("scroll bottom")
        var d = cmd("dump")
        let v = visibleNote(d)
        let y = v.maxY - 300
        drawNote(d, CGPoint(x: 100, y: y), CGPoint(x: 200, y: y + 30))
        drawNote(d, CGPoint(x: 420, y: y), CGPoint(x: 520, y: y + 30))
        // Does a synthesized multi-point path reach PencilKit? Draw a pen "V" with it (stroke 3).
        let mv = nmap(d)
        let vPts = [CGPoint(x: 300, y: y + 120), CGPoint(x: 330, y: y + 170), CGPoint(x: 360, y: y + 120)]
        let vOk = EventPath.drag(vPts.map { mv.win($0) }, duration: 0.8)
        sleep(1)
        d = cmd("dump")
        let s0 = strokeRects(d, "path")
        measurements["5-synth-pen-check"] = ["synthesized": vOk, "strokes": s0.count, "path": s0.count > 2 ? arr(s0[2]) : [],
                                             "want": [300, Double(y) + 120, 60, 50]] as [String: Any]
        XCTAssertEqual(s0.count, 3)
        guard s0.count == 3 else { return }
        _ = cmd("flush", timeout: 60)
        let delta = CGPoint(x: 60, y: 40)
        let loopNote = [CGPoint(x: 70, y: y - 30), CGPoint(x: 240, y: y - 30), CGPoint(x: 240, y: y + 60), CGPoint(x: 70, y: y + 60), CGPoint(x: 70, y: y - 28)]

        func attempt(_ label: String) -> CGFloat {
            let d0 = cmd("dump")
            cmd("tool lasso")
            shot("s8-overlay-5-\(label)-before")
            let m0 = nmap(d0)
            let ok = EventPath.drag(loopNote.map { m0.win($0) }, duration: 1.2)
            usleep(800_000)
            shot("s8-overlay-5-\(label)-selected")
            // No debug command here: it would take first responder from the canvas and drop the selection.
            let d1 = d0
            let m1 = m0
            let from = m1.win(CGPoint(x: s0[0].midX, y: s0[0].midY)), to = m1.win(CGPoint(x: s0[0].midX + delta.x, y: s0[0].midY + delta.y))
            let o = app.coordinate(withNormalizedOffset: .zero)
            o.withOffset(CGVector(dx: from.x, dy: from.y)).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: to.x, dy: to.y)),
                                                                 withVelocity: XCUIGestureVelocity(rawValue: 200), thenHoldForDuration: 0.3)
            sleep(1)
            shot("s8-overlay-5-\(label)-moved")
            let dd = cmd("dump")
            let s1 = strokeRects(dd, "path")
            let moved = s1.count == 3 ? CGPoint(x: s1[0].minX - s0[0].minX, y: s1[0].minY - s0[0].minY) : .zero
            let other = s1.count == 3 ? max(edgeDelta(s1[1], s0[1]), edgeDelta(s1[2], s0[2])) : 999
            measurements["5-\(label)"] = ["synthesized": ok, "offsetBeforeLasso": d0["contentOffset"] ?? [], "offsetAfterLasso": d1["contentOffset"] ?? [],
                                          "offsetAfterMove": dd["contentOffset"] ?? [], "moved": [Double(moved.x), Double(moved.y)], "otherStrokesMoved": Double(other),
                                          "canvasInteractive": (dd["canvas"] as? [String: Any])?["interactive"] ?? NSNull(),
                                          "after": s1.map { arr($0) }] as [String: Any]
            return hypot(moved.x - delta.x, moved.y - delta.y) + (other > 0.5 ? 100 : 0)
        }
        // Both routings are tried. In the simulator, synthesized touches never make a lasso selection, not even
        // on a plain PKCanvasView (test5b), so a miss here is reported, not failed: the lasso is a device check.
        var err = attempt("lasso-canvas-owns-touches")
        if err > 1.5 {
            cmd("tool pen 4 #FF00FF")
            cmd("lassoint off")
            err = attempt("lasso-recognizer-on-host")
        }
        measurements["5-lassoError"] = Double(err)
        measurements["5-lassoDrivenBySimulator"] = err <= 1.5
        cmd("tool pen 4 #FF00FF")
        cmd("lassoint on")
        if err > 1.5 {
            // Apply the model change a lasso drag makes (stroke transform += translation), then check that
            // saving, the PNG and reload keep it in note coordinates.
            cmd("move 0 \(Int(delta.x)) \(Int(delta.y))")
            let dm = cmd("dump")
            let s1 = strokeRects(dm, "path")
            let moved = CGPoint(x: s1[0].minX - s0[0].minX, y: s1[0].minY - s0[0].minY)
            measurements["5-transformMove"] = ["moved": [Double(moved.x), Double(moved.y)], "after": s1.map { arr($0) }] as [String: Any]
            XCTAssertLessThanOrEqual(hypot(moved.x - delta.x, moved.y - delta.y), 0.01)
            let sm = shot("s8-overlay-5-transform-moved")
            if let px = pixels(sm, dm), let r = strokeRects(dm).first {
                let mp = nmap(dm)
                let seen = blob(px, mp.win(r.insetBy(dx: -6, dy: -6)), Self.magenta)
                let e = seen.map { edgeDelta(mp.note($0.bbox), r) } ?? 999
                measurements["5-moved-screen"] = Double(e)
                XCTAssertLessThanOrEqual(e, Self.absTol, "moved stroke drawn at its new note coordinates")
            }
        }
        // Saved: .pkdrawing right away, PNG + sidecar after (debounced, background).
        d = cmd("dump")
        let files0 = d["files"] as? [String: Any] ?? [:]
        sleep(3)
        let f = cmd("flush", timeout: 60)
        let log = f["saveLog"] as? [[String: Any]] ?? []
        let files = f["files"] as? [String: Any] ?? [:]
        func mtime(_ fs: [String: Any], _ n: String) -> Double { (fs[n] as? [String: Any])?["mtime"] as? Double ?? 0 }
        let lastPk = log.last { $0["what"] as? String == "pkdrawing" }?["t"] as? Double ?? 0
        let lastPng = log.last { $0["what"] as? String == "png" }?["t"] as? Double ?? 0
        let ij = f["inkJson"] as? [String: Any] ?? [:]
        let size = ij["size"] as? [String: Any] ?? [:]
        let dd = cmd("dump")
        let bottom = strokeRects(dd, "render").map { $0.maxY }.max() ?? 0
        measurements["5-save"] = ["files": files, "filesRightAfterMove": files0, "saveLog": log, "inkJson": ij, "pngPx": f["pngPx"] ?? [], "pngStale": f["pngStale"] ?? NSNull(),
                                  "ink": f["ink"] ?? [:]] as [String: Any]
        XCTAssertGreaterThan(mtime(files0, "s8-demo.pkdrawing"), 0, ".pkdrawing written right after the move")
        XCTAssertGreaterThanOrEqual(mtime(files, "s8-demo.ink.png"), mtime(files, "s8-demo.pkdrawing"), "PNG after the drawing")
        XCTAssertGreaterThan(lastPng, lastPk, "PNG rendered after the last .pkdrawing write")
        XCTAssertEqual(size["w"] as? Double, 720)
        XCTAssertEqual(ij["scale"] as? Double, 3)
        XCTAssertEqual(f["pngPx"] as? [Int], [2160, Int((size["h"] as? Double ?? 0) * 3)])
        XCTAssertGreaterThanOrEqual(size["h"] as? Double ?? 0, Double(bottom) - 1, "PNG covers the moved ink")
        XCTAssertEqual(f["pngStale"] as? Bool, false)

        // Relaunch: the moved stroke comes back at its new note coordinates and is drawn there.
        let before = strokeRects(dd, "path")
        app.terminate()
        launchNote(reset: false)
        cmd("scroll bottom")
        d = cmd("dump")
        let after = strokeRects(d, "path")
        XCTAssertEqual(after.count, before.count)
        for (a, b) in zip(after, before) { XCTAssertLessThanOrEqual(edgeDelta(a, b), 0.01) }
        let s = shot("s8-overlay-5-relaunched")
        if let px = pixels(s, d), let r = strokeRects(d).first {
            let mp = nmap(d)
            let seen = blob(px, mp.win(r.insetBy(dx: -6, dy: -6)), Self.magenta)
            let e = seen.map { edgeDelta(mp.note($0.bbox), r) } ?? 999
            measurements["5-relaunch-screen"] = Double(e)
            XCTAssertLessThanOrEqual(e, Self.absTol)
        }
        attachJSON(d, name: "s8-overlay-5-dump.json")
    }

    /// Control for goal 5: the same synthesized lasso + drag on the S6 canvas page, an ordinary PKCanvasView
    /// (drawing recognizer on the canvas, zoomScale 1). Tells "lasso + synthetic touches" apart from "our routing".
    @MainActor
    func test5b_LassoControlPlainCanvas() throws {
        app = XCUIApplication()
        // No reset: S6's final page state (exported for the S6 PC comparison) must survive this test.
        app.launchArguments = ["-uiTestDebug", "-canvas"]
        app.launch()
        XCTAssertTrue(app.textFields["dbgCmd"].waitForExistence(timeout: 40))
        sleep(4)
        cmd("select none")
        let n0 = (cmd("inksnapshot")["strokes"] as? Int) ?? 0
        cmd("input any")
        cmd("tool pen 4 #FF00FF")
        var d = cmd("dump")
        let f = rect(d["pageFrameWin"])
        let k = f.width / 768
        let win = { (p: CGPoint) in CGPoint(x: f.minX + p.x * k, y: f.minY + p.y * k) }
        let a = CGPoint(x: 560, y: 960), b = CGPoint(x: 660, y: 990)
        drag(win(a), win(b))
        sleep(1)
        d = cmd("dump")
        let s0 = Array((d["strokes"] as? [[String: Any]] ?? []).map { rect($0["path"]) }.suffix(1))
        XCTAssertEqual((d["strokes"] as? [[String: Any]] ?? []).count, n0 + 1)
        cmd("tool lasso")
        let loop = [CGPoint(x: 530, y: 930), CGPoint(x: 700, y: 930), CGPoint(x: 700, y: 1015), CGPoint(x: 530, y: 1015), CGPoint(x: 530, y: 932)]
        let ok = EventPath.drag(loop.map(win), duration: 1.2)
        usleep(800_000)
        shot("s8-control-lasso-selected")
        let from = win(CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)), to = win(CGPoint(x: (a.x + b.x) / 2 - 60, y: (a.y + b.y) / 2 - 40))
        let o = app.coordinate(withNormalizedOffset: .zero)
        o.withOffset(CGVector(dx: from.x, dy: from.y)).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: to.x, dy: to.y)),
                                                             withVelocity: XCUIGestureVelocity(rawValue: 200), thenHoldForDuration: 0.3)
        sleep(1)
        shot("s8-control-lasso-moved")
        d = cmd("dump")
        let s1 = Array((d["strokes"] as? [[String: Any]] ?? []).map { rect($0["path"]) }.suffix(1))
        let moved = s1.count == 1 && s0.count == 1 ? [Double(s1[0].minX - s0[0].minX), Double(s1[0].minY - s0[0].minY)] : []
        measurements["5b-control"] = ["synthesized": ok, "before": s0.map { arr($0) }, "after": s1.map { arr($0) }, "moved": moved] as [String: Any]
        // Report only: the verdict for goal 5 is test5's. Put the S6 page's ink back.
        cmd("input pencil")
        XCTAssertEqual(cmd("inkrestore", timeout: 60)["strokes"] as? Int, n0)
    }

    /// Goal 6 (iPad side): seeded ink saved; every marker's ink offset measured on screen for the PC job.
    @MainActor
    func test6_FinalStateForPC() throws {
        launchNote(reset: true)
        let exp = seed()
        let f = cmd("flush", timeout: 90)
        attachJSON(f, name: "s8-final-files.json")
        var seen: [String: [Double]] = [:]
        var d = cmd("dump")
        for y in [0.0, 900, 1800, 2700, 3600] {
            d = cmd("scroll \(y)")
            d = cmd("dump")
            let s = shot("s8-final-\(Int(y))")
            check(s, d, expected: exp, label: "6-final-\(Int(y))", atRest: true, minPairs: 0)
            guard let px = pixels(s, d) else { continue }
            let m = nmap(d)
            for p in pairs(px, z: m.z, noteX: m.frame.minX, view: rect(d["webFrameWin"])) {
                let c = m.note(CGRect(origin: p.teal.centroid, size: .zero)).origin
                if let mk = markers(d).first(where: { $0.rect.insetBy(dx: -2, dy: -2).contains(c) }), seen[mk.id] == nil {
                    seen[mk.id] = [Double(p.offset.x), Double(p.offset.y)]
                }
            }
        }
        XCTAssertEqual(seen.count, 12, "every marker measured on screen")
        let ref: [String: Any] = [
            "noteHeight": d["noteHeight"] ?? 0, "zoom": d["zoom"] ?? 0,
            "markers": (d["measure"] as? [String: Any])?["markers"] ?? [],
            "blocks": (d["measure"] as? [String: Any])?["blocks"] ?? [],
            "strokes": (d["strokes"] as? [[String: Any]] ?? []).map { ["model": $0["model"] ?? [], "path": $0["path"] ?? []] },
            "pairs": seen.keys.sorted().map { ["id": $0, "offset": seen[$0]!] as [String: Any] },
            "expectedOffset": [Double(exp.x), Double(exp.y)],
            "ua": (d["measure"] as? [String: Any])?["ua"] ?? "",
            "inkJson": f["inkJson"] ?? [:],
        ]
        attachJSON(ref, name: "s8-pc-ref.json")
        cmd("scroll 0")
        attachJSON(cmd("dump"), name: "s8-final-dump.json")
    }
}

/// Alternative architecture: canvas inside the web view's scroll content. Alignment steps only.
final class S8ContentTests: S8NoteInkBase {
    override var mode: String { "content" }

    @MainActor func test1_ScrollAlignment() throws { runScroll() }
    @MainActor func test2_ZoomAndWidths() throws { runZoom() }
    @MainActor func test4_DocumentGrows() throws { runGrowth() }
}

/// Multi-point touch paths through XCTest's private event synthesis (what WebDriverAgent uses). XCUICoordinate
/// only does straight drags; a lasso needs a closed loop. Returns false if the API isn't there.
enum EventPath {
    static func drag(_ pts: [CGPoint], duration: Double) -> Bool {
        guard pts.count >= 2,
              let pathCls = NSClassFromString("XCPointerEventPath") as? NSObject.Type,
              let recCls = NSClassFromString("XCSynthesizedEventRecord") as? NSObject.Type else { return false }
        typealias InitTouch = @convention(c) (AnyObject, Selector, CGPoint, Double) -> AnyObject
        typealias Move = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void
        typealias Lift = @convention(c) (AnyObject, Selector, Double) -> Void
        typealias InitRec = @convention(c) (AnyObject, Selector, NSString, Int) -> AnyObject
        typealias Add = @convention(c) (AnyObject, Selector, AnyObject) -> Void
        typealias Synth = @convention(c) (AnyObject, Selector, UnsafeMutablePointer<NSError?>?) -> Bool
        let sInit = NSSelectorFromString("initForTouchAtPoint:offset:"), sMove = NSSelectorFromString("moveToPoint:atOffset:")
        let sLift = NSSelectorFromString("liftUpAtOffset:"), sRec = NSSelectorFromString("initWithName:interfaceOrientation:")
        let sAdd = NSSelectorFromString("addPointerEventPath:"), sSynth = NSSelectorFromString("synthesizeWithError:")
        guard pathCls.instancesRespond(to: sInit), recCls.instancesRespond(to: sRec), recCls.instancesRespond(to: sSynth) else { return false }
        guard let pAlloc = (pathCls as AnyObject).perform(NSSelectorFromString("alloc"))?.takeUnretainedValue() as? NSObject,
              let path = unsafeBitCast(pAlloc.method(for: sInit), to: InitTouch.self)(pAlloc, sInit, pts[0], 0) as? NSObject else { return false }
        // Densify: a point every ~4 pt, evenly in time.
        var dense: [CGPoint] = []
        for i in 1..<pts.count {
            let a = pts[i - 1], b = pts[i]
            let n = max(1, Int(hypot(b.x - a.x, b.y - a.y) / 4))
            for k in 1...n { dense.append(CGPoint(x: a.x + (b.x - a.x) * CGFloat(k) / CGFloat(n), y: a.y + (b.y - a.y) * CGFloat(k) / CGFloat(n))) }
        }
        let move = unsafeBitCast(path.method(for: sMove), to: Move.self)
        for (i, p) in dense.enumerated() { move(path, sMove, p, 0.05 + duration * Double(i + 1) / Double(dense.count)) }
        unsafeBitCast(path.method(for: sLift), to: Lift.self)(path, sLift, duration + 0.1)
        guard let rAlloc = (recCls as AnyObject).perform(NSSelectorFromString("alloc"))?.takeUnretainedValue() as? NSObject,
              let rec = unsafeBitCast(rAlloc.method(for: sRec), to: InitRec.self)(rAlloc, sRec, "s8 lasso" as NSString,
                                                                                 UIInterfaceOrientation.portrait.rawValue) as? NSObject else { return false }
        unsafeBitCast(rec.method(for: sAdd), to: Add.self)(rec, sAdd, path)
        var err: NSError?
        let ok = unsafeBitCast(rec.method(for: sSynth), to: Synth.self)(rec, sSynth, &err)
        return ok
    }
}
