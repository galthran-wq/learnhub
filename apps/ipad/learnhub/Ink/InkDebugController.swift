import PDFKit
import PencilKit
import UIKit

/// Test hooks, enabled by -uiTestDebug. XCUITest types "<seq> <command> [args]" + return into the
/// `dbgCmd` text field; the result is published as "<seq>|<json>" in the accessibility label of `dbgOut`.
/// Long-running commands report progress in `dbgStatus`.
///
/// Commands (pages are 1-based, coordinates are page display space in pt):
///   goto P [x y]            show page P (and the point x,y)
///   zoom Z [P x y]          zoom to Z × fit-width (1…4), optionally keeping point (x,y) of page P visible
///   input any|pencil        drawing policy (.anyInput disables PDF drag-scroll; .pencilOnly enables it)
///   tool pen|pencil|marker|monoline|eraser [width] [#RRGGBB]
///   picker on|off           PKToolPicker visibility
///   scalefix on|off         zoom sharpness fix on/off (re-applied immediately)
///   dump [P ...]            JSON: view state + strokes (page display space) of pages P (default: live pages)
///   seed P1,P2,... [N]      add N synthetic handwriting strokes to each page (saved like user ink)
///   flush                   save every dirty page now and wait for the PNG writes
///   autoscroll SPEED        scroll from page 1 to the end at SPEED pt/s; dbgStatus -> "autoscroll:done"
///   perf                    results of the last autoscroll + memory + save timings
final class InkDebugController: NSObject, UITextFieldDelegate {
    weak var reader: InkReaderViewController?
    let field = UITextField()
    let out = UILabel()
    let status = UILabel()

    init(reader: InkReaderViewController) {
        self.reader = reader
        super.init()
        let v = reader.view!
        field.accessibilityIdentifier = "dbgCmd"
        field.placeholder = "debug cmd"
        field.borderStyle = .roundedRect
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartDashesType = .no
        field.smartQuotesType = .no
        field.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        field.returnKeyType = .done
        field.delegate = self
        out.accessibilityIdentifier = "dbgOut"
        status.accessibilityIdentifier = "dbgStatus"
        for l in [out, status] {
            l.font = .monospacedSystemFont(ofSize: 9, weight: .regular)
            l.numberOfLines = 1
            l.backgroundColor = UIColor.white.withAlphaComponent(0.7)
            l.text = "-"
        }
        status.text = "idle"
        let stack = UIStackView(arrangedSubviews: [field, status, out])
        stack.axis = .horizontal
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        v.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: v.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            stack.topAnchor.constraint(equalTo: v.safeAreaLayoutGuide.topAnchor, constant: 4),
            stack.heightAnchor.constraint(equalToConstant: 30),
            field.widthAnchor.constraint(equalToConstant: 260),
            status.widthAnchor.constraint(equalToConstant: 160),
            out.widthAnchor.constraint(equalToConstant: 300),
        ])
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        let text = textField.text ?? ""
        textField.text = ""
        textField.resignFirstResponder()
        var parts = text.split(separator: " ").map(String.init)
        var seq = "0"
        if let f = parts.first, Int(f) != nil { seq = f; parts.removeFirst() }
        let result: Any
        do { result = try run(parts) } catch { result = ["error": "\(error)"] }
        publish(seq: seq, result)
        return false
    }

    func publish(seq: String, _ obj: Any) {
        let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])) ?? Data("{}".utf8)
        let s = "\(seq)|" + (String(data: data, encoding: .utf8) ?? "{}")
        out.text = s
        out.accessibilityLabel = s
    }

    struct CmdError: Error, CustomStringConvertible { let description: String }

    // MARK: Commands

    func run(_ p: [String]) throws -> Any {
        guard let r = reader, let doc = r.document, let cmd = p.first else { throw CmdError(description: "no reader/doc/cmd") }
        let args = Array(p.dropFirst())
        func num(_ i: Int) throws -> CGFloat {
            guard i < args.count, let d = Double(args[i]) else { throw CmdError(description: "arg \(i) missing") }
            return CGFloat(d)
        }
        func page(_ i: Int) throws -> PDFPage {
            let n = Int(try num(i))
            guard let pg = doc.page(at: n - 1) else { throw CmdError(description: "no page \(n)") }
            return pg
        }
        switch cmd {
        case "goto":
            let pg = try page(0)
            if args.count >= 3 {
                show(point: CGPoint(x: try num(1), y: try num(2)), on: pg)
            } else {
                r.pdfView.go(to: pg)
            }
            return ["ok": true]
        case "zoom":
            let z = try num(0)
            let fit = r.pdfView.scaleFactorForSizeToFit
            r.pdfView.autoScales = false
            r.pdfView.scaleFactor = fit * z
            if args.count >= 4 { show(point: CGPoint(x: try num(2), y: try num(3)), on: try page(1)) }
            return ["ok": true, "scaleFactor": Double(r.pdfView.scaleFactor), "fit": Double(fit)]
        case "input":
            r.anyInput = args.first == "any"
            r.applyInputPolicy()
            return ["ok": true, "anyInput": r.anyInput]
        case "tool":
            let kind = args.first ?? "pen"
            let width = args.count > 1 ? CGFloat(Double(args[1]) ?? 2) : 2
            let color = args.count > 2 ? UIColor(hex: args[2]) : .black
            let tool: PKTool
            switch kind {
            case "eraser": tool = PKEraserTool(.vector)
            case "pencil": tool = PKInkingTool(.pencil, color: color, width: width)
            case "marker": tool = PKInkingTool(.marker, color: color, width: width)
            case "monoline": tool = PKInkingTool(.monoline, color: color, width: width)
            default: tool = PKInkingTool(.pen, color: color, width: width)
            }
            r.setTool(tool, viaPicker: false)
            var res: [String: Any] = ["ok": true]
            if let t = tool as? PKInkingTool {
                res["width"] = Double(t.width)
                res["inkType"] = t.inkType.rawValue
            }
            return res
        case "picker":
            r.showToolPicker(args.first != "off")
            return ["ok": true, "visible": r.toolPicker.isVisible]
        case "refresh":
            r.refreshMode = args.first ?? "drawing"
            return ["ok": true, "refreshMode": r.refreshMode]
        case "scalefix":
            r.scaleFix = args.first != "off"
            if r.scaleFix { r.updateAllRenderScales() } else { r.resetRenderScale() }
            return ["ok": true, "scaleFix": r.scaleFix]
        case "dump":
            let pages = args.compactMap { Int($0) }.map { $0 - 1 }
            return dump(pages: pages.isEmpty ? r.overlays.keys.sorted() : pages)
        case "seed":
            let pages = (args.first ?? "").split(separator: ",").compactMap { Int($0) }.map { $0 - 1 }
            let n = args.count > 1 ? Int(args[1]) ?? 40 : 40
            for idx in pages { seed(pageIndex: idx, strokes: n) }
            r.store.flush()
            return ["ok": true, "pages": pages.map { $0 + 1 }, "strokesPerPage": n]
        case "thin":
            // Programmatic pen strokes with exact point sizes (finger input ignores the tool width in the simulator).
            let pg = try page(0)
            let idx = doc.index(for: pg)
            let widths: [CGFloat] = [0.5, 1, 1.5, 2, 3, 4]
            var strokes: [PKStroke] = []
            for (i, w) in widths.enumerated() {
                let y = 470 + CGFloat(i) * 25
                let pts = (0...50).map { j in
                    PKStrokePoint(location: CGPoint(x: 100 + CGFloat(j) * 7, y: y), timeOffset: Double(j) * 0.01,
                                  size: CGSize(width: w, height: w), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
                }
                strokes.append(PKStroke(ink: PKInk(.pen, color: UIColor(hex: "#FF00FF")),
                                        path: PKStrokePath(controlPoints: pts, creationDate: Date())))
            }
            var drawing = r.overlays[idx]?.canvas.drawing ?? r.store.load(idx) ?? PKDrawing()
            drawing.strokes.append(contentsOf: strokes)
            if let o = r.overlays[idx] { o.canvas.drawing = drawing } else {
                r.store.saveDrawing(drawing, pageIndex: idx)
                r.store.savePNG(drawing, pageIndex: idx, pageSize: displaySize(of: pg))
            }
            return ["ok": true, "widths": widths.map { Double($0) }, "y0": 470, "dy": 25]
        case "flush":
            r.saveAll()
            r.store.flush()
            return ["ok": true]
        case "autoscroll":
            let speed = (try? num(0)) ?? 6000
            startAutoscroll(speed: speed)
            var est = 0.0
            if let sv = r.pdfScrollView {
                est = Double((sv.contentSize.height - sv.bounds.height + sv.adjustedContentInset.bottom) / speed)
            }
            return ["ok": true, "estimatedS": est]
        case "perf":
            var res = perfResult
            res["memoryMB"] = physFootprintMB()
            res["store"] = r.store.stats()
            res["overlaysCreated"] = r.overlaysCreated
            res["overlaysEnded"] = r.overlaysEnded
            res["maxLiveOverlays"] = r.maxLiveOverlays
            return res
        default:
            throw CmdError(description: "unknown command \(cmd)")
        }
    }

    /// Scroll so that a small rect around a display-space point of the page is visible.
    func show(point: CGPoint, on page: PDFPage) {
        guard let r = reader else { return }
        let a = pdfPoint(fromDisplay: CGPoint(x: point.x - 40, y: point.y - 40), on: page)
        let b = pdfPoint(fromDisplay: CGPoint(x: point.x + 40, y: point.y + 40), on: page)
        let rect = CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
        r.pdfView.go(to: rect, on: page)
        r.pdfView.layoutIfNeeded()
        // Then centre the point in the view (go(to:) may leave it at an edge, under the debug panel).
        guard let sv = r.pdfScrollView else { return }
        let p = r.pdfView.convert(pdfPoint(fromDisplay: point, on: page), from: page)
        let c = CGPoint(x: r.pdfView.bounds.midX, y: r.pdfView.bounds.midY)
        var off = sv.contentOffset
        off.x += p.x - c.x
        off.y += p.y - c.y
        let inset = sv.adjustedContentInset
        off.x = min(max(off.x, -inset.left), max(-inset.left, sv.contentSize.width - sv.bounds.width + inset.right))
        off.y = min(max(off.y, -inset.top), max(-inset.top, sv.contentSize.height - sv.bounds.height + inset.bottom))
        sv.contentOffset = off
    }

    // MARK: Dump

    func rectArray(_ r: CGRect) -> [Double] {
        r.isNull ? [] : [Double(r.minX), Double(r.minY), Double(r.width), Double(r.height)].map { $0.isFinite ? ($0 * 1000).rounded() / 1000 : -1 }
    }

    func strokeInfo(_ s: PKStroke) -> [String: Any] {
        var minP = CGPoint(x: CGFloat.infinity, y: .infinity), maxP = CGPoint(x: -CGFloat.infinity, y: -.infinity)
        for pt in s.path {
            let l = pt.location.applying(s.transform)
            minP.x = min(minP.x, l.x); minP.y = min(minP.y, l.y)
            maxP.x = max(maxP.x, l.x); maxP.y = max(maxP.y, l.y)
        }
        var cr: CGFloat = 0, cg: CGFloat = 0, cb: CGFloat = 0, ca: CGFloat = 0
        s.ink.color.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
            .getRed(&cr, green: &cg, blue: &cb, alpha: &ca)
        let rgba = [cr, cg, cb, ca]
        let width = s.path.first.map { Double($0.size.width) } ?? 0
        return [
            "ink": s.ink.inkType.rawValue,
            "rgba": rgba.map { (Double($0) * 1000).rounded() / 1000 },
            "width": width,
            "points": s.path.count,
            "path": rectArray(CGRect(x: minP.x, y: minP.y, width: maxP.x - minP.x, height: maxP.y - minP.y)),
            "render": rectArray(s.renderBounds),
        ]
    }

    func dump(pages: [Int]) -> [String: Any] {
        guard let r = reader, let doc = r.document else { return [:] }
        var pageInfos: [[String: Any]] = []
        for idx in pages {
            guard let page = doc.page(at: idx) else { continue }
            let size = displaySize(of: page)
            var info: [String: Any] = ["page": idx + 1, "W": Double(size.width), "H": Double(size.height)]
            let pageView = r.pdfView.convert(page.bounds(for: .cropBox), from: page)
            info["pageFrameWin"] = rectArray(r.pdfView.convert(pageView, to: nil))
            let drawing: PKDrawing
            if let o = r.overlays[idx] {
                info["live"] = true
                drawing = o.canvas.drawing
                info["overlayBounds"] = rectArray(o.bounds)
                info["canvasScale"] = [Double(o.canvasScale.width), Double(o.canvasScale.height)]
                info["canvasFrameWin"] = rectArray(o.canvas.convert(o.canvas.bounds, to: nil))
                info["renderMag"] = Double(o.renderMag)
                info["canvasZoomScale"] = Double(o.canvas.zoomScale)
                info["magnification"] = Double(r.magnification(o))
                info["createdCount"] = r.createdPerPage[idx] ?? 0
            } else {
                info["live"] = false
                drawing = r.store.load(idx) ?? PKDrawing()
            }
            info["strokes"] = drawing.strokes.map(strokeInfo)
            let fm = FileManager.default
            info["files"] = [
                "pkdrawing": r.store.drawingURL(idx).path, "png": r.store.pngURL(idx).path, "json": r.store.jsonURL(idx).path,
                "pngExists": fm.fileExists(atPath: r.store.pngURL(idx).path),
                "pkdrawingExists": fm.fileExists(atPath: r.store.drawingURL(idx).path),
            ]
            pageInfos.append(info)
        }
        let fit = r.pdfView.scaleFactorForSizeToFit
        return [
            "pages": pageInfos,
            "scaleFactor": Double(r.pdfView.scaleFactor),
            "fit": Double(fit),
            "zoom": fit > 0 ? Double(r.pdfView.scaleFactor / fit) : 0,
            "screenScale": Double(r.view.window?.screen.scale ?? 0),
            "window": rectArray(r.view.window?.bounds ?? .zero),
            "livePages": r.overlays.keys.sorted().map { $0 + 1 },
            "pageCount": doc.pageCount,
            "currentPage": r.pdfView.currentPage.map { doc.index(for: $0) + 1 } ?? 0,
            "anyInput": r.anyInput,
            "scaleFix": r.scaleFix,
            "markupMode": r.pdfView.isInMarkupMode,
            "overlaysCreated": r.overlaysCreated,
            "overlaysEnded": r.overlaysEnded,
            "maxLiveOverlays": r.maxLiveOverlays,
            "inkDir": r.store.dir.path,
            "memoryMB": physFootprintMB(),
            "os": UIDevice.current.systemVersion,
            "model": UIDevice.current.model,
        ]
    }

    // MARK: Seeding

    /// Synthetic "handwriting": rows of wavy pen strokes, like a page of notes.
    func seed(pageIndex idx: Int, strokes n: Int) {
        guard let r = reader, let page = r.document?.page(at: idx) else { return }
        let size = displaySize(of: page)
        var rng = SplitMix(seed: UInt64(idx + 1))
        var strokes: [PKStroke] = []
        for k in 0..<n {
            let row = k / 6, col = k % 6
            let x0 = 60 + CGFloat(col) * 85, y0 = 90 + CGFloat(row) * 28
            guard y0 < size.height - 40 else { break }
            var pts: [PKStrokePoint] = []
            let len = 40 + CGFloat(rng.next() % 30)
            for i in 0...40 {
                let t = CGFloat(i) / 40
                let p = CGPoint(x: x0 + t * len, y: y0 + 6 * sin(t * 12 + CGFloat(k)) + CGFloat(rng.next() % 3))
                pts.append(PKStrokePoint(location: p, timeOffset: Double(i) * 0.008, size: CGSize(width: 2.2, height: 2.2),
                                         opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2))
            }
            let ink = PKInk(k % 7 == 6 ? .marker : .pen, color: k % 7 == 6 ? .systemYellow : UIColor(red: 0.1, green: 0.15, blue: 0.5, alpha: 1))
            strokes.append(PKStroke(ink: ink, path: PKStrokePath(controlPoints: pts, creationDate: Date())))
        }
        var drawing = r.overlays[idx]?.canvas.drawing ?? r.store.load(idx) ?? PKDrawing()
        drawing.strokes.append(contentsOf: strokes)
        if let o = r.overlays[idx] {
            o.canvas.drawing = drawing   // triggers the normal save path
        } else {
            r.store.saveDrawing(drawing, pageIndex: idx)
            r.store.savePNG(drawing, pageIndex: idx, pageSize: size)
        }
    }

    // MARK: Autoscroll / perf

    private var link: CADisplayLink?
    private var lastTs: CFTimeInterval = 0
    private var startTs: CFTimeInterval = 0
    private var speed: CGFloat = 6000
    private var offsetY: CGFloat = 0
    private var frameDts: [Double] = []
    private var expectedDts: [Double] = []
    private var memPeak = 0.0
    private var worstFrames: [[Double]] = []   // [t s, frame ms, page] for frames > 100 ms
    private var memStart = 0.0
    private var createdAtStart = 0
    var perfResult: [String: Any] = [:]

    func startAutoscroll(speed: CGFloat) {
        guard let r = reader, let sv = r.pdfScrollView else { status.text = "autoscroll:noscrollview"; return }
        r.pdfView.autoScales = false
        r.pdfView.scaleFactor = r.pdfView.scaleFactorForSizeToFit
        r.pdfView.go(to: r.document!.page(at: 0)!)
        self.speed = speed
        offsetY = sv.contentOffset.y
        frameDts = []; expectedDts = []; worstFrames = []
        lastTs = 0
        memStart = physFootprintMB(); memPeak = memStart
        createdAtStart = r.overlaysCreated
        r.maxLiveOverlays = r.overlays.count
        // PDFKit exposes page/annotation accessibility elements; with link-heavy PDFs (thinkpython2)
        // XCUITest snapshots fail while they churn. Hide them for the duration of the scroll.
        r.pdfView.accessibilityElementsHidden = true
        status.text = "autoscroll:running"
        status.accessibilityLabel = status.text
        let l = CADisplayLink(target: self, selector: #selector(tick(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        l.add(to: .main, forMode: .common)
        link = l
    }

    @objc private func tick(_ l: CADisplayLink) {
        guard let r = reader, let sv = r.pdfScrollView else { return }
        if lastTs == 0 { lastTs = l.timestamp; startTs = l.timestamp; return }
        let dt = l.timestamp - lastTs
        lastTs = l.timestamp
        frameDts.append(dt)
        if dt > 0.1 { worstFrames.append([((l.timestamp - startTs) * 100).rounded() / 100, (dt * 1000).rounded(),
                                          Double(r.pdfView.currentPage.map { r.document!.index(for: $0) + 1 } ?? 0)]) }
        expectedDts.append(l.duration)
        if frameDts.count % 20 == 0 { memPeak = max(memPeak, physFootprintMB()) }
        offsetY += speed * CGFloat(dt)
        let maxY = sv.contentSize.height - sv.bounds.height + sv.adjustedContentInset.bottom
        if offsetY >= maxY {
            sv.contentOffset.y = maxY
            finishAutoscroll(l)
            return
        }
        sv.contentOffset.y = offsetY
    }

    private func finishAutoscroll(_ l: CADisplayLink) {
        l.invalidate(); link = nil
        guard let r = reader else { return }
        let total = frameDts.reduce(0, +)
        var hitches = 0, hitchTime = 0.0, worst = 0.0
        for (dt, exp) in zip(frameDts, expectedDts) {
            worst = max(worst, dt)
            if dt > exp * 1.5 { hitches += 1; hitchTime += dt - exp }
        }
        let sorted = frameDts.sorted()
        func pct(_ q: Double) -> Double { sorted.isEmpty ? 0 : sorted[min(sorted.count - 1, Int(Double(sorted.count) * q))] * 1000 }
        perfResult = [
            "pages": r.document?.pageCount ?? 0,
            "speedPtPerS": Double(speed),
            "durationS": total,
            "frames": frameDts.count,
            "fps": total > 0 ? Double(frameDts.count) / total : 0,
            "expectedFrameMs": (expectedDts.first ?? 0) * 1000,
            "hitches": hitches,
            "hitchTimeRatioMsPerS": total > 0 ? hitchTime * 1000 / total : 0,
            "frameMsP50": pct(0.5), "frameMsP95": pct(0.95), "frameMsP99": pct(0.99), "frameMsMax": worst * 1000,
            "memStartMB": memStart, "memPeakMB": memPeak, "memEndMB": physFootprintMB(),
            "overlaysCreatedDuringScroll": r.overlaysCreated - createdAtStart,
            "maxLiveOverlaysDuringScroll": r.maxLiveOverlays,
            "slowFrames": Array(worstFrames.sorted { $0[1] > $1[1] }.prefix(12)),
            "slowFramesOver100ms": worstFrames.count,
            "overlaysEnabled": !LaunchFlags.noOverlays,
            "overlayPool": LaunchFlags.pool,
            "overlaysReused": r.overlaysReused,
        ]
        status.text = "autoscroll:done"
        status.accessibilityLabel = status.text
    }
}

func physFootprintMB() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
    }
    return kr == KERN_SUCCESS ? (Double(info.phys_footprint) / 1_048_576 * 10).rounded() / 10 : -1
}

struct SplitMix {
    var state: UInt64
    init(seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
        state &+= 0x9E3779B97F4A7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
        z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
        return z ^ (z >> 31)
    }
}

extension UIColor {
    convenience init(hex: String) {
        let s = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        let v = UInt32(s, radix: 16) ?? 0
        self.init(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
                  blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
}
