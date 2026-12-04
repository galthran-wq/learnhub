import XCTest

/// Spike S1: live PencilKit ink on a continuously scrolling, zoomable PDFKit PDF.
/// Strokes are drawn with finger drags (-uiTestAnyInput); real Pencil feel needs a device.
/// All coordinates are page display space (pt, top-left origin) unless named *Screen.
final class InkTests: InkTestCase {
    // Page-2 figure: a magenta X and a cyan box.
    let xStrokes: [[CGPoint]] = [[CGPoint(x: 100, y: 150), CGPoint(x: 160, y: 210)],
                                 [CGPoint(x: 160, y: 150), CGPoint(x: 100, y: 210)]]
    let box: [CGPoint] = [CGPoint(x: 220, y: 150), CGPoint(x: 300, y: 150), CGPoint(x: 300, y: 230),
                          CGPoint(x: 220, y: 230), CGPoint(x: 220, y: 150)]
    let penWidth: CGFloat = 3

    func drawXAndBox(page: Int) -> PageMap {
        cmd("goto \(page)")
        sleep(2)
        let m = map(pageInfo(page))
        cmd("tool pen \(Int(penWidth)) #FF00FF")
        for s in xStrokes { drawPolyline(s, on: m) }
        cmd("tool pen \(Int(penWidth)) #00A0FF")
        drawPolyline(box, on: m)
        sleep(1)
        return m
    }

    /// Union of the path bounds of strokes whose colour matches, grown by half the width.
    func modelBounds(_ info: [String: Any], red: Double, green: Double) -> CGRect {
        var u = CGRect.null
        for s in strokes(info) {
            guard let c = s["rgba"] as? [Double], abs(c[0] - red) < 0.05, abs(c[1] - green) < 0.05 else { continue }
            let w = CGFloat(s["width"] as? Double ?? 0) / 2
            u = u.union(rect(s["path"]).insetBy(dx: -w, dy: -w))
        }
        return u
    }

    /// Finds the coloured ink on screen near `model` and returns its bbox in page space + max edge error.
    @discardableResult
    func checkOnScreen(_ label: String, page: Int, model: CGRect, pred: @escaping (Int, Int, Int, Int) -> Bool,
                       tol: CGFloat = 2, assert: Bool = true) -> Double {
        let info = pageInfo(page)
        let m = map(info)
        let shot = XCUIScreen.main.screenshot()
        let winW = CGFloat((rect(cmd("dump")["window"])).width)
        guard let px = Pixels(screenshot: shot, windowWidth: winW) else { XCTFail("no pixels"); return .infinity }
        let region = m.screen(model.insetBy(dx: -25, dy: -25))
        let st = px.stats(in: region, pred)
        let found = st.count > 0 ? m.page(st.bbox) : .null
        var err = Double.infinity
        if st.count > 0 {
            err = Double(max(abs(found.minX - model.minX), abs(found.minY - model.minY),
                             abs(found.maxX - model.maxX), abs(found.maxY - model.maxY)))
        }
        measurements[label] = ["model": arr(model), "screen": arr(found), "maxEdgeErrPt": err.isFinite ? (err * 100).rounded() / 100 : -1,
                               "pixels": st.count, "pxPerPt": Double(m.s * px.scale), "zoom": cmd("dump")["zoom"] ?? 0] as [String: Any]
        if assert {
            XCTAssertGreaterThan(st.count, 0, "\(label): ink not visible on screen")
            XCTAssertLessThanOrEqual(err, Double(tol), "\(label): on-screen ink \(found) vs model \(model)")
        }
        return err
    }

    // MARK: 0. Live ink while writing (run alone under `simctl io recordVideo` in CI)

    /// Slow strokes with a 2 s hold at the end, in 4 cases (sharpness fix off/on x zoom 1x/4x), each in its own
    /// colour. The CI video shows where the *live* (uncommitted) stroke is drawn relative to the finger;
    /// the screenshot after each case shows the committed stroke. Expected positions go to the measurements.
    func test0_WriteWhileZoomedVideo() throws {
        launch(reset: true)
        cmd("refresh none")
        let cases: [(String, Int, String)] = [("off", 1, "#FF8000"), ("off", 4, "#00B000"), ("on", 1, "#0050FF"), ("on", 4, "#FF0000")]
        var res: [String: Any] = [:]
        for (i, c) in cases.enumerated() {
            let y = CGFloat(300 + 40 * i)
            cmd("scalefix \(c.0)")
            cmd("zoom \(c.1) 2 130 \(Int(y))")
            sleep(3)
            cmd("tool pen 3 \(c.2)")
            let info = pageInfo(2)
            let m = map(info)
            let a = m.screen(CGPoint(x: 105, y: y)), b = m.screen(CGPoint(x: 155, y: y + 8))
            let o = app.coordinate(withNormalizedOffset: .zero)
            let t0 = Date()
            o.withOffset(CGVector(dx: a.x, dy: a.y)).press(forDuration: 0.3, thenDragTo: o.withOffset(CGVector(dx: b.x, dy: b.y)),
                                                          withVelocity: XCUIGestureVelocity(rawValue: 120), thenHoldForDuration: 2.0)
            sleep(2)
            let label = "case\(i + 1)-fix-\(c.0)-zoom\(c.1)x"
            shot("t0-\(label)-committed")
            let last = strokes(pageInfo(2)).last.map { rect($0["path"]) } ?? .null
            res[label] = ["colour": c.2, "fingerScreenFrom": [a.x, a.y], "fingerScreenTo": [b.x, b.y],
                          "committedPagePath": arr(last), "renderMag": info["renderMag"] ?? 0,
                          "dragStartedAt": t0.timeIntervalSince1970] as [String: Any]
        }
        measurements["liveInk"] = res
        cmd("zoom 1")
    }

    // MARK: 1. Strokes stay put through scroll and zoom

    func test1_StrokesStayPutThroughScrollAndZoom() throws {
        launch(reset: true)
        let m = drawXAndBox(page: 2)
        let base = pageInfo(2)
        let baseStrokes = strokes(base)
        XCTAssertEqual(baseStrokes.count, 6, "expected 6 strokes (X = 2, box = 4)")
        measurements["canvasScale"] = base["canvasScale"] ?? NSNull()
        measurements["overlayBounds"] = base["overlayBounds"] ?? NSNull()
        measurements["pageFrameWin1x"] = base["pageFrameWin"] ?? NSNull()

        // Drawn where the finger went (page coordinates).
        let xModel = modelBounds(base, red: 1, green: 0)
        let boxModel = modelBounds(base, red: 0, green: 0.627)
        let half = penWidth / 2
        let xExpected = CGRect(x: 100, y: 150, width: 60, height: 60).insetBy(dx: -half, dy: -half)
        let boxExpected = CGRect(x: 220, y: 150, width: 80, height: 80).insetBy(dx: -half, dy: -half)
        func edgeErr(_ a: CGRect, _ b: CGRect) -> Double {
            Double(max(abs(a.minX - b.minX), abs(a.minY - b.minY), abs(a.maxX - b.maxX), abs(a.maxY - b.maxY)))
        }
        measurements["xModel"] = arr(xModel)
        measurements["boxModel"] = arr(boxModel)
        measurements["xModelVsFingerErrPt"] = edgeErr(xModel, xExpected)
        measurements["boxModelVsFingerErrPt"] = edgeErr(boxModel, boxExpected)
        XCTAssertLessThanOrEqual(edgeErr(xModel, xExpected), 3, "X not where it was drawn: \(xModel)")
        XCTAssertLessThanOrEqual(edgeErr(boxModel, boxExpected), 3, "box not where it was drawn: \(boxModel)")
        _ = m

        shot("t1-01-drawn-p2-1x")
        checkOnScreen("t1-1x-X", page: 2, model: xModel, pred: Ink.magenta)
        checkOnScreen("t1-1x-box", page: 2, model: boxModel, pred: Ink.cyan)

        // Real finger scrolling through the canvases (Pencil-only policy: fingers scroll).
        cmd("input pencil")
        let pdf = app.windows.firstMatch
        for _ in 0..<4 { pdf.swipeUp(velocity: .fast) }
        sleep(2)
        let afterSwipe = cmd("dump")
        measurements["pageAfter4Swipes"] = afterSwipe["currentPage"] ?? 0
        XCTAssertGreaterThan(afterSwipe["currentPage"] as? Int ?? 0, 2, "finger swipes did not scroll the PDF")
        shot("t1-02-after-finger-swipes")
        cmd("goto 60")
        sleep(2)
        shot("t1-03-p60")
        let away = pageInfo(2)
        XCTAssertEqual(away["live"] as? Bool, false, "page 2 overlay should be torn down 58 pages away")
        for _ in 0..<3 { pdf.swipeDown(velocity: .fast) }
        sleep(1)
        cmd("goto 2")
        sleep(2)
        let back = pageInfo(2)
        measurements["p2OverlayCreatedCount"] = back["createdCount"] ?? 0
        XCTAssertGreaterThanOrEqual(back["createdCount"] as? Int ?? 0, 2, "page 2 overlay was never recreated (reload not exercised)")
        XCTAssertEqual(strokes(back).count, 6)
        XCTAssertEqual(arr(modelBounds(back, red: 1, green: 0)), arr(xModel), "X moved after scrolling away and back")
        shot("t1-04-back-on-p2")
        checkOnScreen("t1-back-X", page: 2, model: xModel, pred: Ink.magenta)
        checkOnScreen("t1-back-box", page: 2, model: boxModel, pred: Ink.cyan)

        // Zoom 2x and 4x around the X.
        for z in [2, 4] {
            cmd("zoom \(z) 2 130 180")
            sleep(3)
            shot("t1-05-zoom\(z)x")
            checkOnScreen("t1-\(z)x-X", page: 2, model: xModel, pred: Ink.magenta)
            XCTAssertEqual(arr(modelBounds(pageInfo(2), red: 1, green: 0)), arr(xModel), "X model changed at \(z)x")
        }
        // Sharpness fix A/B at 4x (look at both screenshots).
        // Sharpness A/B at 4x (default is off; see S1-RESULTS.md). The tick below is written with the default.
        cmd("scalefix on")
        sleep(2)
        shot("t1-07-zoom4x-scalefix-on")
        measurements["p2At4xRenderMagFixOn"] = pageInfo(2)["renderMag"] ?? 0
        cmd("scalefix off")
        sleep(2)
        shot("t1-06-zoom4x-scalefix-off")
        measurements["p2At4xRenderMagFixOff"] = pageInfo(2)["renderMag"] ?? 0

        // Write while zoomed: a short orange tick at 4x lands at the right page coordinates.
        cmd("input any")
        let z4 = map(pageInfo(2))
        cmd("tool pen 3 #FF8000")
        drag(z4.screen(CGPoint(x: 120, y: 225)), z4.screen(CGPoint(x: 140, y: 225)))
        sleep(2)
        let tick = strokes(pageInfo(2)).last.map { rect($0["path"]) } ?? .null
        measurements["t1-4x-written-tick"] = arr(tick)
        XCTAssertEqual(Double(tick.minX), 120, accuracy: 1.5)
        XCTAssertEqual(Double(tick.minY), 225, accuracy: 1.5)
        XCTAssertEqual(Double(tick.maxX), 140, accuracy: 1.5)
        shot("t1-08-zoom4x-written")
        // Regression check: a stroke committed at 4x must be drawn right away (zoomScale fix side effect).
        checkOnScreen("t1-4x-tick-visible", page: 2, model: tick.insetBy(dx: -1.6, dy: -1.6), pred: Ink.orange, tol: 2)

        cmd("zoom 1")
        cmd("goto 2")
        sleep(2)
        shot("t1-09-back-1x")
        checkOnScreen("t1-back1x-X", page: 2, model: xModel, pred: Ink.magenta)
        checkOnScreen("t1-back1x-box", page: 2, model: boxModel, pred: Ink.cyan)

        // Pinch-zoom with fingers (informational) and the tool picker.
        cmd("input pencil")
        pdf.pinch(withScale: 2.5, velocity: 2)
        sleep(2)
        shot("t1-10-finger-pinch")
        measurements["zoomAfterPinch"] = cmd("dump")["zoom"] ?? 0
        cmd("zoom 1")
        cmd("goto 2")
        cmd("picker on")
        sleep(2)
        shot("t1-11-tool-picker")
        attachJSON(cmd("dump 2"), name: "t1-dump-p2.json")
    }

    // MARK: 2. Kill and relaunch

    func test2_InkSurvivesKillAndRelaunch() throws {
        launch(reset: true)
        _ = drawXAndBox(page: 2)
        sleep(1)
        let before = pageInfo(2)
        XCTAssertEqual(strokes(before).count, 6)
        app.terminate()

        launch(reset: false)
        cmd("goto 2")
        sleep(2)
        let after = pageInfo(2)
        shot("t2-01-after-relaunch")
        XCTAssertEqual(strokes(after).count, 6, "strokes lost on relaunch")
        let xb = modelBounds(before, red: 1, green: 0), xa = modelBounds(after, red: 1, green: 0)
        XCTAssertEqual(arr(xa), arr(xb), "X moved after relaunch")
        checkOnScreen("t2-relaunch-X", page: 2, model: xa, pred: Ink.magenta)
        checkOnScreen("t2-relaunch-box", page: 2, model: modelBounds(after, red: 0, green: 0.627), pred: Ink.cyan)

        // Kill 0.3 s after a stroke (before the debounced PNG): the .pkdrawing must already be on disk,
        // and the stale PNG is re-rendered on the next load.
        let m = map(after)
        cmd("input any")
        cmd("tool pen 3 #FF00FF")
        drag(m.screen(CGPoint(x: 100, y: 300)), m.screen(CGPoint(x: 300, y: 300)))
        usleep(300_000)
        app.terminate()
        launch(reset: false)
        cmd("goto 2")
        sleep(3)
        let fast = pageInfo(2)
        measurements["fastKillStrokes"] = strokes(fast).count
        XCTAssertEqual(strokes(fast).count, 7, "stroke drawn 0.3 s before kill was lost")
        let files = fast["files"] as? [String: Any] ?? [:]
        XCTAssertEqual(files["pngExists"] as? Bool, true, "PNG not regenerated after fast kill")
        shot("t2-02-after-fast-kill")
    }

    // MARK: 3. Exported PNG

    func test3_ExportedPNGMatchesScreen() throws {
        launch(reset: true)
        cmd("goto 3")
        sleep(2)
        let m = map(pageInfo(3))
        // y, tool command, label
        let bands: [(CGFloat, String, String)] = [
            (150, "tool pen 1 #FF00FF", "pen1"),
            (190, "tool pen 2 #FF00FF", "pen2"),
            (230, "tool pen 4 #FF00FF", "pen4"),
            (290, "tool marker 20 #00C800", "marker20"),
            (350, "tool pencil 6 #8000FF", "pencil6"),
            (410, "tool monoline 1 #FF00FF", "monoline1"),
        ]
        var toolInfo: [String: Any] = [:]
        for (y, tool, label) in bands {
            toolInfo[label] = cmd(tool)
            drag(m.screen(CGPoint(x: 100, y: y)), m.screen(CGPoint(x: 450, y: y)))
        }
        measurements["tools"] = toolInfo
        cmd("thin 3")   // exact-width programmatic pen strokes 0.5/1/1.5/2/3/4 pt at y = 470 + 25 i
        cmd("flush")
        sleep(2)
        let info = pageInfo(3)
        XCTAssertEqual(strokes(info).count, bands.count + 6)
        measurements["strokes"] = strokes(info)
        let shotImg = shot("t3-01-bands-1x")
        let winW = CGFloat((rect(cmd("dump")["window"])).width)
        guard let screen = Pixels(screenshot: shotImg, windowWidth: winW) else { XCTFail("no screen pixels"); return }
        let mm = map(pageInfo(3))

        let files = info["files"] as? [String: Any] ?? [:]
        let pngPath = files["png"] as? String ?? ""
        guard let pngData = FileManager.default.contents(atPath: pngPath) else {
            XCTFail("cannot read exported PNG at \(pngPath) from the test runner")
            return
        }
        attach(data: pngData, name: "t3-p0003.ink.png", type: "public.png")
        if let j = FileManager.default.contents(atPath: files["json"] as? String ?? "") {
            attach(data: j, name: "t3-p0003.ink.json", type: "public.json")
            measurements["sidecar"] = (try? JSONSerialization.jsonObject(with: j)) ?? [:]
        }
        guard let img = UIImage(data: pngData), let cg = img.cgImage, let png = Pixels(cgImage: cg, scale: 3) else {
            XCTFail("PNG does not decode"); return
        }
        measurements["pngSizePx"] = [cg.width, cg.height]
        XCTAssertEqual(cg.width, 612 * 3)
        XCTAssertEqual(cg.height, 792 * 3)

        var res: [String: Any] = [:]
        for (y, _, label) in bands {
            let region = CGRect(x: 80, y: y - 16, width: 390, height: 32)
            let p = png.stats(in: region, Ink.alpha)
            let s = screen.stats(in: mm.screen(region), Ink.saturated)
            let sPage = s.count > 0 ? mm.page(s.bbox) : .null
            var err = Double.infinity
            if p.count > 0 && s.count > 0 {
                err = Double(max(abs(p.bbox.minX - sPage.minX), abs(p.bbox.minY - sPage.minY),
                                 abs(p.bbox.maxX - sPage.maxX), abs(p.bbox.maxY - sPage.maxY)))
            }
            res[label] = ["pngBBox": arr(p.bbox), "pngPixels": p.count, "pngMeanAlpha": p.meanAlpha, "pngStdAlpha": p.stdAlpha,
                          "screenBBox": arr(sPage), "screenPixels": s.count, "maxEdgeErrPt": err.isFinite ? err : -1] as [String: Any]
            XCTAssertGreaterThan(p.count, 0, "\(label): stroke missing from the exported PNG")
            XCTAssertGreaterThan(s.count, 0, "\(label): stroke not visible on screen")
            // Thin strokes must have a real body: ≥ 30 % of length × width × scale².
            if label.hasPrefix("pen") {
                let w = Double(label.dropFirst(3)) ?? 1
                XCTAssertGreaterThan(Double(p.count), 0.3 * 350 * w * 9, "\(label): too few PNG pixels (\(p.count))")
            }
            XCTAssertLessThanOrEqual(err, 1.5, "\(label): PNG bbox \(p.bbox) vs screen \(sPage)")
        }
        // Exact-width strokes: S2 saw pen strokes <= ~2 pt vanish in PKDrawing.image on macOS.
        var thin: [String: Any] = [:]
        for (i, w) in [0.5, 1, 1.5, 2, 3, 4].enumerated() {
            let y = 470 + CGFloat(i) * 25
            let region = CGRect(x: 80, y: y - 10, width: 390, height: 20)
            let p = png.stats(in: region, Ink.alpha)
            let sc = screen.stats(in: mm.screen(region), Ink.pinkish)
            let sPage = sc.count > 0 ? mm.page(sc.bbox) : .null
            thin["pen\(w)"] = ["pngPixels": p.count, "pngBBox": arr(p.bbox), "pngMeanAlpha": p.meanAlpha,
                               "screenPixels": sc.count, "screenBBox": arr(sPage),
                               "expectedPixelsAt3x": Int(350 * w * 9)] as [String: Any]
            // The PNG must show exactly what the canvas shows. (Finding: PencilKit's pen draws nothing on screen
            // *or* in the PNG for raw stroke-point sizes below ~2 pt; picker/Pencil strokes are wider.)
            XCTAssertEqual(p.count > 0, sc.count > 0, "\(w) pt: PNG and screen disagree (png \(p.count) px, screen \(sc.count) px)")
            if w >= 3 {
                XCTAssertGreaterThan(Double(p.count), 0.2 * 350 * w * 9, "\(w) pt pen stroke too faint in the PNG (\(p.count) px)")
            }
        }
        measurements["thinExact"] = thin
        let marker = res["marker20"] as? [String: Any] ?? [:]
        let pencil = res["pencil6"] as? [String: Any] ?? [:]
        XCTAssertLessThan(marker["pngMeanAlpha"] as? Double ?? 1, 0.9, "marker should be translucent in the PNG")
        XCTAssertGreaterThan(pencil["pngStdAlpha"] as? Double ?? 0, 0.08, "pencil texture (alpha variation) missing in the PNG")
        measurements["bands"] = res
    }

    // MARK: 4. Performance

    func scrollPerf(doc: String, overlays: Bool = true, pool: Bool = false) throws {
        let tag = !overlays ? "\(doc)-no-overlays" : (pool ? "\(doc)-pool" : doc)
        launch(reset: true, doc: doc, extra: (overlays ? [] : ["-noInkOverlays"]) + (pool ? ["-inkPool"] : []))
        let pages = cmd("dump")["pageCount"] as? Int ?? 0
        XCTAssertGreaterThan(pages, 0)
        let inked = stride(from: 2, through: pages, by: 10).map(String.init).joined(separator: ",")
        if overlays { cmd("seed \(inked) 48") }
        cmd("input pencil")
        cmd("goto 1")
        sleep(2)
        let pdf = app.windows.firstMatch

        let opts = XCTMeasureOptions()
        opts.iterationCount = 3
        measure(metrics: [XCTOSSignpostMetric.scrollDraggingMetric, XCTOSSignpostMetric.scrollDecelerationMetric,
                          XCTMemoryMetric(application: app), XCTCPUMetric(application: app)], options: opts) {
            for _ in 0..<4 { pdf.swipeUp(velocity: .fast) }
        }
        shot("t4-\(tag)-01-after-swipes")

        // In-app constant-speed scroll through the whole document. Don't touch the app (accessibility
        // snapshots, screenshots) while it runs: that stalls its main thread and pollutes the frame times.
        // Two passes: the simulator on a shared runner is noisy, so one sample is not enough.
        let speed = 8000.0
        for pass in 1...2 {
            let est = cmd("autoscroll \(Int(speed))")["estimatedS"] as? Double ?? 60
            measurements["autoscrollEstimatedS"] = est
            sleep(UInt32(est * 1.2 + 15))
            var t = 0
            while app.staticTexts["dbgStatus"].label != "autoscroll:done" && t < 180 { sleep(5); t += 5 }
            XCTAssertEqual(app.staticTexts["dbgStatus"].label, "autoscroll:done", "autoscroll pass \(pass) did not finish")
            let perf = cmd("perf")
            measurements["autoscroll\(pass)"] = perf
            attachJSON(perf, name: "t4-\(tag)-perf-pass\(pass).json")
        }
        measurements["inkedPages"] = overlays ? inked : ""
        shot("t4-\(tag)-02-end")
        guard overlays else { return }
        // Ink still there after a full pass (seeded page in the middle).
        let mid = 2 + 10 * (pages / 20)
        cmd("goto \(mid)")
        sleep(2)
        XCTAssertEqual(strokes(pageInfo(mid)).count, 48, "seeded ink missing on p.\(mid) after a full scroll")
        shot("t4-\(tag)-03-p\(mid)-inked")
        cmd("zoom 4 \(mid) 200 120")
        sleep(3)
        shot("t4-\(tag)-04-p\(mid)-inked-4x")
    }

    func test4_ScrollPerformanceBook() throws { try scrollPerf(doc: "longbook") }

    func test6_ScrollPerformanceBookBaselineNoOverlays() throws { try scrollPerf(doc: "longbook", overlays: false) }

    func test7_ScrollPerformanceBookOverlayPool() throws { try scrollPerf(doc: "longbook", pool: true) }

    func test5_ScrollPerformanceThinkPython() throws {
        launch(reset: false, doc: "thinkpython2")
        guard app.navigationBars.staticTexts["learnhub · thinkpython2"].exists,
              (cmd("dump")["pageCount"] as? Int ?? 0) > 0 else {
            throw XCTSkip("thinkpython2.pdf not bundled")
        }
        app.terminate()
        try scrollPerf(doc: "thinkpython2")
    }
}
