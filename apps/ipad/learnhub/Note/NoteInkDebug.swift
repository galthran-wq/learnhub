import PencilKit
import UIKit
import WebKit

/// UI-test hooks for the note ink layer (`-uiTest` only), typed into the workspace's `dbgCmd` field as
/// `ink <seq> <command> [args]`; the result is published as `<seq>|<json>` on the `inkStatus` label.
/// Coordinates are note pt. The markers come from the web panel test double (`window.stubNote`).
///
///   dump                 geometry of both layers, strokes, markers, input state, files
///   seed [W]             a magenta stroke under every marker (y = marker bottom + 5), as in spike S8
///   scroll Y|bottom      note y at the top of the view
///   zoom F [X Y]         F x the fit zoom, centred on note point (X, Y) (default: the view centre)
///   insert N             N paragraphs at the top of the note (text above the ink)
///   move I DX DY         translate stroke I (the model change a lasso drag makes)
///   tool pen|lasso       the canvas's tool (the palette is hidden in UI tests)
///   clear                remove every stroke
///   flush                queue the upload now and wait for the PNG; returns the local files and the sidecar
extension NoteInkLayer {
    func debug(_ p: [String], _ done: @escaping ([String: Any]) -> Void) {
        guard let cmd = p.first else { return done(["error": "no command"]) }
        let arg = { (i: Int) -> String? in p.count > i ? p[i] : nil }
        let after = { (s: Double, f: @escaping () -> Void) in DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }
        switch cmd {
        case "dump":
            measure { m in done(self.dump(m)) }
        case "seed":
            let w = CGFloat(Double(arg(1) ?? "") ?? 4)
            measure { m in
                let markers = m["markers"] as? [[String: Any]] ?? []
                var d = self.canvas.drawing
                for mk in markers {
                    guard let r = mk["rect"] as? [Double], r.count == 4 else { continue }
                    let y = r[1] + r[3] + 5
                    d.strokes.append(Self.line(from: CGPoint(x: r[0], y: y), to: CGPoint(x: r[0] + r[2] + 30, y: y), width: w))
                }
                self.canvas.drawing = d
                after(0.5) { done(["strokes": self.canvas.drawing.strokes.count, "markers": markers.count]) }
            }
        case "scroll":
            guard let sv = webView?.scrollView else { return done(["error": "no web view"]) }
            let maxY = max(0, sv.contentSize.height - sv.bounds.height)
            let y = arg(1) == "bottom" ? maxY : min(max(CGFloat(Double(arg(1) ?? "0") ?? 0) * sv.zoomScale, 0), maxY)
            sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: y), animated: false)
            after(0.8) { done(self.geometry()) }
        case "zoom":
            guard let sv = webView?.scrollView else { return done(["error": "no web view"]) }
            let f = CGFloat(Double(arg(1) ?? "1") ?? 1)
            let b = sv.bounds.size
            var center = NoteGeometry(zoom: sv.zoomScale, contentOffset: sv.contentOffset).notePoint(CGPoint(x: b.width / 2, y: b.height / 2))
            if let x = arg(2).flatMap(Double.init), let y = arg(3).flatMap(Double.init) { center = CGPoint(x: x, y: y) }
            sv.setZoomScale(min(max(fitZoom * f, sv.minimumZoomScale), sv.maximumZoomScale), animated: false)
            var o = NoteGeometry.offset(showing: center, at: CGPoint(x: b.width / 2, y: b.height / 2), zoom: sv.zoomScale)
            o.x = min(max(o.x, 0), max(0, sv.contentSize.width - b.width))
            o.y = min(max(o.y, 0), max(0, sv.contentSize.height - b.height))
            sv.setContentOffset(o, animated: false)
            after(1.5) { done(self.geometry()) }   // WebKit re-renders its tiles at the new scale
        case "insert":
            js("return window.stubNote ? window.stubNote.insertAbove(n) : null", ["n": Int(arg(1) ?? "5") ?? 5]) { v in
                after(0.8) { var g = self.geometry(); g["measure"] = v ?? NSNull(); done(g) }
            }
        case "move":
            let i = Int(arg(1) ?? "0") ?? 0
            let dx = CGFloat(Double(arg(2) ?? "0") ?? 0), dy = CGFloat(Double(arg(3) ?? "0") ?? 0)
            var d = canvas.drawing
            guard i < d.strokes.count else { return done(["error": "no stroke \(i)"]) }
            d.strokes[i].transform = d.strokes[i].transform.concatenating(CGAffineTransform(translationX: dx, y: dy))
            canvas.drawing = d
            after(0.3) { done(["moved": i]) }
        case "tool":
            if arg(1) == "lasso" { canvas.tool = PKLassoTool() } else { canvas.tool = PKInkingTool(.pen, color: .black, width: 3) }
            toolChanged()
            done(["tool": arg(1) ?? "pen", "lasso": lassoActive, "recognizerOn": recognizerHost])
        case "clear":
            canvas.drawing = PKDrawing()
            done(["strokes": 0])
        case "flush":
            flush { [store] in
                DispatchQueue.global().async {
                    store.flush()
                    DispatchQueue.main.async { done(self.files()) }
                }
            }
        default:
            done(["error": "unknown command \(cmd)"])
        }
    }

    func js(_ code: String, _ args: [String: Any] = [:], _ done: @escaping (Any?) -> Void) {
        guard let webView else { return done(nil) }
        webView.callAsyncJavaScript(code, arguments: args, in: nil, in: .page) { r in
            switch r {
            case .success(let v): done(v)
            case .failure(let e): done(["error": "\(e)"])
            }
        }
    }

    func measure(_ done: @escaping ([String: Any]) -> Void) {
        js("""
        if (window.stubNote) return window.stubNote.measure();
        const n = document.getElementById("note"); if (!n) return null;
        const r = n.getBoundingClientRect();
        return { markers: [], height: r.height, noteOrigin: [r.left + scrollX, r.top + scrollY], innerWidth };
        """) { v in done(v as? [String: Any] ?? [:]) }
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

    private func r(_ v: CGRect) -> [Double] {
        v.isNull ? [] : [v.minX, v.minY, v.width, v.height].map { $0.isFinite ? (Double($0) * 100).rounded() / 100 : -1 }
    }
    private func pt(_ p: CGPoint) -> [Double] { [Double(p.x), Double(p.y)].map { ($0 * 100).rounded() / 100 } }
    private func sz(_ s: CGSize) -> [Double] { [Double(s.width), Double(s.height)].map { ($0 * 100).rounded() / 100 } }

    var recognizerHost: String {
        let v = canvas.drawingGestureRecognizer.view
        return v === canvas ? "canvas" : (v === panel?.view ? "panel" : "none")
    }

    func geometry(noteHeight: CGFloat = 0) -> [String: Any] {
        guard let webView else { return [:] }
        let sv = webView.scrollView
        let h = max(noteHeight, sv.contentSize.height / max(sv.zoomScale, 0.01), 1)
        let note = CGRect(x: 0, y: 0, width: NoteGeometry.columnWidth, height: h)
        return [
            "zoom": Double(sv.zoomScale), "fit": Double(fitZoom),
            "contentOffset": pt(sv.contentOffset), "contentSize": sz(sv.contentSize),
            "canvas": ["zoom": Double(canvas.zoomScale), "contentOffset": pt(canvas.contentOffset), "contentSize": sz(canvas.contentSize),
                       "frame": r(canvas.frame)] as [String: Any],
            "noteFrameWin": r(webToWindow(note)),
            "noteFrameWinCanvas": r(canvasToWindow(note)),
            "modelDrift": Double(modelDrift(height: h)),
            "webFrameWin": r(webView.convert(webView.bounds, to: nil)),
            "windowSize": [Double(webView.window?.bounds.width ?? 0), Double(webView.window?.bounds.height ?? 0)],
            "syncCount": syncCount,
        ]
    }

    private func dump(_ measure: [String: Any]) -> [String: Any] {
        let strokes: [[String: Any]] = canvas.drawing.strokes.map { s -> [String: Any] in
            // model bounds as in S1/S6/S8: path points (stroke transform applied) grown by half the widest point
            var b = CGRect.null
            var w: CGFloat = 0
            for p in s.path {
                b = b.union(CGRect(origin: p.location.applying(s.transform), size: .zero))
                w = max(w, p.size.width)
            }
            return ["path": r(b), "model": r(b.insetBy(dx: -w / 2, dy: -w / 2)), "points": s.path.count]
        }
        var d = geometry(noteHeight: CGFloat((measure["height"] as? Double) ?? 0))
        d["path"] = notePath
        d["measure"] = measure
        d["strokes"] = strokes
        d["mode"] = mode.rawValue
        d["drawingPolicy"] = canvas.drawingPolicy == .pencilOnly ? "pencilOnly" : "anyInput"
        d["recognizer"] = recognizerHost
        d["recognizerEnabled"] = canvas.drawingGestureRecognizer.isEnabled
        d["lasso"] = lassoActive
        d["pencilFiltered"] = pencilFilteredCount
        d["scribbleOff"] = scribbleOff
        d["webPanEnabled"] = webView?.scrollView.panGestureRecognizer.isEnabled ?? false
        d["serverSha"] = serverSha.map { $0 as Any } ?? NSNull()
        d["dirty"] = dirty
        d["inkExtentSent"] = Double(inkExtentSent)
        d["downloads"] = downloads
        d["files"] = localFiles()
        return d
    }

    func localFiles() -> [String] {
        let fm = FileManager.default
        let names = (try? fm.contentsOfDirectory(atPath: store.dir.path)) ?? []
        let slug = store.layer ?? ""
        return names.filter { $0.hasPrefix(slug + ".") }.sorted()
    }

    private func files() -> [String: Any] {
        var res: [String: Any] = ["files": localFiles()]
        if let img = UIImage(contentsOfFile: store.pngURL(0).path)?.cgImage { res["pngPx"] = [img.width, img.height] }
        if let data = FileManager.default.contents(atPath: store.jsonURL(0).path), let j = try? JSONSerialization.jsonObject(with: data) { res["inkJson"] = j }
        res["pngStale"] = store.pngIsStale(0)
        return res
    }

    /// Summary for the workspace's debug status.
    var status: [String: Any] {
        ["path": notePath, "strokes": canvas.drawing.strokes.count, "mode": mode.rawValue, "lasso": lassoActive,
         "serverSha": serverSha ?? "", "dirty": dirty, "recognizer": recognizerHost, "downloads": downloads]
    }
}
