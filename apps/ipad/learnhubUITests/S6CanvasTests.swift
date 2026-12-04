import XCTest

/// Spike S6: canvas pages (docs/decisions/0017). Positions are canvas page pt; screen checks find
/// the elements' colour frames (teal image frame, green SVG frame, orange swatch) and the magenta ink in
/// simulator screenshots and map them back to page coordinates.
/// Tests run in order and share the artifact folder: test1 resets it, test4 leaves the final state
/// (exported by CI as app-artifacts/) that the PC renderer draws for the iPad-vs-PC comparison.
final class S6CanvasTests: InkTestCase {
    static let tol: CGFloat = 1.0

    func launchCanvas(reset: Bool) {
        app = XCUIApplication()
        app.launchArguments = ["-uiTestDebug", "-canvas"] + (reset ? ["-uiTestResetCanvas"] : [])
        app.launch()
        XCTAssertTrue(app.textFields["dbgCmd"].waitForExistence(timeout: 40), "debug field not found")
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline {
            if (cmd("dump")["ready"] as? Bool) == true { break }
            sleep(1)
        }
        sleep(1)
    }

    // MARK: Helpers

    func els(_ d: [String: Any], _ key: String = "elements") -> [String: [String: Any]] {
        var out: [String: [String: Any]] = [:]
        for e in d[key] as? [[String: Any]] ?? [] { if let id = e["id"] as? String { out[id] = e } }
        return out
    }

    func box(_ e: [String: Any]?) -> CGRect {
        guard let e else { return .null }
        let n = { (k: String) in CGFloat((e[k] as? NSNumber)?.doubleValue ?? .nan) }
        return CGRect(x: n("x"), y: n("y"), width: n("w"), height: n("h"))
    }

    func pmap(_ d: [String: Any]) -> PageMap {
        let s = d["size"] as? [Double] ?? [768, 1024]
        return PageMap(frame: rect(d["pageFrameWin"]), W: CGFloat(s[0]), H: CGFloat(s[1]))
    }

    func edgeDelta(_ a: CGRect, _ b: CGRect) -> CGFloat {
        guard !a.isNull, !b.isNull else { return 999 }
        return [abs(a.minX - b.minX), abs(a.minY - b.minY), abs(a.maxX - b.maxX), abs(a.maxY - b.maxY)].max()!
    }

    /// Finger drag in page pt (element move/resize: input policy "pencil", so fingers don't draw).
    func fingerDrag(_ m: PageMap, from a: CGPoint, to b: CGPoint) {
        let o = app.coordinate(withNormalizedOffset: .zero)
        let s = m.screen(a), e = m.screen(b)
        o.withOffset(CGVector(dx: s.x, dy: s.y)).press(forDuration: 0.3, thenDragTo: o.withOffset(CGVector(dx: e.x, dy: e.y)),
                                                       withVelocity: XCUIGestureVelocity(rawValue: 250), thenHoldForDuration: 0.3)
    }

    func tapPage(_ m: PageMap, _ p: CGPoint) {
        let s = m.screen(p)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: s.x, dy: s.y)).tap()
    }

    /// Bbox (page pt) of pixels matching `pred` within `region` (page pt) of a screenshot.
    func found(_ shot: XCUIScreenshot, _ d: [String: Any], in region: CGRect,
               _ pred: (Int, Int, Int, Int) -> Bool) -> CGRect {
        let m = pmap(d)
        let win = d["windowSize"] as? [Double] ?? [1032, 1376]
        guard let px = Pixels(screenshot: shot, windowWidth: CGFloat(win[0])) else { return .null }
        var r = m.screen(region)
        if let sv = d["scrollFrameWin"] as? [Double], sv.count == 4 { r = r.intersection(rect(sv)) }
        let st = px.stats(in: r, pred)
        return st.bbox.isNull ? .null : m.page(st.bbox)
    }

    /// The part of `r` visible in the scroll view (page pt).
    func visible(_ r: CGRect, _ d: [String: Any]) -> CGRect {
        let m = pmap(d)
        guard let sv = d["scrollFrameWin"] as? [Double], sv.count == 4 else { return r }
        return r.intersection(m.page(rect(sv)))
    }

    static func teal(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r < 70 && g > 115 && g < 185 && b > 115 && b < 185 && abs(g - b) < 30 }
    static func green(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r < 90 && g > 140 && b < 110 }
    static func orange(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r > 215 && g > 105 && g < 175 && b < 80 }
    static func magenta(_ r: Int, _ g: Int, _ b: Int, _ a: Int) -> Bool { r > 170 && g < 120 && b > 170 }

    /// Screen check: the coloured frame of element `id` sits at its model box.
    @discardableResult
    func checkOnScreen(_ id: String, _ shot: XCUIScreenshot, _ d: [String: Any], _ pred: (Int, Int, Int, Int) -> Bool,
                       label: String, file: StaticString = #filePath, line: UInt = #line) -> CGFloat {
        let model = box(els(d)[id])
        let seen = found(shot, d, in: model.insetBy(dx: -12, dy: -12), pred)
        let expect = visible(model, d)
        let delta = edgeDelta(seen, expect)
        measurements["\(label)-\(id)"] = ["model": arr(model), "expectVisible": arr(expect), "screen": arr(seen), "maxEdgeDelta": Double(delta)] as [String: Any]
        XCTAssertLessThanOrEqual(delta, Self.tol, "\(label): \(id) on screen \(seen) vs model \(expect)", file: file, line: line)
        return delta
    }

    // MARK: 1. Load, render, move, resize, snippet tap, reload

    @MainActor
    func test1_LoadMoveResizeSnippet() throws {
        launchCanvas(reset: true)
        cmd("select none")
        var d = cmd("dump")
        attachJSON(d, name: "s6-1a-dump.json")
        var s = shot("s6-1a-loaded")
        let m0 = d["measure"] as? [String: Any] ?? [:]
        // Web layer lays every element out exactly at its JSON box (1 CSS px = 1 pt).
        let model = els(d)
        var worst: CGFloat = 0
        for e in m0["elements"] as? [[String: Any]] ?? [] {
            let id = e["id"] as? String ?? ""
            worst = max(worst, edgeDelta(rect(e["box"]).standardized, box(model[id])))
            if id == "e4" { measurements["snippetNaturalPx"] = e["natural"] }
        }
        // `box` comes as [x, y, w, h]
        measurements["domVsModelMaxDelta"] = Double(worst)
        XCTAssertLessThanOrEqual(worst, 0.01, "DOM boxes differ from canvas.json")
        let fonts = m0["fonts"] as? [String: Any] ?? [:]
        XCTAssertEqual(fonts["text"] as? Bool, true, "bundled text font not loaded")
        XCTAssertEqual(fonts["katex"] as? Bool, true, "KaTeX fonts not loaded")
        let snip = (m0["elements"] as? [[String: Any]] ?? []).first { $0["id"] as? String == "e4" }
        XCTAssertEqual(snip?["natural"] as? [Int], [1476, 360], "snippet PNG = rect 492x120 pt at scale 3")
        measurements["text"] = (m0["elements"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "text" }
        checkOnScreen("e2", s, d, Self.teal, label: "1a")
        checkOnScreen("e3", s, d, Self.green, label: "1a")

        // Move the image by (+40, +30) with one finger.
        var m = pmap(d)
        let e2 = box(model["e2"])
        fingerDrag(m, from: CGPoint(x: e2.midX, y: e2.midY), to: CGPoint(x: e2.midX + 40, y: e2.midY + 30))
        sleep(1)
        d = cmd("dump")
        attachJSON(d, name: "s6-1b-dump.json")   // includes dragJs: live setRect round trips during the drag
        let e2b = box(els(d)["e2"])
        let moveErr = edgeDelta(e2b, e2.offsetBy(dx: 40, dy: 30))
        measurements["move"] = ["before": arr(e2), "after": arr(e2b), "expected": arr(e2.offsetBy(dx: 40, dy: 30)),
                                "maxErr": Double(moveErr), "lastDrag": d["lastDrag"] ?? NSNull()] as [String: Any]
        XCTAssertLessThanOrEqual(moveErr, Self.tol, "move: \(e2b)")
        XCTAssertEqual(box(els(d, "file")["e2"]), e2b, "move not saved to 02.canvas.json")
        cmd("select none")
        s = shot("s6-1b-after-move")
        checkOnScreen("e2", s, cmd("dump"), Self.teal, label: "1b")

        // Resize the SVG from its bottom-right handle by (+60, +40): aspect locked, width leads -> 360 x 240.
        let e3 = box(els(d)["e3"])
        tapPage(m, CGPoint(x: e3.midX, y: e3.midY))
        sleep(1)
        XCTAssertEqual(cmd("dump")["selected"] as? String, "e3")
        shot("s6-1c-selected")
        fingerDrag(m, from: CGPoint(x: e3.maxX, y: e3.maxY), to: CGPoint(x: e3.maxX + 60, y: e3.maxY + 40))
        sleep(1)
        d = cmd("dump")
        let e3b = box(els(d)["e3"])
        let want = CGRect(x: e3.minX, y: e3.minY, width: e3.width + 60, height: (e3.width + 60) * e3.height / e3.width)
        let resizeErr = edgeDelta(e3b, want)
        measurements["resize"] = ["before": arr(e3), "after": arr(e3b), "expected": arr(want), "maxErr": Double(resizeErr),
                                  "lastDrag": d["lastDrag"] ?? NSNull()] as [String: Any]
        XCTAssertLessThanOrEqual(resizeErr, Self.tol, "resize: \(e3b)")
        XCTAssertEqual(box(els(d, "file")["e3"]), e3b, "resize not saved")
        cmd("select none")
        s = shot("s6-1d-after-resize")
        d = cmd("dump")
        checkOnScreen("e3", s, d, Self.green, label: "1d")

        // Tap the snippet: reports its anchor (toast + bridge event to the panel).
        m = pmap(d)
        let e4 = box(els(d)["e4"])
        tapPage(m, CGPoint(x: e4.midX, y: e4.midY))
        sleep(1)
        d = cmd("dump")
        let tap = d["lastSnippetTap"] as? [String: Any]
        let anchor = tap?["anchor"] as? [String: Any]
        measurements["snippetTap"] = (tap as Any?) ?? NSNull()
        XCTAssertEqual(anchor?["source"] as? String, "book")
        XCTAssertEqual(anchor?["page"] as? Int, 3)
        XCTAssertEqual(anchor?["rect"] as? [Int], [60, 12, 552, 132])
        let ev = app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "snippet e4 -> book p.3")).firstMatch
        XCTAssertTrue(ev.waitForExistence(timeout: 5), "panel did not get snippet_tapped")
        shot("s6-1e-snippet-tap")

        // Relaunch: everything comes back from disk.
        app.terminate()
        launchCanvas(reset: false)
        cmd("select none")
        d = cmd("dump")
        XCTAssertEqual(box(els(d)["e2"]), e2b, "e2 after relaunch")
        XCTAssertEqual(box(els(d)["e3"]), e3b, "e3 after relaunch")
        s = shot("s6-1f-relaunched")
        checkOnScreen("e2", s, d, Self.teal, label: "1f")
        checkOnScreen("e3", s, d, Self.green, label: "1f")
        attachJSON(d, name: "s6-1f-dump.json")
    }

    // MARK: 2. Ink over the elements: placement, files, zoom, reload

    func strokeBounds(_ d: [String: Any], _ key: String = "model") -> [CGRect] {
        (d["strokes"] as? [[String: Any]] ?? []).map { rect($0[key]) }
    }

    /// Strokes fully inside the visible part of the page must appear exactly at their model bounds.
    func checkInk(_ s: XCUIScreenshot, _ d: [String: Any], label: String) {
        let all = strokeBounds(d)
        let vis = visible(CGRect(x: 0, y: 0, width: 768, height: 1024), d)
        let shown = all.filter { vis.contains($0) }
        XCTAssertFalse(shown.isEmpty, "\(label): no stroke fully visible")
        let union = shown.reduce(CGRect.null) { $0.union($1) }
        let seen = found(s, d, in: union.insetBy(dx: -6, dy: -6), Self.magenta)
        let expect = union
        let delta = edgeDelta(seen, expect)
        measurements["ink-\(label)"] = ["strokesChecked": shown.count, "model": arr(expect), "screen": arr(seen), "maxEdgeDelta": Double(delta), "zoom": d["zoom"] ?? 0] as [String: Any]
        XCTAssertLessThanOrEqual(delta, Self.tol, "\(label): ink on screen \(seen) vs model \(expect)")
    }

    @MainActor
    func test2_InkOverElements() throws {
        launchCanvas(reset: false)
        cmd("select none")
        cmd("input any")
        cmd("tool pen 4 #FF00FF")
        var d = cmd("dump")
        let m = pmap(d)
        let e1 = box(els(d)["e1"]), e2 = box(els(d)["e2"])
        // An X over the text box and a line across the image's left edge (writing over elements).
        let lines: [(CGPoint, CGPoint)] = [
            (CGPoint(x: e1.minX + 20, y: e1.minY + 20), CGPoint(x: e1.minX + 180, y: e1.minY + 130)),
            (CGPoint(x: e1.minX + 180, y: e1.minY + 20), CGPoint(x: e1.minX + 20, y: e1.minY + 130)),
            (CGPoint(x: e2.minX - 60, y: e2.midY), CGPoint(x: e2.minX + 120, y: e2.midY)),
            // A small X on the image's top-left corner: fully visible at 4x, used for the zoom checks.
            (CGPoint(x: e2.minX - 16, y: e2.minY - 16), CGPoint(x: e2.minX + 16, y: e2.minY + 16)),
            (CGPoint(x: e2.minX + 16, y: e2.minY - 16), CGPoint(x: e2.minX - 16, y: e2.minY + 16)),
        ]
        for (a, b) in lines { drag(m.screen(a), m.screen(b)) }
        sleep(1)
        d = cmd("dump")
        let paths = strokeBounds(d, "path")
        XCTAssertEqual(paths.count, lines.count, "strokes")
        var worst: CGFloat = 0
        for (i, (a, b)) in lines.enumerated() where i < paths.count {
            let want = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
            worst = max(worst, edgeDelta(paths[i], want))
        }
        measurements["inkPathVsFinger"] = Double(worst)
        XCTAssertLessThanOrEqual(worst, Self.tol, "strokes not where the finger drew")
        cmd("input pencil")
        let f = cmd("flush")
        attachJSON(f, name: "s6-2-files.json")
        let files = f["files"] as? [String: Any] ?? [:]
        for n in ["02.canvas.json", "02.pkdrawing", "02.ink.png", "02.ink.json"] { XCTAssertNotNil(files[n], "missing \(n)") }
        XCTAssertEqual(f["pngPx"] as? [Int], [2304, 3072], "ink PNG = 768x1024 pt at scale 3")
        let ij = f["inkJson"] as? [String: Any] ?? [:]
        XCTAssertEqual(ij["layer"] as? String, "02")
        XCTAssertEqual((ij["size"] as? [String: Any])?["w"] as? Double, 768)
        XCTAssertEqual(ij["scale"] as? Double, 3)
        var s = shot("s6-2a-ink-fit")
        checkInk(s, d, label: "fit")
        checkOnScreen("e2", s, d, Self.teal, label: "2a")

        // Zoom 2x and 4x around the image's left edge: ink and elements stay registered.
        for z in [2, 4] {
            cmd("zoom \(z) \(Int(e2.minX)) \(Int(e2.minY))")
            d = cmd("dump")
            XCTAssertEqual(d["webScale"] as? Double ?? 0, min(Double(z) * (d["fit"] as? Double ?? 1), 3), accuracy: 0.02)
            s = shot("s6-2b-ink-zoom\(z)")
            checkInk(s, d, label: "zoom\(z)")
            checkOnScreen("e2", s, d, Self.teal, label: "2b-zoom\(z)")
            measurements["memMB-zoom\(z)"] = d["memMB"]
        }
        cmd("zoom 1")
        d = cmd("dump")
        measurements["memMB-zoom1"] = d["memMB"]
        checkInk(shot("s6-2c-ink-back-to-fit"), d, label: "back")

        // Relaunch: same strokes from the .pkdrawing, same place on screen.
        let before = strokeBounds(d, "path")
        app.terminate()
        launchCanvas(reset: false)
        d = cmd("dump")
        let after = strokeBounds(d, "path")
        XCTAssertEqual(after.count, before.count)
        for (a, b) in zip(after, before) { XCTAssertLessThanOrEqual(edgeDelta(a, b), 0.01) }
        s = shot("s6-2d-relaunched")
        checkInk(s, d, label: "relaunch")
        cmd("zoom 2 \(Int(e2.minX)) \(Int(e2.minY))")
        d = cmd("dump")
        checkInk(shot("s6-2e-relaunched-zoom2"), d, label: "relaunch-zoom2")
        attachJSON(d, name: "s6-2e-dump.json")
    }

    // MARK: 3. The AI panel adds elements over the bridge

    func tapPanel(_ title: String) {
        let b = app.webViews.buttons[title]
        XCTAssertTrue(b.waitForExistence(timeout: 10), "panel button \(title)")
        b.tap()
    }

    func waitPanel(_ text: String) -> Bool {
        app.webViews.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: 8)
    }

    @MainActor
    func test3_AIAddsElements() throws {
        launchCanvas(reset: false)
        cmd("select none")
        let n0 = els(cmd("dump")).count
        let note = CGRect(x: 60, y: 800, width: 300, height: 96)
        let swatch = CGRect(x: 440, y: 820, width: 200, height: 120)

        tapPanel("AI: add note")
        XCTAssertTrue(waitPanel("added e"), "no reply for add note")
        tapPanel("AI: add swatch")
        XCTAssertTrue(waitPanel("svg at 440,820"), "no reply for add swatch")
        tapPanel("AI: bad element")
        XCTAssertTrue(waitPanel("bad_payload"), "bad element was not rejected")
        sleep(1)
        let d = cmd("dump")
        let all = d["elements"] as? [[String: Any]] ?? []
        XCTAssertEqual(all.count, n0 + 2)
        let added = Array(all.suffix(2))
        let fileEls = els(d, "file")
        var out: [[String: Any]] = []
        let meas = (d["measure"] as? [String: Any])?["elements"] as? [[String: Any]] ?? []
        for (e, want) in zip(added, [note, swatch]) {
            let id = e["id"] as? String ?? ""
            let got = box(e)
            let dom = rect(meas.first { $0["id"] as? String == id }?["box"])
            out.append(["id": id, "type": e["type"] ?? "", "model": arr(got), "file": arr(box(fileEls[id])), "dom": arr(dom), "by": e["by"] ?? ""])
            XCTAssertEqual(got, want, "\(id) model")
            XCTAssertEqual(box(fileEls[id]), want, "\(id) saved")
            XCTAssertLessThanOrEqual(edgeDelta(dom, want), 0.01, "\(id) laid out")
        }
        XCTAssertEqual(added.last?["id"] as? String, all.last?["id"] as? String, "new elements go on top (z = last)")
        measurements["added"] = out
        measurements["lastAddAfterBad"] = d["lastAdd"] ?? NSNull()
        let s = shot("s6-3-ai-added")
        checkOnScreen(added[1]["id"] as? String ?? "", s, d, Self.orange, label: "3")
        attachJSON(d, name: "s6-3-dump.json")
    }

    // MARK: 4. Final state for the PC comparison

    @MainActor
    func test4_FinalStateForPC() throws {
        launchCanvas(reset: false)
        cmd("select none")
        cmd("flush")
        sleep(1)
        let d = cmd("dump")
        attachJSON(d, name: "s6-4-final-dump.json")
        shot("s6-4-final")
        cmd("zoom 2 384 300")
        let z = cmd("dump")
        attachJSON(z, name: "s6-4-final-zoom2-dump.json")
        shot("s6-4-final-zoom2")
    }
}
