import PencilKit
import UIKit

/// Test hooks for the S8 note screen (-uiTestDebug), same protocol as S1/S6: type "<seq> <command> [args]" +
/// return into `dbgCmd`; the result appears as "<seq>|<json>" in `dbgOut`.
///
/// Commands (coordinates are note pt):
///   dump                     geometry of both layers, strokes, DOM measurement, files, tracking results
///   input any|pencil         any: every touch draws (web pan/pinch off); pencil: device policy
///   tool pen W #RRGGBB | tool lasso
///   lassoint on|off          canvas takes touches itself while the lasso tool is active
///   seed [W]                 synthetic magenta strokes under every marker (y = marker bottom + 5)
///   move I DX DY             translate stroke I (the model change a lasso drag makes)
///   clear                    remove all strokes
///   scroll Y|bottom          note y at the top of the view (no animation)
///   zoom Z [x y]             Z x fit, centred on note point (x, y); waits for WebKit to settle
///   width W|full             constrain the note view's width (narrower iPad / Split View)
///   insert N                 insert N paragraphs at the top of the note (text above existing ink)
///   autoscroll SPEED SECS    constant-speed scroll down and back up (CADisplayLink), with tracking; returns at once
///   track start|stop         per-frame drift tracking (during finger flicks)
///   focus end                caret at the end of the note
///   flush                    save note JSON + ink now, wait for the PNG; returns files and the sidecar
final class NoteDebug: NSObject, UITextFieldDelegate {
    weak var c: NoteInkViewController?
    let field = UITextField()
    let out = UILabel()
    private let stack: UIStackView
    var bottomAnchor: NSLayoutYAxisAnchor { stack.bottomAnchor }

    init(controller: NoteInkViewController) {
        c = controller
        stack = UIStackView(arrangedSubviews: [field, out])
        super.init()
        field.accessibilityIdentifier = "dbgCmd"
        field.placeholder = "debug cmd"
        field.borderStyle = .roundedRect
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
        field.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        field.delegate = self
        out.accessibilityIdentifier = "dbgOut"
        out.font = .monospacedSystemFont(ofSize: 9, weight: .regular)
        out.text = "-"
        stack.axis = .horizontal
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        let v = controller.view!
        v.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: v.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: v.safeAreaLayoutGuide.trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: v.safeAreaLayoutGuide.topAnchor, constant: 4),
            stack.heightAnchor.constraint(equalToConstant: 30),
            field.widthAnchor.constraint(equalToConstant: 260),
            out.widthAnchor.constraint(equalToConstant: 400),
        ])
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        let text = textField.text ?? ""
        textField.text = ""
        textField.resignFirstResponder()
        var parts = text.split(separator: " ").map(String.init)
        var seq = "0"
        if let f = parts.first, Int(f) != nil { seq = f; parts.removeFirst() }
        run(parts) { [weak self] result in self?.publish(seq: seq, result) }
        return false
    }

    /// JSONSerialization raises (uncatchable) on NaN/inf: replace them, recursively.
    static func clean(_ v: Any) -> Any {
        switch v {
        case let d as [String: Any]: return d.mapValues(clean)
        case let a as [Any]: return a.map(clean)
        case let x as Double: return x.isFinite ? x : -1
        case let x as CGFloat: return x.isFinite ? Double(x) : -1
        case let x as Float: return x.isFinite ? Double(x) : -1
        default: return v
        }
    }

    static func badPaths(_ v: Any, _ path: String) -> [String] {
        switch v {
        case let d as [String: Any]:
            return d.flatMap { badPaths($0.value, path + "." + $0.key) }
        case let a as [Any]:
            return a.enumerated().flatMap { badPaths($0.element, path + "[\($0.offset)]") }
        case let n as NSNumber:
            return n.doubleValue.isFinite ? [] : [path + ":nonfinite"]
        case is String, is NSNull:
            return []
        default:
            return [path + ":" + String(describing: type(of: v))]
        }
    }

    private func publish(seq: String, _ obj: Any) {
        var o = Self.clean(obj)
        if !JSONSerialization.isValidJSONObject(o) {
            o = ["error": "json: " + Self.badPaths(o, "").prefix(8).joined(separator: ", ")]
        }
        let data = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{\"error\":\"json\"}".utf8)
        let s = "\(seq)|" + String(decoding: data, as: UTF8.self)
        out.text = s
        out.accessibilityLabel = s
    }

    private func after(_ s: Double, _ f: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f) }

    private func run(_ p: [String], _ done: @escaping (Any) -> Void) {
        guard let c, let cmd = p.first else { return done(["error": "no command"]) }
        let arg = { (i: Int) -> String? in p.count > i ? p[i] : nil }
        switch cmd {
        case "dump":
            c.measure { m in done(self.dump(m)) }
        case "input":
            c.applyInputPolicy(any: arg(1) == "any")
            done(["inputAny": c.inputAny])
        case "tool":
            if arg(1) == "lasso" {
                c.canvas.tool = PKLassoTool()
            } else {
                let w = CGFloat(Double(arg(2) ?? "") ?? 3)
                c.canvas.tool = PKInkingTool(.pen, color: UIColor(hex: arg(3) ?? "#000000"), width: w)
            }
            c.toolChanged()
            done(["tool": arg(1) ?? "pen", "canvasInteractive": c.canvas.isUserInteractionEnabled] as [String: Any])
        case "lassoint":
            c.lassoInteractive = arg(1) == "on"
            c.toolChanged()
            done(["lassoInteractive": c.lassoInteractive, "canvasInteractive": c.canvas.isUserInteractionEnabled])
        case "seed":
            let w = CGFloat(Double(arg(1) ?? "") ?? 4)
            c.measure { m in
                let markers = m["markers"] as? [[String: Any]] ?? []
                var d = c.canvas.drawing
                for mk in markers {
                    guard let r = mk["rect"] as? [Double], r.count == 4 else { continue }
                    let y = CGFloat(r[1] + r[3] + 5)
                    d.strokes.append(Self.line(from: CGPoint(x: r[0], y: Double(y)), to: CGPoint(x: r[0] + r[2] + 30, y: Double(y)), width: w))
                }
                c.canvas.drawing = d
                self.after(0.4) { done(["strokes": c.canvas.drawing.strokes.count, "markers": markers.count]) }
            }
        case "move":
            // What a lasso drag does to the model: the selected stroke's transform gets a translation.
            let i = Int(arg(1) ?? "0") ?? 0
            let dx = CGFloat(Double(arg(2) ?? "0") ?? 0), dy = CGFloat(Double(arg(3) ?? "0") ?? 0)
            var d = c.canvas.drawing
            guard i < d.strokes.count else { return done(["error": "no stroke \(i)"]) }
            d.strokes[i].transform = d.strokes[i].transform.concatenating(CGAffineTransform(translationX: dx, y: dy))
            c.canvas.drawing = d
            after(0.3) { done(["moved": i]) }
        case "clear":
            c.canvas.drawing = PKDrawing()
            done(["strokes": 0])
        case "scroll":
            let y: CGFloat = arg(1) == "bottom" ? .greatestFiniteMagnitude / 4 : CGFloat(Double(arg(1) ?? "0") ?? 0)
            c.scroll(toNoteY: y, animated: false)
            after(0.6) { done(self.geometry()) }
        case "zoom":
            let z = CGFloat(Double(arg(1) ?? "1") ?? 1)
            var pt: CGPoint?
            if let x = arg(2).flatMap(Double.init), let y = arg(3).flatMap(Double.init) { pt = CGPoint(x: x, y: y) }
            c.zoom(factor: z, around: pt)
            after(1.5) { done(self.geometry()) }   // WebKit re-renders tiles at the new scale
        case "width":
            c.setHostWidth(arg(1) == "full" ? nil : CGFloat(Double(arg(1) ?? "744") ?? 744))
            after(1.5) { done(self.geometry()) }
        case "insert":
            let n = Int(arg(1) ?? "10") ?? 10
            let before = c.webView.scrollView.contentSize
            c.js("return await LHNote.insertAbove(n)", ["n": n]) { v in
                self.after(0.8) {
                    var g = self.geometry()
                    g["webContentSizeBefore"] = [Double(before.width), Double(before.height)]
                    g["measure"] = v ?? NSNull()
                    done(g)
                }
            }
        case "autoscroll":
            startAutoscroll(speed: CGFloat(Double(arg(1) ?? "6000") ?? 6000), seconds: Double(arg(2) ?? "4") ?? 4)
            done(["started": true])
        case "track":
            if arg(1) == "start" { startTracking(); done(["tracking": true]) } else { done(stopTracking()) }
        case "focus":
            c.js("return LHNote.focusEnd()") { v in self.after(0.5) { done(["measure": v ?? NSNull()]) } }
        case "flush":
            c.saveNote {
                c.flushInk {
                    DispatchQueue.global().async {
                        c.store.ink.flush()
                        DispatchQueue.main.async { done(self.files()) }
                    }
                }
            }
        default:
            done(["error": "unknown command \(cmd)"])
        }
    }

    static func line(from a: CGPoint, to b: CGPoint, width w: CGFloat) -> PKStroke {
        let n = max(2, Int(hypot(b.x - a.x, b.y - a.y) / 4))
        let pts = (0...n).map { i -> PKStrokePoint in
            let t = CGFloat(i) / CGFloat(n)
            return PKStrokePoint(location: CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t), timeOffset: Double(i) * 0.008,
                                 size: CGSize(width: w, height: w), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
        }
        return PKStroke(ink: PKInk(.pen, color: UIColor(hex: "#FF00FF")), path: PKStrokePath(controlPoints: pts, creationDate: Date()))
    }

    // MARK: Dump

    func r(_ v: CGRect) -> [Double] { rectArray(v) }
    func pt(_ p: CGPoint) -> [Double] { [Double(p.x), Double(p.y)].map { ($0 * 100).rounded() / 100 } }
    func sz(_ s: CGSize) -> [Double] { [Double(s.width), Double(s.height)].map { ($0 * 100).rounded() / 100 } }

    func geometry() -> [String: Any] {
        guard let c else { return [:] }
        let sv = c.webView.scrollView
        let h = max(c.noteHeight, 1)
        let note = CGRect(x: 0, y: 0, width: NoteGeometry.columnWidth, height: h)
        return [
            "mode": c.mode.rawValue,
            "zoom": Double(sv.zoomScale), "fit": Double(c.fitZoom),
            "minZoom": Double(sv.minimumZoomScale), "maxZoom": Double(sv.maximumZoomScale),
            "contentOffset": pt(sv.contentOffset), "contentSize": sz(sv.contentSize),
            "contentInset": [Double(sv.adjustedContentInset.top), Double(sv.adjustedContentInset.bottom)],
            "contentViewFrame": c.contentView.map { r($0.frame) } ?? [],
            "contentViewBounds": c.contentView.map { r($0.bounds) } ?? [],
            "canvas": ["zoom": Double(c.canvas.zoomScale), "contentOffset": pt(c.canvas.contentOffset), "contentSize": sz(c.canvas.contentSize),
                       "bounds": r(c.canvas.bounds), "frame": r(c.canvas.frame), "interactive": c.canvas.isUserInteractionEnabled] as [String: Any],
            "noteHeight": Double(h),
            "noteFrameWin": r(c.webToWindow(note)),
            "noteFrameWinCanvas": r(c.canvasToWindow(note)),
            "modelDrift": Double(c.modelDrift()),
            "webFrameWin": r(c.webView.convert(c.webView.bounds, to: nil)),
            "windowSize": [Double(c.view.window?.bounds.width ?? 0), Double(c.view.window?.bounds.height ?? 0)],
            "syncCount": c.syncCount, "syncMsMax": c.syncMsMax,
        ]
    }

    private func dump(_ measure: [String: Any]) -> [String: Any] {
        guard let c else { return [:] }
        let strokes: [[String: Any]] = c.canvas.drawing.strokes.map { s -> [String: Any] in
            // Model bounds as in S1/S6: path points (stroke transform applied) grown by half the max point width.
            var b = CGRect.null
            var w: CGFloat = 0
            for p in s.path {
                b = b.union(CGRect(origin: p.location.applying(s.transform), size: .zero))
                w = max(w, p.size.width)
            }
            return ["path": r(b), "model": r(b.insetBy(dx: -w / 2, dy: -w / 2)), "render": r(s.renderBounds),
                    "points": s.path.count, "tx": [Double(s.transform.tx), Double(s.transform.ty)]]
        }
        var d = geometry()
        d["ready"] = c.ready
        d["loadMs"] = c.loadMs
        d["inputAny"] = c.inputAny
        d["lassoInteractive"] = c.lassoInteractive
        d["pencilFilteredRecognizers"] = c.pencilFiltered
        d["drawingPolicy"] = c.canvas.drawingPolicy == .pencilOnly ? "pencilOnly" : "anyInput"
        d["strokes"] = strokes
        d["measure"] = measure
        d["memMB"] = physFootprintMB()
        d["ink"] = c.store.ink.stats()
        d["saveLog"] = Array(c.saveLog.suffix(12))
        d["webEvents"] = c.webEvents
        d["noteSaves"] = c.store.noteSaves
        d["files"] = c.store.files()
        d["track"] = trackResult
        d["autoscroll"] = autoscrollResult
        return d
    }

    private func files() -> [String: Any] {
        guard let c else { return [:] }
        var res: [String: Any] = ["files": c.store.files(), "dir": c.store.dir.path, "saveLog": Array(c.saveLog.suffix(12))]
        let base = c.store.dir.appendingPathComponent(NoteStore.slug).path
        if let img = UIImage(contentsOfFile: base + ".ink.png")?.cgImage { res["pngPx"] = [img.width, img.height] }
        if let data = FileManager.default.contents(atPath: base + ".ink.json"), let j = try? JSONSerialization.jsonObject(with: data) { res["inkJson"] = j }
        res["pngStale"] = c.store.ink.pngIsStale(0)
        res["ink"] = c.store.ink.stats()
        return res
    }

    // MARK: Per-frame tracking

    private var link: CADisplayLink?
    private var drifts: [Double] = []
    private var presDrifts: [Double] = []
    private var speeds: [Double] = []
    private var lastY: CGFloat = 0
    private var lastTs: CFTimeInterval = 0
    private var frameDts: [Double] = []
    var trackResult: [String: Any] = [:]
    var autoscrollResult: [String: Any] = [:]
    private var auto: (speed: CGFloat, until: CFTimeInterval, dir: CGFloat)?

    func startTracking() {
        guard let c else { return }
        link?.invalidate()
        drifts = []; presDrifts = []; speeds = []; frameDts = []
        lastY = c.webView.scrollView.contentOffset.y
        lastTs = 0
        let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
    }

    @discardableResult
    func stopTracking() -> [String: Any] {
        link?.invalidate()
        link = nil
        auto = nil
        let sd = drifts.sorted(), sp = presDrifts.sorted()
        func pct(_ a: [Double], _ q: Double) -> Double { a.isEmpty ? 0 : a[min(a.count - 1, Int(Double(a.count) * q))] }
        let total = frameDts.reduce(0, +)
        trackResult = [
            "frames": drifts.count, "seconds": total,
            "fps": total > 0 ? Double(frameDts.count) / total : 0,
            "driftMax": Double(sd.last ?? 0), "driftP95": pct(sd, 0.95),
            "presentationDriftMax": Double(sp.last ?? 0),
            "framesWithDrift": drifts.filter { $0 > 0.01 }.count,
            "maxSpeedPtPerS": speeds.max() ?? 0,
            "framesMoving": speeds.filter { $0 > 1 }.count,
            "frameMsMax": (frameDts.max() ?? 0) * 1000,
        ]
        return trackResult
    }

    @objc private func tick(_ l: CADisplayLink) {
        guard let c else { return }
        let sv = c.webView.scrollView
        if let a = auto {
            if l.timestamp > a.until { stopTracking(); autoscrollResult = trackResult; return }
            let dt = lastTs == 0 ? l.duration : l.timestamp - lastTs
            var y = sv.contentOffset.y + a.speed * a.dir * CGFloat(dt)
            let maxY = max(0, sv.contentSize.height - sv.bounds.height)
            if y >= maxY { y = maxY; auto?.dir = -1 }
            if y <= 0 { y = 0; auto?.dir = 1 }
            sv.contentOffset.y = y
        }
        // Measured after this frame's scroll change: both layers must already agree.
        drifts.append(Double(c.modelDrift()))
        presDrifts.append(Double(c.presentationDrift()))
        if lastTs > 0 {
            let dt = l.timestamp - lastTs
            frameDts.append(dt)
            if dt > 0 { speeds.append(Double(abs(sv.contentOffset.y - lastY)) / dt) }
        }
        lastTs = l.timestamp
        lastY = sv.contentOffset.y
    }

    func startAutoscroll(speed: CGFloat, seconds: Double) {
        autoscrollResult = ["running": true]
        startTracking()
        auto = (speed, CACurrentMediaTime() + seconds, 1)
    }
}
