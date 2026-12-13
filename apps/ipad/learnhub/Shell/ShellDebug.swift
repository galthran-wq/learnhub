import PencilKit
import UIKit
import WebKit

/// UI-test hooks (`-uiTest` only). A status label (`debugStatus`, JSON), a command field (`dbgCmd`) and the result of
/// the last ink command (`inkStatus`, `<seq>|<json>`). Commands:
///
///   nav PATH                 the web app goes to PATH (its router)
///   key K [ctrl] [later]     a key press in the web app (keydown + keyup); `later`: a second after the command
///   split                    the web app splits into two sides, or back to one (Alt+\\)
///   ink SEQ dump [P]         geometry of pane P (index in id order, default 0): canvas vs scroll view, the DOM's pages
///                            and note in window pt, strokes per layer, input state
///   ink SEQ seed P [W]       a magenta stroke under every marker of every laid-out page (MarkerLayout) or, for a note,
///                            under every image of the note; through the canvas, so the split into layers runs too
///   ink SEQ scroll P Y|bottom  the pane's native scroll view to y (content px), as a finger would
///   ink SEQ autoscroll P V S  scrolls pane P at V pt/s for S seconds, sampling every frame (see track)
///   ink SEQ trackstart / trackstop  samples every frame: scroll view vs canvas offset (presentation layers)
///   ink SEQ pinch P SCALE    the reader zooms about the pane's centre, as the shell's pinch does
///   ink SEQ tool NAME        pen | highlighter | eraser | lasso | select (also tells the strip)
///   ink SEQ move P I DX DY   moves stroke I of the pane's canvas (the model change of a lasso drag)
///   ink SEQ clear P          erases every stroke laid out in the pane (through its layers)
///   ink SEQ wipe P           the canvas drawing set to an empty one (a stale PencilKit commit); the split decides
///   ink SEQ flush            queues every layer now and waits for the PNGs
///   ink SEQ undo|redo        the strip's undo / redo
///   ink SEQ pinchstep P begin|change|end S  one step of a held pinch about the pane's centre (nothing commits until end)
///   ink SEQ probe start|stop|now  the web's blank-page probe (frames with a page on screen and no painted bitmap)
///   ink SEQ pixwatch start|stop P  per frame, teal (pages) and magenta (seeded ink) pixels in the pane's snapshot
///   ink SEQ kb               the keyboard strip sent to the web, its --kb and the bottom overlays (window pt)
///   ink SEQ focus SEL|none   focuses (or blurs) a web element
///   ink SEQ pencil on|off    the Pencil sensor's events: a touch-down, or idle
enum MarkerLayout {
    /// Teal boxes on every page of the marker test PDF (scripts/make_marker_pdf.py), page pt, top-left origin.
    static let boxes: [CGRect] = (0..<6).map { k in CGRect(x: 72 + CGFloat(k % 2) * 260, y: 110 + CGFloat(k) * 105, width: 90, height: 22) }
    /// The seeded stroke under a box: 6 pt below it, 120 pt long. Model offset box centre → stroke centre = (15, 17).
    static func stroke(under b: CGRect) -> (CGPoint, CGPoint) { (CGPoint(x: b.minX, y: b.maxY + 6), CGPoint(x: b.minX + 120, y: b.maxY + 6)) }
}

extension ShellViewController: UITextFieldDelegate {
    func setUpDebug() {
        for (v, id) in [(debugLabel, "debugStatus"), (inkStatus, "inkStatus")] {
            v.accessibilityIdentifier = id
            v.font = .monospacedSystemFont(ofSize: 7, weight: .regular)
            v.textColor = .darkGray
            v.numberOfLines = 1
            v.alpha = 0.6
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        dbgField.accessibilityIdentifier = "dbgCmd"
        dbgField.placeholder = "cmd"
        dbgField.font = .systemFont(ofSize: 9)
        dbgField.borderStyle = .line
        dbgField.backgroundColor = UIColor.white.withAlphaComponent(0.85)
        dbgField.autocorrectionType = .no
        dbgField.autocapitalizationType = .none
        dbgField.spellCheckingType = .no
        dbgField.delegate = self
        dbgField.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(dbgField)
        NSLayoutConstraint.activate([
            dbgField.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -4),
            dbgField.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -4),
            dbgField.widthAnchor.constraint(equalToConstant: 160),
            dbgField.heightAnchor.constraint(equalToConstant: 22),
            debugLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 4),
            debugLabel.trailingAnchor.constraint(equalTo: dbgField.leadingAnchor, constant: -4),
            debugLabel.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -2),
            inkStatus.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 4),
            inkStatus.trailingAnchor.constraint(equalTo: dbgField.leadingAnchor, constant: -4),
            inkStatus.bottomAnchor.constraint(equalTo: debugLabel.topAnchor, constant: -1),
        ])
        ink.onChange = { [weak self] in self?.updateStatus() }
        NotificationCenter.default.addObserver(forName: Outbox.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.updateStatus() }
        }
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.updateStatus() } }
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        let cmd = textField.text ?? ""
        textField.text = ""
        textField.resignFirstResponder()
        run(cmd)
        return false
    }

    var sortedPanes: [PaneInk] { ink.panes.values.sorted { $0.id < $1.id } }

    /// The keyboard strip the shell sent, what the web did with it, and the bottom overlays (window pt).
    func keyboardInfo(_ done: @escaping ([String: Any]) -> Void) {
        let code = """
        const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; };
        return { kb: getComputedStyle(document.documentElement).getPropertyValue('--kb').trim(), innerHeight,
                 readout: r('[data-readout]'), walk: r('#walk-pill'), back: r('#return-chip'), input: r('#tutor-input'),
                 focused: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : null };
        """
        js(code) { [weak self] v in
            guard let self else { return }
            var o = (v as? [String: Any]) ?? [:]
            for k in ["readout", "walk", "back", "input"] { if let a = o[k] as? [Double] { o[k] = self.r(self.viewportToWindow(a)) } }
            o["nativeBottom"] = Double(self.keyboardBottom)
            let m = self.webView.scrollView
            o["mainOffset"] = [Double(m.contentOffset.x), Double(m.contentOffset.y)]
            o["mainScroll"] = ["enabled": m.isScrollEnabled, "indicator": m.showsVerticalScrollIndicator,
                               "content": [Double(m.contentSize.width), Double(m.contentSize.height)]]
            o["webFrameWin"] = self.r(self.webView.convert(self.webView.bounds, to: nil))
            done(o)
        }
    }

    /// UI tests: the status carries the keyboard state a moment after each change (reading it through the command
    /// field would bring the field's own keyboard up).
    func keyboardMoved() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            self?.keyboardInfo { o in self?.kbStatus = o; self?.updateStatus() }
        }
    }

    func updateStatus() {
        var s: [String: Any] = [
            "loaded": isLoaded, "url": webView?.url?.path ?? "", "pending": outbox.pendingCount, "tool": ink.tool.tool,
            "layoutSeq": ink.layoutSeq, "undo": ink.undoDepth.0, "redo": ink.undoDepth.1,
        ]
        s["keyboard"] = kbStatus
        s["panes"] = sortedPanes.map { p -> [String: Any] in
            ["id": p.id, "scale": Double(p.report.scale), "surfaces": p.report.surfaces.count, "strokes": p.canvas.drawing.strokes.count,
             "nativeScroll": p.scrollView != nil, "assembles": p.assembleCount]
        }
        s["layers"] = layers.all.filter { !$0.isEmpty || $0.downloads > 0 }.sorted { $0.base < $1.base }.map { l -> [String: Any] in
            ["base": l.base, "strokes": l.drawing.strokes.count, "dirty": l.waiting, "downloads": l.downloads]
        }
        let t = jsonString(s)
        debugLabel.text = t
        debugLabel.accessibilityValue = t
    }

    func run(_ cmd: String) {
        let p = cmd.split(separator: " ").map(String.init)
        guard let first = p.first else { return }
        switch first {
        case "key":
            // a key press for the web app (the reader's G V ← → keys, Ctrl+0, Escape), dispatched like a keyboard's
            let k = p.count > 1 ? p[1] : "Escape"
            if p.contains("later") {
                // after the command field's keyboard has gone (it scrolls the web view while it shows)
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in self?.run(p.filter { $0 != "later" }.joined(separator: " ")) }
                return
            }
            js("const t = document.activeElement || document.body; for (const type of ['keydown', 'keyup']) t.dispatchEvent(new KeyboardEvent(type, { key: k, code: k.length === 1 ? (/[0-9]/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k, ctrlKey: ctrl, bubbles: true, cancelable: true })); return true",
               ["k": k, "ctrl": p.contains("ctrl")]) { _ in }
        case "split":
            js("window.lhInk && window.lhInk.split(); return true") { _ in }
        case "nav":
            js("history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); return true", ["p": p.count > 1 ? p[1] : "/"]) { _ in }
        case "ink":
            guard p.count >= 3 else { return }
            let seq = p[1]
            inkCommand(Array(p.dropFirst(2))) { [weak self] r in
                let t = "\(seq)|" + jsonString(r)
                self?.inkStatus.text = t
                self?.inkStatus.accessibilityValue = t
            }
        default:
            break
        }
    }

    func js(_ code: String, _ args: [String: Any] = [:], _ done: @escaping (Any?) -> Void) {
        webView.callAsyncJavaScript(code, arguments: args, in: nil, in: .page) { r in
            switch r {
            case .success(let v): done(v)
            case .failure(let e): done(["error": "\(e)"])
            }
        }
    }

    // MARK: ink commands

    private func findPane(_ s: String?) -> PaneInk? {
        let ps = sortedPanes
        if let s, let i = Int(s) { return i < ps.count ? ps[i] : nil }
        if let s, let p = ps.first(where: { $0.id.hasPrefix(s) }) { return p }
        return ps.first
    }

    func inkCommand(_ p: [String], _ done: @escaping ([String: Any]) -> Void) {
        let arg = { (i: Int) -> String? in p.count > i ? p[i] : nil }
        let after = { (s: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }
        switch p[0] {
        case "dump":
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane", "panes": ink.panes.count]) }
            dump(pane, done)
        case "seed":
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let w = CGFloat(Double(arg(2) ?? "") ?? 4)
            if pane.id.hasPrefix("note:") {
                js("return window.lhInk.dom(id)", ["id": pane.id]) { v in
                    let markers = ((v as? [String: Any])?["note"] as? [String: Any])?["markers"] as? [[String: Any]] ?? []
                    guard let s = pane.report.surfaces.first else { return done(["error": "no note surface"]) }
                    guard let o = pane.origin(s.layer) else { return done(["error": "no note origin"]) }
                    var d = pane.canvas.drawing
                    for m in markers {
                        guard let r = m["rect"] as? [Double], r.count == 4 else { continue }
                        let b = CGRect(x: r[0], y: r[1], width: r[2], height: r[3])
                        let (a, z) = MarkerLayout.stroke(under: b)
                        d.strokes.append(Self.line(from: CGPoint(x: a.x + o.x, y: a.y + o.y), to: CGPoint(x: z.x + o.x, y: z.y + o.y), width: w))
                    }
                    pane.canvas.drawing = d
                    pane.refreshRender()
                    after(0.5) { done(["strokes": pane.canvas.drawing.strokes.count, "markers": markers.count]) }
                }
                return
            }
            var d = pane.canvas.drawing
            for s in pane.report.surfaces {
                guard let o = pane.origin(s.layer) else { continue }
                for b in MarkerLayout.boxes {
                    let (a, z) = MarkerLayout.stroke(under: b)
                    d.strokes.append(Self.line(from: CGPoint(x: a.x + o.x, y: a.y + o.y), to: CGPoint(x: z.x + o.x, y: z.y + o.y), width: w))
                }
            }
            pane.canvas.drawing = d
                    pane.refreshRender()
            after(0.5) { done(["strokes": pane.canvas.drawing.strokes.count, "surfaces": pane.report.surfaces.count]) }
        case "scroll":
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let max = Swift.max(0, pane.report.content.height - pane.report.rect.height)
            let y = arg(2) == "bottom" ? max : Swift.min(Swift.max(0, CGFloat(Double(arg(2) ?? "0") ?? 0)), max)
            if let sv = pane.scrollView {
                sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: y), animated: false)
            } else {
                js("const el = document.querySelector('[data-viewer]') ; if (el) el.scrollTop = y; return true", ["y": Double(y)]) { _ in }
            }
            after(0.8) { done(["offset": [Double(pane.offset.x), Double(pane.offset.y)], "native": pane.scrollView != nil]) }
        case "webscroll":
            // `webscroll P Y`: the page scrolls the reader itself (scrollTop), whatever scroll view the pane follows
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let y = Double(arg(2) ?? "0") ?? 0
            js("const el = document.querySelector('[data-viewer]'); if (!el) return null; el.scrollTop = y; return el.scrollTop", ["y": y]) { v in
                after(0.8) { done(["scrollTop": v ?? NSNull(), "offset": [Double(pane.offset.x), Double(pane.offset.y)], "native": pane.scrollView != nil]) }
            }
        case "trackstart":
            tracker = FrameTracker(panes: Array(ink.panes.values))
            tracker?.start()
            done(["tracking": true])
        case "trackstop":
            let r = tracker?.stop() ?? ["error": "not tracking"]
            tracker = nil
            done(r)
        case "autoscroll":
            guard let pane = findPane(arg(1)), let sv = pane.scrollView else { return done(["error": "no native scroll view"]) }
            let v = CGFloat(Double(arg(2) ?? "3000") ?? 3000), secs = Double(arg(3) ?? "1.5") ?? 1.5
            let t = FrameTracker(panes: [pane])
            t.drive = (sv, v, Swift.max(0, sv.contentSize.height - sv.bounds.height))
            t.start()
            after(secs) { done(t.stop()) }
        case "pinch":
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let scale = Double(arg(2) ?? "2") ?? 2
            let c = CGPoint(x: pane.report.rect.midX, y: pane.report.rect.midY)
            let e = { (phase: String, s: Double) in self.bridge.emit("ink_pinch", ["scroller": pane.id, "phase": phase, "scale": s, "x": Double(c.x), "y": Double(c.y)]) }
            e("begin", 1)
            let steps = 8
            for i in 1...steps { after(Double(i) * 0.05) { e("change", 1 + (scale - 1) * Double(i) / Double(steps)) } }
            after(Double(steps + 1) * 0.05) { e("end", scale) }
            after(2.0) { done(["scale": Double(pane.report.scale)]) }
        case "pinchstep":
            // one step of a held pinch about the pane's centre: `pinchstep 0 begin`, `… change 0.6`, `… end 0.6`
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let phase = arg(2) ?? "change", scale = Double(arg(3) ?? "1") ?? 1
            let c = CGPoint(x: pane.report.rect.midX, y: pane.report.rect.midY)
            bridge.emit("ink_pinch", ["scroller": pane.id, "phase": phase, "scale": scale, "x": Double(c.x), "y": Double(c.y)])
            after(phase == "end" ? 0.05 : 0.4) { done(["scale": Double(pane.report.scale), "shift": [Double(pane.shift.x), Double(pane.shift.y)], "k": Double(pane.gestureScale)]) }
        case "pixwatch":
            // per frame, what the pane shows (a window snapshot): teal (marker boxes) and magenta (seeded ink) pixels
            guard let pane = findPane(arg(2)) else { return done(["error": "no pane"]) }
            if arg(1) == "stop" {
                let r = pixelWatch?.stop() ?? ["error": "not watching"]
                pixelWatch = nil
                return done(r)
            }
            pixelWatch?.stop()
            let rect = pane.container.convert(pane.container.bounds, to: nil)
            pixelWatch = PixelWatch(window: view.window, rect: CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: max(0, rect.height - 40)))
            pixelWatch?.start()
            done(["watching": true])
        case "trace":
            // `trace P SINCE`: the pane's events since SINCE (seconds since 1970) and its state now
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let since = Double(arg(2) ?? "0") ?? 0
            done(["now": Date().timeIntervalSince1970, "scale": Double(pane.report.scale), "asm": Double(pane.asm.scale),
                  "canvasZoom": Double(pane.canvas.zoomScale), "k": Double(pane.gestureScale), "shift": [Double(pane.shift.x), Double(pane.shift.y)],
                  "pending": pane.hasPending, "drawing": pane.isDrawing, "stray": pane.strayCanvasStrokes, "earlyApplies": pane.earlyApplies, "scrollViewChanges": pane.scrollViewChanges,"canvasStrokes": pane.canvas.drawing.strokes.count,
                  "events": pane.trace.filter { $0.0 >= since }.map { [String(format: "%.3f", $0.0), $0.1] }])
        case "kb":
            keyboardInfo(done)
        case "focus":
            // focuses a web element (`focus #tutor-input`), as a tap would; `focus none` blurs
            let sel = arg(1) ?? "none"
            js("if (s === 'none') { document.activeElement && document.activeElement.blur(); return true } const e = document.querySelector(s); if (!e) return false; e.focus(); return document.activeElement === e", ["s": sel]) { v in
                after(1.2) { done(["focused": v ?? NSNull()]) }
            }
        case "pencil":
            // the Pencil sensor's two events (the simulator has no Pencil): `pencil on` = a touch-down, `pencil off` = idle
            if arg(1) == "off" { ink.pencilIdle() } else { ink.pencilSeen() }
            after(0.5) { done(["pencilActive": self.ink.pencilActive]) }
        case "probe":
            // the web's blank-page probe (lib/probe): `probe start`, `probe stop`, `probe now`
            let f = arg(1) == "stop" ? "stop()" : arg(1) == "now" ? "blankPages()" : "start()"
            js("return window.lhProbe ? window.lhProbe.\(f) : {error: 'no probe'}") { v in done((v as? [String: Any]) ?? ["result": v ?? NSNull()]) }
        case "tool":
            let name = arg(1) ?? "pen"
            ink.setTool(["tool": name])
            bridge.emit("ink_tool_changed", ["tool": name])
            after(0.3) {
                done(["tool": self.ink.tool.tool, "lasso": self.ink.panes.values.map(\.lassoOwns),
                      "recognizerEnabled": self.ink.panes.values.map(\.drawingRecognizer.isEnabled)])
            }
        case "move":
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            let i = Int(arg(2) ?? "0") ?? 0
            let dx = CGFloat(Double(arg(3) ?? "0") ?? 0), dy = CGFloat(Double(arg(4) ?? "0") ?? 0)
            var d = pane.canvas.drawing
            guard i < d.strokes.count else { return done(["error": "no stroke \(i)"]) }
            d.strokes[i].transform = d.strokes[i].transform.concatenating(CGAffineTransform(translationX: dx, y: dy))
            pane.canvas.drawing = d
                    pane.refreshRender()
            after(0.3) { done(["moved": i]) }
        case "clear":
            // through the layers (an empty canvas drawing with the pen is refused: the pen never removes ink)
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            for l in pane.currentLayers() where !l.isEmpty { l.set(PKDrawing(), from: nil) }
            pane.assemble()
            after(0.3) { done(["strokes": pane.canvas.drawing.strokes.count]) }
        case "wipe":
            // the canvas's drawing replaced by an empty one, as PencilKit does when it ends a stroke it lost track of
            // on a drawing held from before the last assembly; the split decides what the layers keep
            guard let pane = findPane(arg(1)) else { return done(["error": "no pane"]) }
            pane.canvas.drawing = PKDrawing()
            after(0.5) { done(["canvasStrokes": pane.canvas.drawing.strokes.count, "refused": pane.refusedSplits]) }
        case "undo", "redo":
            ink.undo(p[0])
            after(0.3) { done(["undo": self.ink.undoDepth.0, "redo": self.ink.undoDepth.1]) }
        case "flush":
            let all = layers.all.filter { $0.waiting || !$0.isEmpty }
            let group = DispatchGroup()
            let stores = all.map(\.store)
            for l in all { group.enter(); l.flush { group.leave() } }
            group.notify(queue: .main) {
                DispatchQueue.global().async {
                    for s in stores { s.flush() }
                    DispatchQueue.main.async {
                        done(["layers": all.map { l -> [String: Any] in
                            var r: [String: Any] = ["base": l.base, "strokes": l.drawing.strokes.count, "pngStale": l.store.pngIsStale(0)]
                            if let img = UIImage(contentsOfFile: l.store.pngURL(0).path)?.cgImage { r["pngPx"] = [img.width, img.height] }
                            return r
                        }])
                    }
                }
            }
        default:
            done(["error": "unknown command \(p[0])"])
        }
    }

    static func line(from a: CGPoint, to b: CGPoint, width w: CGFloat) -> PKStroke {
        let n = max(2, Int(hypot(b.x - a.x, b.y - a.y) / 4))
        let pts = (0...n).map { i -> PKStrokePoint in
            let t = CGFloat(i) / CGFloat(n)
            return PKStrokePoint(location: CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), timeOffset: Double(i) * 0.008,
                                 size: CGSize(width: w, height: w), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        return PKStroke(ink: PKInk(.pen, color: UIColor(red: 1, green: 0, blue: 1, alpha: 1)), path: PKStrokePath(controlPoints: pts, creationDate: Date()))
    }

    func r(_ v: CGRect) -> [Double] {
        v.isNull ? [] : [v.minX, v.minY, v.width, v.height].map { $0.isFinite ? (Double($0) * 100).rounded() / 100 : -1 }
    }

    /// Viewport px (the DOM) → window pt.
    func viewportToWindow(_ a: [Double]) -> CGRect {
        guard a.count == 4 else { return .null }
        let main = webView.scrollView.contentOffset
        return webView.convert(CGRect(x: a[0] - main.x, y: a[1] - main.y, width: a[2], height: a[3]), to: nil)
    }

    private func dump(_ pane: PaneInk, _ done: @escaping ([String: Any]) -> Void) {
        js("return window.lhInk.dom(id)", ["id": pane.id]) { [weak self] v in
            guard let self else { return }
            let dom = v as? [String: Any] ?? [:]
            var d: [String: Any] = ["id": pane.id, "scale": Double(pane.report.scale), "canvasZoom": Double(pane.canvas.zoomScale),
                                    "offset": [Double(pane.offset.x), Double(pane.offset.y)],
                                    "canvasOffset": [Double(pane.canvas.contentOffset.x), Double(pane.canvas.contentOffset.y)],
                                    "nativeScroll": pane.scrollView != nil, "frameWin": r(pane.container.convert(pane.container.bounds, to: nil)),
                                    "webFrameWin": r(webView.convert(webView.bounds, to: nil)), "tool": ink.tool.tool,
                                    "drawingPolicy": pane.canvas.drawingPolicy == .pencilOnly ? "pencilOnly" : "anyInput",
                                    "recognizerOn": pane.drawingRecognizer.view === pane.canvas ? "canvas" : (pane.drawingRecognizer.view === view ? "host" : "none"),
                                    "recognizerTypes": pane.drawingRecognizer.allowedTouchTypes.map(\.intValue),
                                    "tapTypes": ink.pencilTap.allowedTouchTypes.map(\.intValue), "selectTypes": ink.pencilSelect.allowedTouchTypes.map(\.intValue),
                                    "pinchTypes": ink.pinch.allowedTouchTypes.map(\.intValue),
                                    "pencilFiltered": ink.pencilFilteredCount, "scribbleOff": ink.scribbleOff, "lasso": pane.lassoOwns,
                                    "syncCount": pane.syncCount, "assembles": pane.assembleCount, "rescales": pane.rescaleCount, "lastApplyDelay": pane.lastApplyDelay,
                                    "shift": [Double(pane.shift.x), Double(pane.shift.y)], "gestureScale": Double(pane.gestureScale),
                                    "occluders": ink.occluders.count, "recognizerEnabled": pane.drawingRecognizer.isEnabled, "recognizerState": pane.drawingRecognizer.state.rawValue, "refusedSplits": pane.refusedSplits, "stuckReleases": pane.stuckReleases, "occluderRects": ink.occluders.map { self.r($0) }]
            // the DOM's pages and note in window pt, next to where the ink canvas puts the same layer rects
            var pages: [[String: Any]] = []
            for pg in dom["pages"] as? [[String: Any]] ?? [] {
                guard let n = pg["n"] as? Int, let rect = pg["rect"] as? [Double] else { continue }
                let layer = (pane.report.surfaces.first?.layer as NSString?)?.deletingLastPathComponent ?? ""
                let base = layer + "/" + String(format: "%04d", n)
                let domWin = viewportToWindow(rect)
                var e: [String: Any] = ["n": n, "layer": base, "domWin": r(domWin)]
                if let s = pane.report.surfaces.first(where: { $0.layer == base }) {
                    let size = CGSize(width: s.rect.width / pane.report.scale, height: s.rect.height / pane.report.scale)
                    let cw = pane.canvasToWindow(base, CGRect(origin: .zero, size: size))
                    e["canvasWin"] = r(cw)
                    e["size"] = [Double(size.width), Double(size.height)]
                    e["drift"] = Double(max(abs(cw.minX - domWin.minX), abs(cw.minY - domWin.minY), abs(cw.maxX - domWin.maxX), abs(cw.maxY - domWin.maxY)))
                }
                pages.append(e)
            }
            d["pages"] = pages
            d["layout"] = (dom["layout"] as? [[String: Any]] ?? []).compactMap { p -> [String: Any]? in
                guard let n = p["n"] as? Int, let rect = p["rect"] as? [Double] else { return nil }
                return ["n": n, "win": self.r(self.viewportToWindow(rect))]
            }
            if let note = dom["note"] as? [String: Any], let rect = note["rect"] as? [Double], let s = pane.report.surfaces.first {
                let domWin = viewportToWindow(rect)
                let z = pane.report.scale
                let cw = pane.canvasToWindow(s.layer, CGRect(x: 0, y: 0, width: s.rect.width / z, height: s.rect.height / z))
                d["note"] = ["layer": s.layer, "domWin": r(domWin), "canvasWin": r(cw), "zoom": note["zoom"] ?? 0, "markers": note["markers"] ?? [],
                             "drift": Double(max(abs(cw.minX - domWin.minX), abs(cw.minY - domWin.minY), abs(cw.width - domWin.width)))] as [String: Any]
            }
            // strokes per layer, in layer coordinates: path points (transform applied) grown by half the widest point
            var strokes: [String: [[Double]]] = [:]
            for s in pane.report.surfaces {
                guard let l = layers.existing(pane.report.project, s.layer), !l.isEmpty else { continue }
                strokes[s.layer] = l.drawing.strokes.map { st in
                    var b = CGRect.null
                    var w: CGFloat = 0
                    for pt in st.path {
                        b = b.union(CGRect(origin: pt.location.applying(st.transform), size: .zero))
                        w = max(w, pt.size.width)
                    }
                    return self.r(b.insetBy(dx: -w / 2, dy: -w / 2))
                }
            }
            d["strokes"] = strokes
            d["canvasStrokes"] = pane.canvas.drawing.strokes.count
            d["pending"] = outbox.pendingCount
            done(d)
        }
    }
}

/// Samples every frame: where the page layer is (the native scroll view's presentation offset) vs where the ink is
/// (the canvas's presentation offset). Optionally drives the scroll view at a constant speed.
@MainActor
final class FrameTracker: NSObject {
    let panes: [PaneInk]
    var drive: (UIScrollView, CGFloat, CGFloat)?
    private var link: CADisplayLink?
    private var frames = 0, moving = 0
    private var maxDiff: CGFloat = 0
    private var last: [ObjectIdentifier: CGPoint] = [:]
    private var t0: CFTimeInterval = 0
    private var y0: CGFloat = 0
    private var maxSpeed: CGFloat = 0
    private var lastT: CFTimeInterval = 0

    init(panes: [PaneInk]) { self.panes = panes }

    func start() {
        let l = CADisplayLink(target: self, selector: #selector(step(_:)))
        l.add(to: .main, forMode: .common)
        link = l
        if let d = drive { y0 = d.0.contentOffset.y }
    }

    @objc private func step(_ l: CADisplayLink) {
        if t0 == 0 { t0 = l.timestamp }
        if let d = drive {
            let (sv, v, maxY) = d
            let y = min(maxY, y0 + v * CGFloat(l.timestamp - t0))
            sv.contentOffset = CGPoint(x: sv.contentOffset.x, y: y)
        }
        for p in panes {
            guard let sv = p.scrollView else { continue }
            let a = sv.layer.presentation()?.bounds.origin ?? sv.bounds.origin
            let b = p.canvas.layer.presentation()?.bounds.origin ?? p.canvas.bounds.origin
            frames += 1
            if let prev = last[ObjectIdentifier(p)], prev != a {
                moving += 1
                let dt = l.timestamp - lastT
                if dt > 0 { maxSpeed = max(maxSpeed, abs(a.y - prev.y) / CGFloat(dt)) }
            }
            last[ObjectIdentifier(p)] = a
            maxDiff = max(maxDiff, hypot(a.x - b.x, a.y - b.y))
        }
        lastT = l.timestamp
    }

    func stop() -> [String: Any] {
        link?.invalidate()
        link = nil
        return ["frames": frames, "moving": moving, "maxDiff": Double(maxDiff), "maxSpeed": Double(maxSpeed)]
    }
}

/// Samples what a rect of the window shows on every display frame (a snapshot of what was last on screen, 1 px per
/// pt): the teal pixels of the marker boxes and the magenta pixels of the seeded ink. A frame where the pages blank
/// loses its teal; a frame where the ink is gone loses its magenta while the teal stays.
@MainActor
final class PixelWatch: NSObject {
    weak var window: UIWindow?
    let rect: CGRect
    private var link: CADisplayLink?
    private var t0: CFTimeInterval = 0
    private var samples: [(t: Double, teal: Int, magenta: Int)] = []

    init(window: UIWindow?, rect: CGRect) {
        self.window = window
        self.rect = rect
    }

    func start() {
        let l = CADisplayLink(target: self, selector: #selector(step(_:)))
        l.add(to: .main, forMode: .common)
        link = l
    }

    @objc private func step(_ l: CADisplayLink) {
        guard let window, rect.width >= 1, rect.height >= 1 else { return }
        if t0 == 0 { t0 = l.timestamp }
        let w = Int(rect.width), h = Int(rect.height)
        var buf = [UInt8](repeating: 0, count: w * h * 4)
        let ok: Bool = buf.withUnsafeMutableBytes { p in
            guard let ctx = CGContext(data: p.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            ctx.translateBy(x: 0, y: CGFloat(h))
            ctx.scaleBy(x: 1, y: -1)
            UIGraphicsPushContext(ctx)
            window.drawHierarchy(in: CGRect(x: -rect.minX, y: -rect.minY, width: window.bounds.width, height: window.bounds.height), afterScreenUpdates: false)
            UIGraphicsPopContext()
            return true
        }
        guard ok else { return }
        var teal = 0, magenta = 0
        var i = 0
        while i < buf.count {
            let r = Int(buf[i]), g = Int(buf[i + 1]), b = Int(buf[i + 2])
            if r < 90 && g > 100 && b > 100 && abs(g - b) < 40 { teal += 1 } else if r > 190 && b > 190 && g < r - 50 { magenta += 1 }
            i += 4
        }
        samples.append((t: l.timestamp - t0, teal: teal, magenta: magenta))
    }

    /// Per frame: teal and magenta counts; the frames whose magenta-to-teal ratio fell under half the median (ink
    /// gone) or whose teal fell under half the median (pages gone).
    func stop() -> [String: Any] {
        link?.invalidate()
        link = nil
        let ratios = samples.filter { $0.teal > 0 }.map { Double($0.magenta) / Double($0.teal) }.sorted()
        let tealMed = samples.map(\.teal).sorted().dropFirst(samples.count / 2).first ?? 0
        let rMed = ratios.isEmpty ? 0 : ratios[ratios.count / 2]
        let inkGone = samples.filter { $0.teal > tealMed / 4 && Double($0.magenta) < Double($0.teal) * rMed * 0.5 }
        let pagesGone = samples.filter { $0.teal < tealMed / 2 }
        return ["frames": samples.count, "tealMedian": tealMed, "ratioMedian": rMed,
                "inkGoneFrames": inkGone.count, "pagesGoneFrames": pagesGone.count,
                "inkGoneAt": inkGone.prefix(12).map { [($0.t * 1000).rounded(), Double($0.teal), Double($0.magenta)] },
                "pagesGoneAt": pagesGone.prefix(12).map { [($0.t * 1000).rounded(), Double($0.teal), Double($0.magenta)] },
                "series": samples.enumerated().filter { $0.offset % max(1, samples.count / 60) == 0 }.map { [($0.element.t * 1000).rounded(), Double($0.element.teal), Double($0.element.magenta)] }]
    }
}
