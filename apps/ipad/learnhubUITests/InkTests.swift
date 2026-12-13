import PencilKit
import UIKit
import XCTest

/// Pencil ink over the web app (decision 0023): spike S8's alignment tests, ported to the pdf.js reader and to notes in
/// the full workspace.
///
/// The book is the marker PDF (scripts/make_marker_pdf.py): six teal boxes per page at known places. `ink seed` puts a
/// magenta stroke 6 pt under every box of every laid-out page, through the canvas (so the split into page layers runs).
/// In any screenshot, the ink-to-box offset must equal the model's (15, 17) pt: that measures drift in the pixels
/// alone. At rest, ink and boxes must also be where the DOM's page rect says (≤ 1 pt), and per frame the ink canvas
/// must sit exactly where WebKit's scroll view is (presentation layers) while flinging and autoscrolling.
final class InkTests: AppUITestCase {
    static let absTol: CGFloat = 1.0     // at rest: ink / boxes vs the DOM's page geometry (page pt)
    static let driftTol: CGFloat = 0.5   // ink-to-box offset vs the model, any frame (page pt)
    static let boxes: [CGRect] = (0..<6).map { k in CGRect(x: 72 + CGFloat(k % 2) * 260, y: 110 + CGFloat(k) * 105, width: 90, height: 22) }
    static let model = CGPoint(x: 15, y: 17)
    /// Drift allowed at a screen scale `s` (screen pt per page pt), in page pt: 0.5 page pt, or 1.5 screen px where a
    /// page pt is under 3 px, or 2 screen px (1 screen pt) when zoomed out below 1: box and stroke edges are found to
    /// a pixel, and a page pt is then a pixel or less.
    static func driftTolerance(_ s: CGFloat) -> CGFloat {
        let sc = max(s, 0.01)
        return max(driftTol, (sc < 1 ? 1.0 : 0.75) / sc)
    }

    // MARK: 1. the reader: alignment while scrolling, flinging, zooming, in spreads and Pages mode; sharpness

    func test1_PdfInkStaysOnThePageThroughScrollFlingZoomSpreadsAndPages() throws {
        continueAfterFailure = true
        launch(reset: true)
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        ink("tool pen")
        ink("clear 0")
        var d = ink("dump 0")
        XCTAssertEqual(d["drawingPolicy"] as? String, "pencilOnly")
        XCTAssertEqual(d["recognizerOn"] as? String, "host", "the drawing recognizer sits on an ancestor of the web view")
        XCTAssertGreaterThan(num(d["pencilFiltered"]), 0, "WebKit's recognizers no longer take the Pencil")
        XCTAssertEqual(d["scribbleOff"] as? Bool, true)
        // the trackpad/mouse pointer (indirectPointer = 3) and fingers (0) never reach the ink's recognizers
        for k in ["recognizerTypes", "tapTypes", "selectTypes"] {
            XCTAssertEqual((d[k] as? [Int]) ?? [], [UITouch.TouchType.pencil.rawValue], "\(k): Pencil only")
        }
        XCTAssertFalse(((d["pinchTypes"] as? [Int]) ?? []).contains(UITouch.TouchType.indirectPointer.rawValue))
        measurements["input"] = ["pencilFiltered": d["pencilFiltered"] ?? 0, "nativeScroll": d["nativeScroll"] ?? false] as [String: Any]

        ink("seed 0")
        d = ink("dump 0")
        let strokes = d["strokes"] as? [String: [[Double]]] ?? [:]
        XCTAssertEqual(strokes.count, 8, "one layer per page: \(strokes.keys.sorted())")
        XCTAssertEqual(strokes["ink/markers/0001"]?.count, 6)
        XCTAssertEqual(d["nativeScroll"] as? Bool, true, "the reader's scroller is a native scroll view")
        sleep(1)
        restCheck("1a-top")

        for y in [500.5, 1333.25, 2900] {
            ink("scroll 0 \(y)")
            restCheck("1b-scroll-\(Int(y))")
        }

        // per frame: autoscroll at 6000 pt/s and finger flicks with momentum, the ink never off the page's layer
        let auto = ink("autoscroll 0 6000 1.5")
        measurements["1c-autoscroll"] = auto
        XCTAssertGreaterThan(num(auto["moving"]), 20, "frames with movement: \(auto)")
        XCTAssertEqual(num(auto["maxDiff"]), 0, accuracy: 0.001, "per-frame disagreement during autoscroll: \(auto)")
        ink("scroll 0 0")
        ink("trackstart")
        for up in [true, true, false] {
            if up { web.swipeUp(velocity: .fast) } else { web.swipeDown(velocity: .fast) }
        }
        let flick = ink("trackstop")
        measurements["1d-flicks"] = flick
        XCTAssertGreaterThan(num(flick["moving"]), 20, "frames with movement: \(flick)")
        XCTAssertEqual(num(flick["maxDiff"]), 0, accuracy: 0.001, "per-frame disagreement during flicks: \(flick)")
        web.swipeUp(velocity: .fast)
        check(screen("ink-1e-after-flick"), ink("dump 0"), label: "1e-after-flick", atRest: false, minPairs: 0)
        sleep(1)
        restCheck("1f-after-flicks")

        // zoom: the shell's pinch path (web zoom about a point), then a real two-finger pinch on the web view
        ink("scroll 0 0")
        let z0 = num(ink("dump 0")["scale"])
        let zd = ink("pinch 0 2")
        XCTAssertEqual(num(zd["scale"]), z0 * 2, accuracy: 0.05)
        restCheck("1g-zoom-2x")
        web.pinch(withScale: 1.25, velocity: 1.5)
        sleep(2)
        let z2 = num(ink("dump 0")["scale"])
        measurements["1h-pinch"] = ["before": Double(z0 * 2), "after": Double(z2)]
        XCTAssertGreaterThan(z2, z0 * 2 * 1.05, "a two-finger pinch zooms the reader")
        restCheck("1h-pinch", minPages: 0)

        // sharp at 3x: the edge of a stroke is as crisp as a native stroke (S8: 1.5 px per edge at 3x)
        debug("key 0 ctrl")   // fit
        sleep(1)
        let fit = num(ink("dump 0")["scale"])
        ink("pinch 0 \(min(3, 4 / fit))")
        sleep(1)
        d = ink("dump 0")
        let s3 = num(d["scale"])
        measurements["1i-sharp"] = sharpness(screen("ink-1i-3x"), d, label: "1i-3x")
        measurements["1i-sharp-zoom"] = ["fit": Double(fit), "scale": Double(s3), "times": Double(s3 / fit)]
        restCheck("1i-3x", minPages: 0)   // a box may not be fully on screen this far in; alignment at zoom: 1g

        // two-up spreads and Pages mode (the reader's own toolbar)
        debug("key 0 ctrl")   // fit
        debug("key v")   // the View menu
        el("Two-up").tap()
        tapAway()
        sleep(2)
        d = ink("dump 0")
        let pages = (d["pages"] as? [[String: Any]] ?? []).map { rect($0["domWin"]) }
        XCTAssertTrue(pages.count >= 2 && abs(pages[0].minY - pages[1].minY) < 1 && pages[1].minX > pages[0].maxX, "two pages side by side: \(pages)")
        restCheck("1j-two-up", minPages: 2)
        debug("key v")
        el("Pages").tap()
        tapAway()
        sleep(2)
        restCheck("1k-pages", minPages: 2)
        debug("key ArrowRight")   // a flip
        sleep(2)
        d = ink("dump 0")
        XCTAssertGreaterThan(((d["pages"] as? [[String: Any]])?.first?["n"] as? Int) ?? 0, 1, "flipped")
        restCheck("1l-pages-next", minPages: 2)
        debug("key v")
        el("Scroll").tap()
        el("Auto").tap()
        tapAway()
        ink("clear 0")
        ink("flush")
    }

    // MARK: 2. a stroke: drawn where the finger went, split to its page, saved, uploaded; lasso, undo; old ink

    func test2_StrokeIsSavedUploadedUndoneAndOldInkShows() throws {
        continueAfterFailure = true
        // ink written by the old app for page 3 (0006 format) is already on the server
        let old = PKDrawing(strokes: [InkTests.line(CGPoint(x: 100, y: 300), CGPoint(x: 400, y: 320), 5)])
        server.putOrReplace("ink/markers/0003.pkdrawing", old.dataRepresentation())
        launch(anyInput: true)
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        ink("tool pen")
        var d = ink("dump 0")
        let got3 = server.wait(20, { () -> Int? in (self.ink("dump 0")["strokes"] as? [String: [[Double]]])?["ink/markers/0003"]?.count }) { $0 == 1 }
        XCTAssertEqual(got3, 1, "the old page-3 ink is shown")
        if let r = (ink("dump 0")["strokes"] as? [String: [[Double]]])?["ink/markers/0003"]?.first {
            XCTAssertLessThanOrEqual(edgeDelta(rect(r), old.strokes[0].renderBounds.insetBy(dx: 0, dy: 0)), 6, "same place as drawn")
        }
        ink("clear 0")
        ink("flush")
        _ = server.wait(20, { self.server.tree("ink/markers/") }) { !$0.contains("ink/markers/0001.pkdrawing") }

        // a finger stroke on page 1 (the simulator has no Pencil; -uiTestAnyInput), aimed in page pt
        ink("scroll 0 0")   // the reader reopens where it was left
        d = ink("dump 0")
        let p1 = try XCTUnwrap((d["pages"] as? [[String: Any]])?.first { ($0["n"] as? Int) == 1 })
        let f = rect(p1["domWin"]), s = f.width / 612
        sleep(1)   // the command field's keyboard has gone (while it shows, WebKit scrolls the web view)
        let a = CGPoint(x: 200, y: 260), b = CGPoint(x: 330, y: 300)
        drag(CGPoint(x: f.minX + a.x * s, y: f.minY + a.y * s), CGPoint(x: f.minX + b.x * s, y: f.minY + b.y * s))
        sleep(1)
        d = ink("dump 0")
        // the stroke can reach the layers a few seconds late in the simulator (seen in CI: a second drag then made
        // two); wait for it rather than drawing again
        var waited = 0
        while ((d["strokes"] as? [String: [[Double]]])?["ink/markers/0001"] ?? []).isEmpty && waited < 8 {
            sleep(1)
            waited += 1
            d = ink("dump 0")
        }
        measurements["2a-strokeWait"] = ["seconds": waited, "canvasStrokes": d["canvasStrokes"] ?? -1, "recognizerEnabled": d["recognizerEnabled"] ?? "", "occluders": d["occluderRects"] ?? []] as [String: Any]
        let st = (d["strokes"] as? [String: [[Double]]])?["ink/markers/0001"] ?? []
        XCTAssertEqual(st.count, 1, "one stroke on page 1: \(d["strokes"] ?? [:])")
        let want = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
        let r = rect(st.first)
        // model bounds include half the pen width (2 pt default) on each side
        let gotPath = r.insetBy(dx: 1, dy: 1)
        measurements["2a-fingerStroke"] = ["got": arr(gotPath), "want": arr(want), "scale": Double(s)] as [String: Any]
        XCTAssertLessThanOrEqual(edgeDelta(gotPath, want), 2.0, "stored in page coordinates where it was drawn")
        _ = screen("ink-2a-stroke")

        // uploaded: .pkdrawing, then the PNG and the sidecar, page display space at scale 3 (decision 0006)
        let files = server.wait(30, { self.server.tree("ink/markers/") }) { t in ["pkdrawing", "ink.png", "ink.json"].allSatisfy { t.contains("ink/markers/0001.\($0)") } } ?? []
        XCTAssertTrue(files.contains("ink/markers/0001.ink.png"), "\(files)")
        let meta = try XCTUnwrap(server.file("ink/markers/0001.ink.json").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        XCTAssertEqual(meta["w"] as? Double ?? 0, 612, accuracy: 0.01)
        XCTAssertEqual(meta["h"] as? Double ?? 0, 792, accuracy: 0.01)
        XCTAssertEqual(meta["scale"] as? Double, 3)
        XCTAssertEqual(meta["page"] as? Int, 1)
        let png = try XCTUnwrap(server.file("ink/markers/0001.ink.png"))
        let img = try XCTUnwrap(UIImage(data: png)?.cgImage)
        XCTAssertEqual(Double(img.width), 1836, accuracy: 1)
        XCTAssertEqual(Double(img.height), 2376, accuracy: 1)
        let pa = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        pa.name = "2b-uploaded-page-ink.png"
        pa.lifetime = .keepAlways
        add(pa)
        waitStatus(20) { ($0["pending"] as? Int) == 0 }

        // undo and redo (the strip's buttons): layer-level, so they survive a zoom in between
        ink("pinch 0 1.5")
        var u = ink("undo")
        XCTAssertEqual((ink("dump 0")["strokes"] as? [String: [[Double]]])?["ink/markers/0001"]?.count ?? 0, 0, "undone: \(u)")
        u = ink("redo")
        XCTAssertEqual((ink("dump 0")["strokes"] as? [String: [[Double]]])?["ink/markers/0001"]?.count, 1, "redone: \(u)")
        debug("key 0 ctrl")   // fit

        // lasso: the canvas owns touches while it is the tool; a lasso drag's model change moves the stroke and is saved
        let t = ink("tool lasso")
        XCTAssertEqual((t["lasso"] as? [Bool])?.first, true)
        XCTAssertEqual(ink("dump 0")["recognizerOn"] as? String, "canvas")
        let sha1 = server.sha("ink/markers/0001.pkdrawing")
        ink("move 0 \(Int(ink("dump 0")["canvasStrokes"] as? Int ?? 1) - 1) 60 40")
        ink("flush")
        let sha2 = server.wait(20, { self.server.sha("ink/markers/0001.pkdrawing") }) { $0 != sha1 }
        XCTAssertNotEqual(sha2, sha1, "the moved stroke was uploaded")
        ink("tool pen")
        XCTAssertEqual(ink("dump 0")["recognizerOn"] as? String, "host")

        // "Select text": the Pencil's drawing recognizer is off; ⌘⇧D's state is the strip's
        let sel = ink("tool select")
        XCTAssertEqual((sel["recognizerEnabled"] as? [Bool])?.first, false)
        ink("tool pen")

        // relaunch with the device's input policy: ink back from local files; a finger scrolls and never draws
        app.terminate()
        launch()
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        d = ink("dump 0")
        XCTAssertEqual(d["drawingPolicy"] as? String, "pencilOnly")
        XCTAssertEqual((d["strokes"] as? [String: [[Double]]])?["ink/markers/0001"]?.count, 1, "ink restored")
        let y0 = (d["offset"] as? [Double])?.last ?? 0
        let pf = rect(((d["pages"] as? [[String: Any]])?.first)?["domWin"])
        drag(CGPoint(x: pf.midX, y: pf.minY + 600), CGPoint(x: pf.midX, y: pf.minY + 250))
        sleep(1)
        d = ink("dump 0")
        XCTAssertEqual((d["strokes"] as? [String: [[Double]]])?["ink/markers/0001"]?.count, 1, "a finger never draws")
        XCTAssertGreaterThan(((d["offset"] as? [Double])?.last ?? 0) - y0, 50, "a finger scrolls the book")
        XCTAssertEqual(status["pending"] as? Int, 0, "nothing re-sent")

        // another device removes the ink (e.g. an undo on the server): the page follows
        server.delete("ink/markers/0001.pkdrawing")
        let gone = server.wait(25, { () -> Int? in (self.ink("dump 0")["strokes"] as? [String: [[Double]]])?["ink/markers/0001"]?.count ?? 0 }) { $0 == 0 }
        XCTAssertEqual(gone, 0, "deleted on the server → cleared here")
        server.delete("ink/markers/0003.pkdrawing")
    }

    // MARK: 3. notes: the column in a pane, next to the book; alignment, flicks, writing room, files

    func test3_NoteInkInAPaneNextToTheBook() throws {
        continueAfterFailure = true
        launch()
        open("/p/ci/read/markers")
        waitPane("reader:")
        debug("nav /p/ci/notes/ink-align.md")
        waitPane("note:")
        ink("tool pen")
        ink("clear note:")
        _ = server.wait(20, { () -> Int? in ((self.ink("dump note:")["note"] as? [String: Any])?["markers"] as? [Any])?.count }) { $0 == 12 }
        let seeded = ink("seed note:")
        XCTAssertEqual(seeded["markers"] as? Int, 12, "the note's images are measured: \(seeded)")
        noteRestCheck("3a-top")
        ink("scroll note: 900")
        noteRestCheck("3b-scroll-900")
        ink("trackstart")
        web.swipeUp(velocity: .fast)
        web.swipeDown(velocity: .fast)
        let flick = ink("trackstop")
        measurements["3c-flicks"] = flick
        XCTAssertEqual(num(flick["maxDiff"]), 0, accuracy: 0.001, "per-frame disagreement: \(flick)")
        sleep(1)
        noteRestCheck("3d-after-flicks")

        // uploaded in note coordinates (720 pt wide, h follows the ink)
        ink("flush")
        let files = server.wait(30, { self.server.tree("notes/") }) { t in ["pkdrawing", "ink.png", "ink.json"].allSatisfy { t.contains("notes/ink-align.\($0)") } } ?? []
        XCTAssertTrue(files.contains("notes/ink-align.ink.json"), "\(files)")
        let meta = server.file("notes/ink-align.ink.json").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        XCTAssertEqual(meta["w"] as? Double, 720)
        XCTAssertEqual(meta["layer"] as? String, "ink-align")

        // the book in a second pane: two scrollers, two ink layers, both aligned
        debug("split")   // the other side shows the tab used before: the book
        waitPane("reader:", minSurfaces: 2)
        let s = waitStatus(20) { (($0["panes"] as? [[String: Any]]) ?? []).count == 2 }
        XCTAssertEqual(((s["panes"] as? [[String: Any]]) ?? []).count, 2, "a pane each: \(s)")
        ink("seed reader:")
        restCheck("3e-split-reader", pane: "reader:")
        noteRestCheck("3f-split-note")
        ink("clear reader:")
        ink("clear note:")
        ink("flush")
        debug("split")
    }

    // MARK: 5. a canvas drawing that drops strokes it shouldn't never erases pages (device: pages 14, 15, 21 wiped)

    func test5_StaleCanvasDrawingNeverErasesPages() throws {
        continueAfterFailure = true
        launch(reset: true)
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        ink("tool pen")
        ink("clear 0")
        ink("seed 0")
        ink("flush")
        _ = server.wait(30, { self.server.tree("ink/markers/") }) { t in t.contains("ink/markers/0001.pkdrawing") && t.contains("ink/markers/0008.pkdrawing") }
        waitStatus(20) { ($0["pending"] as? Int) == 0 }
        let counts = { () -> [String: Int] in ((self.ink("dump 0")["strokes"] as? [String: [[Double]]]) ?? [:]).mapValues(\.count) }
        let seeded = counts()
        XCTAssertEqual(seeded.count, 8, "every page seeded: \(seeded)")

        // the pen only adds: an empty canvas drawing changes no page (on screen or not), and the canvas shows them again
        ink("scroll 0 bottom")
        let w = ink("wipe 0")
        XCTAssertGreaterThan(num(w["refused"]), 0, "refused: \(w)")
        XCTAssertEqual(counts(), seeded, "no page lost ink with the pen")
        let d = ink("dump 0")
        XCTAssertEqual(d["canvasStrokes"] as? Int, seeded.values.reduce(0, +), "re-assembled from the layers")
        ink("flush")
        sleep(2)
        let files = server.tree("ink/markers/")
        for n in 1...8 { XCTAssertTrue(files.contains(String(format: "ink/markers/%04d.pkdrawing", n)), "page \(n) kept on the server: \(files)") }

        // the eraser removes ink from the pages on screen only (the last page here), never from pages scrolled away
        ink("tool eraser")
        ink("wipe 0")
        let after = counts()
        XCTAssertEqual(after["ink/markers/0001"], seeded["ink/markers/0001"], "page 1 (off screen) untouched: \(after)")
        XCTAssertNil(after["ink/markers/0008"], "page 8 (on screen) erased: \(after)")

        ink("tool pen")
        ink("clear 0")
        ink("flush")
    }

    // MARK: 4. zooming out: every page on screen painted, its ink there and on it, during and after the gesture

    func test4_ZoomOutKeepsEveryPageAndItsInk() throws {
        try zoomOutRun(strict: true)
    }

    func zoomOutRun(strict: Bool, extra: [String] = [], prefix: String = "4") throws {
        continueAfterFailure = true
        strictChecks = strict
        launch(reset: true, extra: extra)
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        ink("tool pen")
        ink("clear 0")
        ink("seed 0")
        sleep(1)
        debug("key 0 ctrl")   // fit
        sleep(1)
        ink("scroll 0 1400")
        let fit = num(ink("dump 0")["scale"])
        measurements["\(prefix)-fit"] = Double(fit)
        zoomRest("\(prefix)a-fit")

        // 1. a held pinch out to the minimum zoom (0.3), checked at every step while the fingers are down
        let minF = 0.3 / fit
        heldPinch("\(prefix)b-to-min", [0.8, 0.6, 0.45, minF])
        let zMin = num(ink("dump 0")["scale"])
        XCTAssertEqual(zMin, 0.3, accuracy: 0.01, "at the minimum zoom")
        zoomRest("\(prefix)c-min", minBoxes: 8)

        // 2. in to half of fit
        let half = 0.5 * fit / zMin
        heldPinch("\(prefix)d-to-half", [1 + (half - 1) / 2, half])
        XCTAssertEqual(num(ink("dump 0")["scale"]), 0.5 * fit, accuracy: 0.02, "at half of fit")
        zoomRest("\(prefix)e-half", minBoxes: 6)

        // 3. out again from half (pages come into view), then back to fit with Ctrl+0
        heldPinch("\(prefix)f-half-out", [0.85, 0.7])
        zoomRest("\(prefix)g-half-out", minBoxes: 6)
        ink("probe start")
        debug("key 0 ctrl later")   // once the debug field's keyboard has gone (it scrolls the web view)
        usleep(1_150_000)
        settle("\(prefix)h-fit", assert: false)   // zooming *in* to fit: PencilKit may take a moment to re-draw (see 0023)
        zoomRest("\(prefix)h-fit")
        probe("\(prefix)h-fit")
        XCTAssertEqual(num(ink("dump 0")["scale"]), fit, accuracy: 0.01)

        // 4. two-up spreads, then Pages mode: zoom out in each
        debug("key v")
        el("Two-up").tap()
        tapAway()
        sleep(2)
        zoomRest("\(prefix)i-two-up")
        heldPinch("\(prefix)j-two-up-out", [0.75, 0.5])
        zoomRest("\(prefix)k-two-up-out", minBoxes: 8)
        debug("key 0 ctrl")
        sleep(1)
        debug("key v")
        el("Pages").tap()
        tapAway()
        sleep(2)
        zoomRest("\(prefix)l-pages")
        heldPinch("\(prefix)m-pages-out", [0.75, 0.55])
        zoomRest("\(prefix)n-pages-out", minBoxes: 8)
        debug("key 0 ctrl")
        sleep(1)
        debug("key v")
        el("Scroll").tap()
        el("Auto").tap()
        tapAway()
        ink("clear 0")
        ink("flush")
    }

    // MARK: 6. zoom in and out, pausing mid-pinch: once the zoom settles, the ink is where the page is (device report:
    // right while pinching, then the settled page showed its strokes moved up and to the side, as laid out before)

    func test6_SettledZoomShowsTheInkOnItsPage() throws {
        continueAfterFailure = true
        launch(reset: true)
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        ink("tool pen")
        ink("clear 0")
        ink("seed 0")
        sleep(1)
        debug("key 0 ctrl")   // fit
        sleep(1)
        ink("scroll 0 1400")
        zoomRest("6a-fit")
        // out and in, each pinch held still a moment on the way (longer than the pane's 0.4 s re-draw at a held scale)
        let pinches: [[CGFloat]] = [[0.85, 0.7], [1.3, 1.6], [0.8, 0.6], [1.25, 1.5], [0.9, 0.75], [1.4, 1.8]]
        for (i, steps) in pinches.enumerated() { settledPinch("6\(["b", "c", "d", "e", "f", "g"][i])", steps) }
        ink("clear 0")
        ink("flush")
    }

    // MARK: 7. the ink scrolls with the page: after a stroke, and after zooming out until every page fits and back in
    // (WebKit then drops the scroller's native scroll view and makes a new one; device: "the marks do not scroll")

    func test7_InkScrollsWithThePageAfterAStrokeAndAPinch() throws {
        continueAfterFailure = true
        launch(reset: true, anyInput: true)
        open("/p/ci/read/markers")
        waitPane("reader:", minSurfaces: 8)
        ink("tool pen")
        ink("clear 0")
        ink("seed 0")
        sleep(1)
        debug("key 0 ctrl")   // fit
        sleep(1)
        ink("webscroll 0 0")
        // a finger stroke (-uiTestAnyInput) in page 1's top margin, then the page scrolls itself
        var d = ink("dump 0")
        let p1 = rect(((d["pages"] as? [[String: Any]])?.first { ($0["n"] as? Int) == 1 })?["domWin"])
        let s = p1.width / 612
        sleep(1)
        drag(CGPoint(x: p1.minX + 200 * s, y: p1.minY + 60 * s), CGPoint(x: p1.minX + 330 * s, y: p1.minY + 70 * s))
        _ = server.wait(10, { (self.ink("dump 0")["strokes"] as? [String: [[Double]]])?["ink/markers/0001"]?.count ?? 0 }) { $0 == 7 }
        for y in [700, 1500] {
            ink("webscroll 0 \(y)")
            restCheck("7a-stroke-scroll-\(y)")
        }
        // two-up, out until every page fits (no scrolling), back in, then the page scrolls itself again
        debug("key v")
        el("Two-up").tap()
        tapAway()
        sleep(2)
        let fit = num(ink("dump 0")["scale"])
        settledPinch("7b", [0.7, 0.3 / fit])
        d = ink("dump 0")
        measurements["7b-fits"] = ["scale": d["scale"] ?? 0, "nativeScroll": d["nativeScroll"] ?? false]
        settledPinch("7c", [1.5, fit / 0.3])
        for y in [400, 1100] {
            let r = ink("webscroll 0 \(y)")
            measurements["7d-webscroll-\(y)"] = r
            restCheck("7d-pinch-scroll-\(y)")
        }
        debug("key v")
        el("Scroll").tap()
        el("Auto").tap()
        tapAway()
        ink("clear 0")
        ink("flush")
    }

    /// A held pinch through `steps`, lifted; then every screenshot of the settle (2 s) and at rest: no ink beside its
    /// box (an earlier layout's strokes shown on the settled page), and at rest none missing either.
    func settledPinch(_ label: String, _ steps: [CGFloat]) {
        paneFrame = checkedView(ink("dump 0"))
        let t0 = Date().timeIntervalSince1970
        let early0 = num(ink("trace 0 \(t0)")["earlyApplies"])
        ink("pinchstep 0 begin 1")
        for s in steps {
            ink("pinchstep 0 change \(s)")
            sleep(1)
        }
        ink("pinchstep 0 end \(steps.last ?? 1)")
        let strict = strictChecks
        strictChecks = false
        var frames: [[String: Any]] = []
        let end = Date().addingTimeInterval(2.0)
        var i = 0
        while Date() < end {
            let t = Date().timeIntervalSince1970
            var r = frameCheck("\(label)-settle\(i)", during: false, settling: true)
            r["t"] = t
            frames.append(r)
            i += 1
        }
        sleep(1)
        var rest = frameCheck("\(label)-rest", during: false)
        rest["t"] = Date().timeIntervalSince1970
        strictChecks = strict
        let tr = ink("trace 0 \(t0)")
        measurements["\(label)-timeline"] = ["frames": frames, "rest": rest, "trace": tr] as [String: Any]
        let bad = frames.filter { num($0["inkDisplaced"]) > 0 }
        XCTAssertTrue(bad.isEmpty, "\(label): settle frames with ink beside its box: \(bad.count) of \(frames.count): \(bad.first ?? [:]); pane: \(tr.filter { $0.key != "events" })")
        XCTAssertEqual(num(rest["inkDisplaced"]), 0, "\(label): at rest, ink beside its box: \(rest)")
        XCTAssertEqual(num(rest["inkMissing"]), 0, "\(label): at rest, boxes without their ink: \(rest)")
        // the settled layout goes on the ink in the commit WebKit shows it in: laid out before that (a fixed wait ran
        // out while WebKit, busy with the re-rendered pages, hadn't committed yet), the ink sat where the new layout
        // puts the pages, over the old frame, until WebKit caught up
        let svEvents = (tr["events"] as? [[String]] ?? []).filter { $0.count == 2 && ($0[1].hasPrefix("early") || $0[1].hasPrefix("sv size")) }
        XCTAssertEqual(num(tr["earlyApplies"]) - early0, 0, "\(label): the settled layout applied to the ink before WebKit showed it: \(svEvents)")
        XCTAssertEqual(num(tr["stray"]), 0, "\(label): canvas strokes the layers don't place there: \(tr.filter { $0.key != "events" })")
        measurements["\(label)-missingFrames"] = frames.filter { num($0["inkMissing"]) > 0 }.count
    }

    private var strictChecks = true

    /// A pinch about the pane's centre held through `scales` (checked at each, fingers down), then lifted: the
    /// commit's frames are sampled (screenshots, and the web's per-frame blank-page probe) until it settles.
    func heldPinch(_ label: String, _ scales: [CGFloat]) {
        paneFrame = checkedView(ink("dump 0"))
        ink("probe start")
        ink("pinchstep 0 begin 1")
        for (i, s) in scales.enumerated() {
            ink("pinchstep 0 change \(s)")
            sleep(1)   // held still: nothing may commit while the fingers are down
            frameCheck("\(label)-held\(i)", during: true)
        }
        ink("pinchstep 0 end \(scales.last ?? 1)")
        settle(label)
        probe(label)
    }

    /// Screenshots right after a commit, as fast as XCUITest takes them, for 1.5 s: no blank page, ink on every box.
    func settle(_ label: String, assert: Bool = true) {
        let end = Date().addingTimeInterval(1.5)
        var i = 0
        let strict = strictChecks
        strictChecks = strict && assert
        while Date() < end {
            frameCheck("\(label)-settle\(i)", during: false, settling: true)
            i += 1
        }
        strictChecks = strict
    }

    /// Per frame since `probe start`: the web's probe (frames in which a page on screen had no painted bitmap). The
    /// ink is checked in the screenshots (a window snapshot from inside the app didn't show PencilKit's tiles as the
    /// screen did, so it can't stand in for them).
    func probe(_ label: String) {
        let p = ink("probe stop")
        measurements["\(label)-probe"] = p
        if strictChecks {
            XCTAssertGreaterThan(num(p["frames"]), 10, "\(label): frames probed: \(p)")
            XCTAssertEqual(num(p["blankFrames"]), 0, "\(label): frames with a blank page on screen: \(p)")
        }
    }

    /// Geometry-free check of one screenshot: every teal box fully in the pane has its magenta stroke under it, at the
    /// model offset (scaled by the box's own size on screen). Works mid-gesture and mid-settle, when no layout report
    /// can be trusted.
    @discardableResult
    func frameCheck(_ label: String, during: Bool, settling: Bool = false) -> [String: Any] {
        let shot = screen("ink-\(label)")
        guard let px = Pixels(shot), let frame = paneFrame else { return [:] }
        let view = frame.insetBy(dx: 4, dy: 4)
        var n = 0, missing = 0, displaced = 0, worst: CGFloat = 0, worstScreen: CGFloat = 0, minS: CGFloat = 99, worstDisplaced: CGFloat = 0
        for c in px.components(view, Pixels.teal) {
            guard c.bbox.width > 10, c.bbox.width / max(c.bbox.height, 1) > 2.8, c.bbox.width / max(c.bbox.height, 1) < 6,
                  view.contains(c.bbox.insetBy(dx: -3, dy: -3)), let t = px.blob(c.bbox.insetBy(dx: -3, dy: -3), Pixels.teal) else { continue }
            let s = t.bbox.width / 90
            let below = CGRect(x: t.bbox.minX - 12 * s, y: t.bbox.maxY + 1 * s, width: 150 * s, height: 12 * s)
            guard view.contains(below) else { continue }
            n += 1
            minS = min(minS, s)
            guard let k = px.blob(below, Pixels.magenta) else {
                // no ink under the box: none near it either (missing), or ink near it in the wrong place (displaced:
                // the canvas showing an earlier layout's strokes; seen on the device after a zoom settles)
                let near = CGRect(x: t.bbox.minX - 60 * s, y: t.bbox.minY - 45 * s, width: 250 * s, height: 110 * s).intersection(view)
                if let m = px.blob(near, Pixels.magenta), m.n > 8 {
                    displaced += 1
                    worstDisplaced = max(worstDisplaced, hypot(m.centroid.x - t.centroid.x - Self.model.x * s, m.centroid.y - t.centroid.y - Self.model.y * s))
                } else {
                    missing += 1
                }
                continue
            }
            let off = CGPoint(x: (k.centroid.x - t.centroid.x) / s, y: (k.centroid.y - t.centroid.y) / s)
            let e = hypot(off.x - Self.model.x, off.y - Self.model.y)
            worst = max(worst, e)
            worstScreen = max(worstScreen, e * s)
        }
        let res: [String: Any] = ["boxes": n, "inkMissing": missing, "inkDisplaced": displaced, "displacedBy": Double(worstDisplaced),
                                  "driftMax": Double(worst), "driftMaxScreen": Double(worstScreen), "minScale": Double(minS)]
        measurements[label] = res
        if strictChecks {
            XCTAssertGreaterThan(n, 0, "\(label): boxes on screen")
            XCTAssertEqual(missing, 0, "\(label): boxes without their ink: \(res)")
            XCTAssertEqual(displaced, 0, "\(label): ink next to its box, not under it: \(res)")
            // settling: the page may still be its stretched low-res bitmap, whose blurred box edges move the measured
            // centre by a pixel or two; the rest checks that follow are strict
            let tol = settling ? max(Self.driftTolerance(minS), 2.0 / max(minS, 0.01)) : Self.driftTolerance(minS)
            XCTAssertLessThanOrEqual(worst, tol, "\(label): ink off its box: \(res)")
        }
        return res
    }

    /// The ink pane's frame (window pt) less the debug labels at the bottom, from the last dump at rest.
    private var paneFrame: CGRect?

    /// At rest: the alignment checks against the DOM (restCheck), plus every page the layout puts on screen, laid
    /// out or not, shows its boxes (not blank) with their ink.
    func zoomRest(_ label: String, minBoxes: Int = 1) {
        sleep(1)
        let d = ink("dump 0")
        paneFrame = checkedView(d)
        let shot = screen("ink-\(label)-rest")
        guard let px = Pixels(shot) else { return }
        // (not the top strip of the pane: the Pencil strip and the undo capsule float there when shown)
        var view = checkedView(d).insetBy(dx: 2, dy: 2)
        view = CGRect(x: view.minX, y: view.minY + 64, width: view.width, height: max(0, view.height - 64))
        var onScreen = 0, blank: [Int] = [], boxes = 0
        for p in d["layout"] as? [[String: Any]] ?? [] {
            let f = rect(p["win"])
            guard !f.isNull, f.intersection(view).height > 20 else { continue }
            onScreen += 1
            let s = f.width / 612
            var seen = 0, want = 0
            for b in Self.boxes {
                let r = CGRect(x: f.minX + b.minX * s, y: f.minY + b.minY * s, width: b.width * s, height: b.height * s)
                guard view.contains(r.insetBy(dx: -3, dy: -3)) else { continue }
                want += 1
                if px.blob(r.insetBy(dx: -3, dy: -3), Pixels.teal) != nil { seen += 1 }
            }
            boxes += want
            if want > 0 && seen == 0 { blank.append(p["n"] as? Int ?? 0) }
        }
        measurements["\(label)-pages"] = ["onScreen": onScreen, "blank": blank, "boxes": boxes, "scale": d["scale"] ?? 0, "shift": d["shift"] ?? [], "assembles": d["assembles"] ?? 0, "rescales": d["rescales"] ?? 0] as [String: Any]
        if strictChecks {
            XCTAssertTrue(blank.isEmpty, "\(label): blank pages on screen: \(blank)")
            restCheck(label, minPages: minBoxes)
        } else {
            check(shot, d, label: label, atRest: true, minPairs: 0)
        }
        frameCheck("\(label)-frame", during: false)
    }

    // MARK: checks

    /// The DOM page rects (window pt) and the strokes of a dump.
    struct PageGeo { let n: Int; let layer: String; let frame: CGRect; var s: CGFloat { frame.width / 612 } }

    func pages(_ d: [String: Any]) -> [PageGeo] {
        (d["pages"] as? [[String: Any]] ?? []).compactMap { p in
            guard let n = p["n"] as? Int, let l = p["layer"] as? String else { return nil }
            let f = rect(p["domWin"])
            return f.isNull ? nil : PageGeo(n: n, layer: l, frame: f)
        }
    }

    /// The part of the pane the checks look at (the debug labels sit at the very bottom).
    func checkedView(_ d: [String: Any]) -> CGRect {
        let v = rect(d["frameWin"])
        return CGRect(x: v.minX, y: v.minY, width: v.width, height: max(0, v.height - 40))
    }

    func restCheck(_ label: String, pane: String = "0", minPages: Int = 1, file: StaticString = #filePath, line: UInt = #line) {
        let d = ink("dump \(pane)")
        for p in d["pages"] as? [[String: Any]] ?? [] where p["drift"] != nil {
            // the DOM's scroll position is rounded to whole px; the native one isn't
            XCTAssertLessThanOrEqual(num(p["drift"]), 0.51, "\(label): canvas and DOM disagree on page \(p["n"] ?? 0) by \(p["drift"] ?? -1) pt", file: file, line: line)
        }
        check(screen("ink-\(label)"), d, label: label, atRest: true, minPairs: minPages, file: file, line: line)
    }

    /// (a) every fully visible box and the ink under it: offset vs the model; (b) at rest, ink and boxes vs the DOM.
    @discardableResult
    func check(_ shot: XCUIScreenshot, _ d: [String: Any], label: String, atRest: Bool, minPairs: Int = 1,
               file: StaticString = #filePath, line: UInt = #line) -> [String: Any] {
        guard let px = Pixels(shot) else { XCTFail("no pixels", file: file, line: line); return [:] }
        let view = checkedView(d).insetBy(dx: 2, dy: 2)
        let strokes = d["strokes"] as? [String: [[Double]]] ?? [:]
        var worst: CGFloat = 0, inkWorst: CGFloat = 0, boxWorst: CGFloat = 0, n = 0
        for p in pages(d) {
            let s = p.s
            for b in Self.boxes {
                let want = CGRect(x: p.frame.minX + b.minX * s, y: p.frame.minY + b.minY * s, width: b.width * s, height: b.height * s)
                let below = CGRect(x: want.minX - 12 * s, y: want.maxY + 1 * s, width: 150 * s, height: 12 * s)
                guard view.contains(want.insetBy(dx: -4, dy: -4)), view.contains(below) else { continue }
                guard let t = px.blob(want.insetBy(dx: -4, dy: -4), Pixels.teal), let k = px.blob(below, Pixels.magenta) else { continue }
                let off = CGPoint(x: (k.centroid.x - t.centroid.x) / s, y: (k.centroid.y - t.centroid.y) / s)
                worst = max(worst, hypot(off.x - Self.model.x, off.y - Self.model.y))
                n += 1
                if atRest {
                    boxWorst = max(boxWorst, edgeDelta(t.bbox, want) / s)
                    // the stroke's model rect (layer pt) through the DOM's page rect
                    let st = (strokes[p.layer] ?? []).map { self.rect($0) }.first { abs($0.minX - (b.minX - 2)) < 3 && abs($0.midY - (b.maxY + 6)) < 3 }
                    if let st {
                        let w = CGRect(x: p.frame.minX + st.minX * s, y: p.frame.minY + st.minY * s, width: st.width * s, height: st.height * s)
                        inkWorst = max(inkWorst, edgeDelta(k.bbox, w) / s)
                    }
                }
            }
        }
        var res: [String: Any] = ["pairs": n, "driftMax": Double(worst), "scale": Double(pages(d).first?.s ?? 0)]
        if atRest { res["inkVsModel"] = Double(inkWorst); res["boxesVsDom"] = Double(boxWorst) }
        measurements[label] = res
        let sc = pages(d).first?.s ?? 1
        let driftTol = Self.driftTolerance(sc), absTol = max(Self.absTol, 1.25 / sc)   // see driftTolerance; ≤ 2.5 screen px
        guard strictChecks else { return res }
        XCTAssertGreaterThanOrEqual(n, minPairs, "\(label): box/ink pairs found", file: file, line: line)
        XCTAssertLessThanOrEqual(worst, driftTol, "\(label): ink drifted from the page by \(worst) pt", file: file, line: line)
        if atRest {
            XCTAssertLessThanOrEqual(inkWorst, absTol, "\(label): ink vs model \(inkWorst) pt", file: file, line: line)
            XCTAssertLessThanOrEqual(boxWorst, absTol, "\(label): boxes vs DOM \(boxWorst) pt", file: file, line: line)
        }
        return res
    }

    /// Notes: teal images (note px from the DOM) and the magenta stroke 6 px under each.
    func noteRestCheck(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
        let d = ink("dump note:")
        let note = d["note"] as? [String: Any] ?? [:]
        XCTAssertLessThanOrEqual(num(note["drift"]), 0.51, "\(label): canvas and DOM disagree on the note column", file: file, line: line)
        guard let px = Pixels(screen("ink-\(label)")) else { return }
        let col = rect(note["domWin"]), z = num(note["zoom"])
        let view = checkedView(d).insetBy(dx: 2, dy: 2)
        var worst: CGFloat = 0, n = 0
        for m in note["markers"] as? [[String: Any]] ?? [] {
            let r = rect(m["rect"])
            let want = CGRect(x: col.minX + r.minX * z, y: col.minY + r.minY * z, width: r.width * z, height: r.height * z)
            let below = CGRect(x: want.minX - 8 * z, y: want.maxY + 1 * z, width: 140 * z, height: 12 * z)
            guard view.contains(want.insetBy(dx: -3, dy: -3)), view.contains(below),
                  let t = px.blob(want.insetBy(dx: -3, dy: -3), Pixels.teal), let k = px.blob(below, Pixels.magenta) else { continue }
            let model = CGPoint(x: (r.minX + 60) - r.midX, y: (r.maxY + 6) - r.midY)
            let off = CGPoint(x: (k.centroid.x - t.centroid.x) / z, y: (k.centroid.y - t.centroid.y) / z)
            worst = max(worst, hypot(off.x - model.x, off.y - model.y))
            n += 1
        }
        measurements[label] = ["pairs": n, "driftMax": Double(worst), "zoom": Double(z)] as [String: Any]
        XCTAssertGreaterThan(n, 0, "\(label): image/ink pairs found", file: file, line: line)
        XCTAssertLessThanOrEqual(worst, max(Self.driftTol, 0.75 / z), "\(label): note ink drifted by \(worst) note pt", file: file, line: line)
    }

    /// Edge ramp (px, 10–90 %) across the seeded strokes on screen, and the teal boxes' for comparison (pdf.js).
    func sharpness(_ shot: XCUIScreenshot, _ d: [String: Any], label: String) -> [String: Any] {
        guard let px = Pixels(shot) else { return [:] }
        let view = checkedView(d)
        var inkRamps: [Int] = [], boxRamps: [Int] = []
        for p in pages(d) {
            let s = p.s
            for b in Self.boxes {
                let y = p.frame.minY + (b.maxY + 6) * s, x = p.frame.minX + (b.minX + 60) * s
                guard view.contains(CGPoint(x: x, y: y - 8 * s)), view.contains(CGPoint(x: x, y: y + 8 * s)) else { continue }
                if let r = px.edgeRamp(x: x, y0: y - 6 * s, y1: y + 1) { inkRamps.append(r.ramp) }
                let bx = p.frame.minX + (b.minX + 45) * s, by = p.frame.minY + b.minY * s
                // teal box top edge: its green channel is 150, so use the red channel drop (255 -> 0)
                let a = Int((by - 4 * s) * px.scale), c = Int((by + 4 * s) * px.scale), xx = Int(bx * px.scale)
                if a > 0, c < px.h, xx < px.w {
                    let v = (a...c).map { 255 - px.rgb(xx, $0).0 }
                    if let top = v.firstIndex(where: { $0 >= 230 }) {
                        var st = top
                        while st > 0 && v[st - 1] > 25 { st -= 1 }
                        boxRamps.append(top - st)
                    }
                }
            }
        }
        let res: [String: Any] = ["inkRampMax": inkRamps.max() ?? -1, "inkRamps": inkRamps, "pdfBoxRamps": boxRamps]
        XCTAssertFalse(inkRamps.isEmpty, "\(label): strokes measured")
        XCTAssertLessThanOrEqual(inkRamps.max() ?? 99, 3, "\(label): ink edges sharp at this zoom: \(inkRamps)")
        return res
    }

    func tapAway() {
        debug("key Escape")   // closes a popover
        sleep(1)
    }

    static func line(_ a: CGPoint, _ b: CGPoint, _ w: CGFloat) -> PKStroke {
        let n = max(2, Int(hypot(b.x - a.x, b.y - a.y) / 4))
        let pts = (0...n).map { i -> PKStrokePoint in
            let t = CGFloat(i) / CGFloat(n)
            return PKStrokePoint(location: CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), timeOffset: Double(i) * 0.008,
                                 size: CGSize(width: w, height: w), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        return PKStroke(ink: PKInk(.pen, color: .blue), path: PKStrokePath(controlPoints: pts, creationDate: Date()))
    }
}
