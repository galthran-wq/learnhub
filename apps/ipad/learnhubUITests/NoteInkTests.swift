import UIKit
import XCTest

/// Pencil ink on notes (0017; contract §Notes "Note ink" and §iPad bridge "Native note ink"), ported from spike
/// S8's overlay tests to the real app: the note opens in a pane (web panel with `lhHost.noteInk`), the shell puts
/// its PencilKit layer over it on `note_view`, and ink goes through the outbox to the server.
///
/// The note is the web panel test double's note page: a 720 px column of 60 paragraphs with 12 teal marker
/// boxes whose rects come over the bridge in note coordinates. `ink seed` puts a magenta stroke 5 pt under each
/// marker. In any screenshot the ink-to-marker offset must equal the model's (drift; needs no scroll position
/// from the app), and at rest ink and markers must be where the model maps them on screen.
final class NoteInkTests: AppUITestCase {
    static let absTol: CGFloat = 1.0     // at rest: ink / markers vs the model on screen (note pt)
    static let driftTol: CGFloat = 0.5   // ink-to-marker offset vs the model, any frame (note pt)
    private var seq = 0
    var measurements: [String: Any] = [:]

    override func tearDownWithError() throws {
        if !measurements.isEmpty, let data = try? JSONSerialization.data(withJSONObject: measurements, options: [.prettyPrinted, .sortedKeys]) {
            let a = XCTAttachment(data: data, uniformTypeIdentifier: "public.json")
            a.name = "\(name.split(separator: " ").last?.dropLast() ?? "test")-measurements.json"
            a.lifetime = .keepAlways
            add(a)
        }
    }

    // MARK: 1. alignment while scrolling and zooming

    func test1_InkStaysOnTheNoteTextWhileScrollingAndZooming() throws {
        continueAfterFailure = true
        launch()
        openSource("book")
        openNote("ink-align.md", primary: true)
        ink("clear")
        var d = ink("dump")
        let m0 = d["measure"] as? [String: Any] ?? [:]
        XCTAssertEqual((m0["noteOrigin"] as? [Double]) ?? [], [0, 0], "note column at the document origin")
        XCTAssertEqual(num(d["zoom"]), num(d["fit"]), accuracy: 0.01, "column scaled to fit the pane: \(d["zoom"] ?? 0) vs \(d["fit"] ?? 0)")
        XCTAssertEqual(d["recognizer"] as? String, "panel", "the drawing recognizer sits on an ancestor of the web view")
        XCTAssertEqual(d["drawingPolicy"] as? String, "pencilOnly")
        XCTAssertEqual(d["webPanEnabled"] as? Bool, true, "fingers scroll the note")
        XCTAssertEqual(d["scribbleOff"] as? Bool, true)
        XCTAssertGreaterThan(num(d["pencilFiltered"]), 0, "WebKit's recognizers no longer take the Pencil")
        XCTAssertEqual(d["lasso"] as? Bool, false)
        measurements["input"] = ["pencilFiltered": d["pencilFiltered"] ?? 0, "zoom": d["zoom"] ?? 0, "fit": d["fit"] ?? 0] as [String: Any]

        let exp = seed()
        restCheck("1a-top", expected: exp)
        for y in [700.5, 1501.25] {
            ink("scroll \(y)")
            restCheck("1b-scroll-\(Int(y))", expected: exp)
        }
        ink("scroll bottom")
        restCheck("1c-bottom", expected: exp)

        // a finger flick (momentum): screenshots right after it, then at rest
        ink("scroll 0")
        d = ink("dump")
        let web = app.webViews["webPanel"].firstMatch
        for (i, up) in [true, true, false].enumerated() {
            if up { web.swipeUp(velocity: .fast) } else { web.swipeDown(velocity: .fast) }
            check(screen("1d-flick-\(i)"), d, expected: exp, label: "1d-flick-\(i)", atRest: false, minPairs: 0)
        }
        sleep(1)
        restCheck("1e-after-flicks", expected: exp)

        // zoom: same note point, same place, ink sharp at the new scale
        ink("scroll 0")
        let m2 = markers(ink("dump")).dropFirst().first?.rect ?? CGRect(x: 56, y: 400, width: 80, height: 20)
        ink("zoom 2 180 \(Int(m2.midY))")   // the left part of the column, around marker M02
        restCheck("1f-zoom-2x", expected: exp)
        ink("zoom 1")
        restCheck("1g-zoom-back", expected: exp)
        ink("clear")
    }

    // MARK: 2. a stroke: drawn where the finger went, saved, uploaded, stays put, Pencil only on the device

    func test2_StrokeIsSavedUploadedAndStaysPut() throws {
        let rel = "ink-save"
        launch(anyInput: true)
        openSource("book")
        openNote("\(rel).md", primary: false)   // the second pane, next to the reader
        ink("clear")
        ink("flush")
        _ = server.wait(20, { self.server.tree("notes/") }) { !$0.contains("notes/\(rel).pkdrawing") }

        // a finger stroke (the simulator has no Pencil; -uiTestAnyInput) aimed from the DOM rect of marker M01
        var d = ink("dump")
        let m1 = try XCTUnwrap(markers(d).first?.rect, "markers measured: \(d["measure"] ?? "")")
        let a = CGPoint(x: m1.maxX + 120, y: m1.minY), b = CGPoint(x: m1.maxX + 200, y: m1.maxY + 20)
        drawNote(d, a, b)
        sleep(1)
        d = ink("dump")
        let path = strokeRects(d, "path")
        XCTAssertEqual(path.count, 1, "one stroke")
        let want = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
        let got = path.last ?? .null
        measurements["2a-fingerStroke"] = ["path": arr(got), "want": arr(want), "maxEdge": Double(edgeDelta(got, want)), "zoom": d["zoom"] ?? 0] as [String: Any]
        XCTAssertLessThanOrEqual(edgeDelta(got, want), Self.absTol, "stroke stored in note coordinates where it was drawn")
        shot(app, "note-ink-2a-stroke")

        // uploaded: .pkdrawing, then the PNG and the sidecar, in note coordinates (720 pt wide, h follows the ink)
        let files = server.wait(30, { self.server.tree("notes/") }) { t in
            ["pkdrawing", "ink.png", "ink.json"].allSatisfy { t.contains("notes/\(rel).\($0)") }
        } ?? []
        XCTAssertTrue(files.contains("notes/\(rel).pkdrawing"), "\(files)")
        let meta = try XCTUnwrap(server.file("notes/\(rel).ink.json").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        attach("2b-ink.json", "\(meta)")
        let model = strokeRects(d).last ?? .null
        XCTAssertEqual(meta["w"] as? Double, 720)
        XCTAssertEqual(meta["scale"] as? Double, 3)
        XCTAssertEqual(meta["layer"] as? String, rel)
        XCTAssertEqual(meta["h"] as? Double ?? 0, Double(ceil(model.maxY + 2)), accuracy: 2, "PNG height follows the ink")
        let png = try XCTUnwrap(server.file("notes/\(rel).ink.png"))
        let img = try XCTUnwrap(UIImage(data: png)?.cgImage)
        XCTAssertEqual(img.width, 2160)
        XCTAssertEqual(img.height, Int((meta["h"] as? Double ?? 0) * 3))
        let pa = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        pa.name = "2b-uploaded-note-ink.png"
        pa.lifetime = .keepAlways
        add(pa)
        var s = waitStatus(20) { ($0["pending"] as? Int) == 0 && !((($0["noteInk"] as? [String: Any])?["serverSha"] as? String) ?? "").isEmpty }
        XCTAssertEqual(s["pending"] as? Int, 0, "outbox drained: \(s)")

        // text inserted above: the text moves, the ink stays at its note coordinates (0017)
        let before = d
        d = ink("insert 8")
        let moved = zip(markers(before), (d["measure"] as? [String: Any]).map { markers(["measure": $0]) } ?? []).map { $1.rect.minY - $0.rect.minY }
        d = ink("dump")
        let inkMoved = edgeDelta(strokeRects(before, "path").last ?? .null, strokeRects(d, "path").last ?? .null)
        measurements["2c-insert"] = ["markersMoved": moved.map(Double.init), "inkMoved": Double(inkMoved)] as [String: Any]
        XCTAssertGreaterThan(moved.first ?? 0, 100, "text moved down")
        XCTAssertLessThanOrEqual(inkMoved, 0.01, "ink stayed")

        // lasso: the canvas owns touches while it is the tool; a lasso drag's model change is saved and sent
        d = ink("tool lasso")
        XCTAssertEqual(d["lasso"] as? Bool, true)
        XCTAssertEqual(d["recognizerOn"] as? String, "canvas")
        let sha1 = ((status["noteInk"] as? [String: Any])?["serverSha"] as? String) ?? ""
        ink("move 0 60 40")
        ink("flush")
        s = waitStatus(20) { st in
            let sha = ((st["noteInk"] as? [String: Any])?["serverSha"] as? String) ?? ""
            return (st["pending"] as? Int) == 0 && !sha.isEmpty && sha != sha1
        }
        XCTAssertNotEqual(((s["noteInk"] as? [String: Any])?["serverSha"] as? String) ?? "", sha1, "the moved stroke was uploaded: \(s)")
        d = ink("tool pen")
        XCTAssertEqual(d["recognizerOn"] as? String, "panel")
        XCTAssertEqual(d["lasso"] as? Bool, false)

        // "Pencil selects" (⌘⇧D / the bar button) applies to notes too: the canvas takes nothing, WebKit gets the Pencil back
        app.buttons["modeToggle"].tap()
        d = ink("dump")
        XCTAssertEqual(d["mode"] as? String, "select")
        XCTAssertEqual(d["recognizerEnabled"] as? Bool, false)
        XCTAssertEqual(num(d["pencilFiltered"]), 0)
        app.buttons["modeToggle"].tap()
        d = ink("dump")
        XCTAssertEqual(d["mode"] as? String, "draw")
        XCTAssertEqual(d["recognizerEnabled"] as? Bool, true)
        XCTAssertGreaterThan(num(d["pencilFiltered"]), 0)
        let strokes = strokeRects(d, "path")

        // relaunch with the device's input policy: the ink is back from local files, and a finger scrolls, never draws
        app.terminate()
        launch(keepLayout: true)
        openSource("book")
        s = waitStatus(30) { (($0["noteInk"] as? [String: Any])?["path"] as? String) == "notes/\(rel).md" }
        waitMarkers()
        d = ink("dump")
        XCTAssertEqual(d["drawingPolicy"] as? String, "pencilOnly")
        XCTAssertEqual(strokeRects(d, "path").count, strokes.count, "ink restored")
        XCTAssertLessThanOrEqual(edgeDelta(strokeRects(d, "path").last ?? .null, strokes.last ?? .null), 0.01)
        let y0 = (d["contentOffset"] as? [Double])?.last ?? 0
        let m = nmap(d)
        drag(m.win(CGPoint(x: 400, y: 900)), m.win(CGPoint(x: 400, y: 500)))
        sleep(1)
        d = ink("dump")
        XCTAssertEqual(strokeRects(d, "path").count, strokes.count, "a finger never draws")
        XCTAssertGreaterThan(((d["contentOffset"] as? [Double])?.last ?? 0) - y0, 50, "a finger scrolls the note")
        XCTAssertEqual(status["pending"] as? Int, 0, "nothing re-sent")

        // another device removes the ink (e.g. an undo on the server): the note follows
        let sha = try XCTUnwrap(server.call("GET", "api/p/ci/tree", query: "?prefix=notes/\(rel).pkdrawing").json as? [[String: Any]]).first?["sha"] as? String
        let del = try server.call("DELETE", "api/p/ci/file/notes/\(rel).pkdrawing", headers: ["If-Match": "\"\(sha ?? "")\""])
        XCTAssertEqual(del.status, 204)
        s = waitStatus(20) { (($0["noteInk"] as? [String: Any])?["strokes"] as? Int) == 0 }
        XCTAssertEqual((s["noteInk"] as? [String: Any])?["strokes"] as? Int, 0, "deleted on the server → cleared here: \(s)")
        app.buttons["paneClose-secondary"].tap()
    }

    // MARK: steps

    func openNote(_ rel: String, primary: Bool) {
        debug("opennote \(rel)\(primary ? " primary" : "")")
        let s = waitStatus(30) { (($0["noteInk"] as? [String: Any])?["path"] as? String) == "notes/\(rel)" }
        XCTAssertEqual((s["noteInk"] as? [String: Any])?["path"] as? String, "notes/\(rel)", "note_view → ink layer: \(s)")
        waitMarkers()
    }

    func waitMarkers() {
        let end = Date().addingTimeInterval(20)
        while Date() < end {
            if markers(ink("dump")).count == 12 { break }
            sleep(1)
        }
        sleep(1)
    }

    /// Sends `ink <seq> <command>` and returns the parsed result.
    @discardableResult
    func ink(_ command: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        seq += 1
        debug("ink \(seq) \(command)")
        let el = app.staticTexts["inkStatus"]
        let prefix = "\(seq)|"
        let end = Date().addingTimeInterval(timeout)
        var v = ""
        while Date() < end {
            v = (el.value as? String) ?? ""
            if v.hasPrefix(prefix) { break }
            usleep(200_000)
        }
        guard v.hasPrefix(prefix), let o = try? JSONSerialization.jsonObject(with: Data(v.dropFirst(prefix.count).utf8)) as? [String: Any] else {
            XCTFail("no result for 'ink \(command)': \(v.prefix(200))", file: file, line: line)
            return [:]
        }
        if let e = o["error"] { XCTFail("ink \(command): \(e)", file: file, line: line) }
        usleep(300_000)   // the debug field's keyboard is gone before any screenshot
        return o
    }

    /// Seeds ink under every marker; returns the model offset from a marker's centre to its stroke's centre.
    func seed() -> CGPoint {
        ink("seed 4")
        let d = ink("dump")
        XCTAssertEqual(markers(d).count, 12)
        XCTAssertEqual(strokeRects(d).count, markers(d).count, "one stroke per marker")
        let e = expectedOffset(d) ?? CGPoint(x: 15, y: 16.5)
        measurements["expectedOffset"] = [Double(e.x), Double(e.y)]
        return e
    }

    func restCheck(_ label: String, expected: CGPoint) {
        let d = ink("dump")
        XCTAssertLessThanOrEqual(abs(num(d["modelDrift"])), 0.01, "\(label): text and ink layers disagree by \(d["modelDrift"] ?? -1) pt")
        check(screen("note-ink-\(label)"), d, expected: expected, label: label, atRest: true)
    }

    // MARK: model helpers

    func num(_ v: Any?) -> CGFloat { CGFloat((v as? NSNumber)?.doubleValue ?? .nan) }

    func rect(_ v: Any?) -> CGRect {
        guard let a = v as? [Double], a.count == 4 else { return .null }
        return CGRect(x: a[0], y: a[1], width: a[2], height: a[3])
    }

    func arr(_ r: CGRect) -> [Double] {
        r.isNull ? [] : [r.minX, r.minY, r.width, r.height].map { $0.isFinite ? (Double($0) * 100).rounded() / 100 : -1 }
    }

    func markers(_ d: [String: Any]) -> [(id: String, rect: CGRect)] {
        ((d["measure"] as? [String: Any])?["markers"] as? [[String: Any]] ?? []).map { ($0["id"] as? String ?? "", rect($0["rect"])) }
    }

    func strokeRects(_ d: [String: Any], _ key: String = "model") -> [CGRect] {
        (d["strokes"] as? [[String: Any]] ?? []).map { rect($0[key]) }
    }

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

    /// The part of the web view the checks look at: the debug field and labels sit over its bottom.
    func checkedView(_ d: [String: Any]) -> CGRect {
        let v = rect(d["webFrameWin"])
        return CGRect(x: v.minX, y: v.minY, width: v.width, height: max(0, v.height - 110))
    }

    func expectedOffset(_ d: [String: Any]) -> CGPoint? {
        let paths = strokeRects(d, "path")
        for m in markers(d) {
            if let p = paths.first(where: { abs($0.minX - m.rect.minX) < 1 && abs($0.midY - (m.rect.maxY + 5)) < 1 }) {
                return CGPoint(x: p.midX - m.rect.midX, y: p.midY - m.rect.midY)
            }
        }
        return nil
    }

    func drawNote(_ d: [String: Any], _ a: CGPoint, _ b: CGPoint) {
        let m = nmap(d)
        drag(m.win(a), m.win(b))
    }

    /// Finger drag in window points (with -uiTestAnyInput this draws).
    func drag(_ a: CGPoint, _ b: CGPoint) {
        let o = app.coordinate(withNormalizedOffset: .zero)
        o.withOffset(CGVector(dx: a.x, dy: a.y)).press(forDuration: 0.05, thenDragTo: o.withOffset(CGVector(dx: b.x, dy: b.y)),
                                                       withVelocity: XCUIGestureVelocity(rawValue: 300), thenHoldForDuration: 0.05)
    }

    // MARK: pixels

    func screen(_ name: String) -> XCUIScreenshot {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        return s
    }

    static func teal(_ r: Int, _ g: Int, _ b: Int) -> Bool { r < 70 && g > 115 && g < 185 && b > 115 && b < 185 && abs(g - b) < 30 }
    static func magenta(_ r: Int, _ g: Int, _ b: Int) -> Bool { r > 170 && g < 120 && b > 170 }

    struct Blob { var bbox: CGRect; var centroid: CGPoint; var n: Int }
    struct PairSeen { let teal: Blob; let ink: Blob; let offset: CGPoint }   // offset in note pt

    func blob(_ px: Pixels, _ region: CGRect, _ pred: (Int, Int, Int) -> Bool) -> Blob? {
        let s = px.scale
        let x0 = max(0, Int((region.minX * s).rounded(.down))), x1 = min(px.w, Int((region.maxX * s).rounded(.up)))
        let y0 = max(0, Int((region.minY * s).rounded(.down))), y1 = min(px.h, Int((region.maxY * s).rounded(.up)))
        guard x0 < x1, y0 < y1 else { return nil }
        var mnx = Int.max, mny = Int.max, mxx = -1, mxy = -1, n = 0
        var sx = 0.0, sy = 0.0
        for y in y0..<y1 {
            for x in x0..<x1 {
                let i = (y * px.w + x) * 4
                if pred(Int(px.data[i]), Int(px.data[i + 1]), Int(px.data[i + 2])) {
                    n += 1; sx += Double(x) + 0.5; sy += Double(y) + 0.5
                    mnx = min(mnx, x); mxx = max(mxx, x); mny = min(mny, y); mxy = max(mxy, y)
                }
            }
        }
        guard n > 0 else { return nil }
        return Blob(bbox: CGRect(x: CGFloat(mnx) / s, y: CGFloat(mny) / s, width: CGFloat(mxx - mnx + 1) / s, height: CGFloat(mxy - mny + 1) / s),
                    centroid: CGPoint(x: sx / Double(n) / s, y: sy / Double(n) / s), n: n)
    }

    /// Every fully visible teal marker and the magenta ink under it. Needs only the column's x range and the zoom.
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
                if Self.teal(Int(px.data[i]), Int(px.data[i + 1]), Int(px.data[i + 2])) { c += 1; if c >= 4 { break } }
            }
            if c >= 4 { if start == nil { start = y } } else if let st = start { runs.append((st, y)); start = nil }
        }
        if let st = start { runs.append((st, yb)) }
        var out: [PairSeen] = []
        for (a, b) in runs where b - a >= 10 && a > ya + 1 && b < yb - 1 {
            // the whole marker (it can be wider than the strip the rows were found in)
            let region = CGRect(x: max(view.minX, noteX), y: CGFloat(a) / s - 1, width: min(view.maxX, noteX + 400 * z) - max(view.minX, noteX), height: CGFloat(b - a) / s + 2)
            guard let t = blob(px, region, Self.teal), t.bbox.minX > region.minX + 1, t.bbox.maxX < region.maxX - 1 else { continue }   // fully visible only
            let below = CGRect(x: t.bbox.minX - 12 * z, y: t.bbox.maxY + 1 * z, width: t.bbox.width + 57 * z, height: 11 * z)
            guard below.maxY < view.maxY - 1, let ink = blob(px, below, Self.magenta) else { continue }
            out.append(PairSeen(teal: t, ink: ink, offset: CGPoint(x: (ink.centroid.x - t.centroid.x) / z, y: (ink.centroid.y - t.centroid.y) / z)))
        }
        return out
    }

    /// (a) drift of every visible ink/marker pair vs the model offset; (b) at rest, ink and markers vs the model.
    @discardableResult
    func check(_ shot: XCUIScreenshot, _ d: [String: Any], expected: CGPoint, label: String, atRest: Bool,
               minPairs: Int = 1, file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        guard let cg = shot.image.cgImage, let px = Pixels(cgImage: cg, scale: CGFloat(cg.width) / shot.image.size.width) else {
            XCTFail("no pixels", file: file, line: line); return [:]
        }
        let m = nmap(d)
        let view = checkedView(d)
        guard m.z.isFinite, m.z > 0, !view.isNull else { XCTFail("\(label): no geometry in dump", file: file, line: line); return [:] }
        let ps = pairs(px, z: m.z, noteX: m.frame.minX, view: view)
        var worst: CGFloat = 0
        for p in ps { worst = max(worst, hypot(p.offset.x - expected.x, p.offset.y - expected.y)) }
        var res: [String: Any] = ["pairs": ps.count, "driftMax": Double(worst), "driftMaxScreenPt": Double(worst * m.z), "zoom": Double(m.z)]
        XCTAssertGreaterThanOrEqual(ps.count, minPairs, "\(label): ink/marker pairs found", file: file, line: line)
        XCTAssertLessThanOrEqual(worst, Self.driftTol, "\(label): ink drifted from the text by \(worst) note pt", file: file, line: line)
        if atRest {
            let vis = m.note(view).insetBy(dx: 0, dy: 2)
            var inkWorst: CGFloat = 0, markWorst: CGFloat = 0, nInk = 0, nMark = 0
            for r in strokeRects(d) where vis.contains(r) {
                let e = blob(px, m.win(r.insetBy(dx: -6, dy: -6)), Self.magenta).map { edgeDelta(m.note($0.bbox), r) } ?? 999
                inkWorst = max(inkWorst, e); nInk += 1
            }
            for (_, r) in markers(d) where vis.contains(r) {
                let e = blob(px, m.win(r.insetBy(dx: -4, dy: -4)), Self.teal).map { edgeDelta(m.note($0.bbox), r) } ?? 999
                markWorst = max(markWorst, e); nMark += 1
            }
            res["inkVsModel"] = ["n": nInk, "maxEdge": Double(inkWorst)] as [String: Any]
            res["markersVsDom"] = ["n": nMark, "maxEdge": Double(markWorst)] as [String: Any]
            XCTAssertGreaterThan(nInk, 0, "\(label): no stroke fully visible", file: file, line: line)
            XCTAssertLessThanOrEqual(inkWorst, Self.absTol, "\(label): ink vs model \(inkWorst) pt", file: file, line: line)
            XCTAssertLessThanOrEqual(markWorst, Self.absTol, "\(label): markers vs DOM \(markWorst) pt", file: file, line: line)
        }
        measurements[label] = res
        return res
    }
}

/// RGBA8 pixels of a screenshot, with a point → pixel scale.
struct Pixels {
    let w: Int, h: Int
    let data: [UInt8]
    let scale: CGFloat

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
}
