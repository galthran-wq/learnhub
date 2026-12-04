import PencilKit
import UIKit

/// Test hooks for the canvas screen (-uiTestDebug), same protocol as S1's InkDebugController: type
/// "<seq> <command> [args]" + return into `dbgCmd`; the result appears as "<seq>|<json>" in `dbgOut`.
///
/// Commands (coordinates are canvas page pt):
///   dump                    model, saved file, web-layer measurement, page frame in window, strokes, files
///   input any|pencil        any: every touch draws (no element drags/scroll); pencil: device policy
///   tool pen W #RRGGBB      set the ink tool directly (exact width)
///   zoom Z [x y]            zoom to Z x fit, centred on page point (x, y); waits for the sharp web re-layout
///   select ID|none          selection outline (none before screenshots)
///   flush                   save JSON + ink now, wait for the PNG; returns the artifact folder listing
final class CanvasDebug: NSObject, UITextFieldDelegate {
    weak var c: CanvasViewController?
    private var savedInk: PKDrawing?
    let field = UITextField()
    let out = UILabel()
    private let stack: UIStackView
    var bottomAnchor: NSLayoutYAxisAnchor { stack.bottomAnchor }

    init(controller: CanvasViewController) {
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
            out.widthAnchor.constraint(equalToConstant: 600),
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

    private func publish(seq: String, _ obj: Any) {
        let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])) ?? Data("{\"error\":\"json\"}".utf8)
        let s = "\(seq)|" + String(decoding: data, as: UTF8.self)
        out.text = s
        out.accessibilityLabel = s
    }

    private func run(_ p: [String], _ done: @escaping (Any) -> Void) {
        guard let c, let cmd = p.first else { return done(["error": "no command"]) }
        switch cmd {
        case "dump":
            c.measureWeb { m in done(self.dump(m)) }
        case "input":
            c.applyInputPolicy(any: p.count > 1 && p[1] == "any")
            done(["inputAny": c.inputAny])
        case "inksnapshot":
            // S8 control test: keep the page's ink as it is, and put it back afterwards.
            savedInk = c.ink.drawing
            done(["strokes": c.ink.drawing.strokes.count])
        case "inkrestore":
            if let d = savedInk { c.ink.drawing = d }
            c.ink.tool = PKInkingTool(.pen, color: .black, width: 2)
            c.flushInk()
            DispatchQueue.global().async {
                c.inkStore.flush()
                DispatchQueue.main.async { done(["strokes": c.ink.drawing.strokes.count]) }
            }
        case "tool" where p.count > 1 && p[1] == "lasso":
            // S8 control: PencilKit's lasso on a plain canvas (recognizer on the canvas, zoomScale 1).
            c.ink.tool = PKLassoTool()
            c.ink.becomeFirstResponder()
            done(["tool": "lasso"])
        case "tool":
            let w = p.count > 2 ? CGFloat(Double(p[2]) ?? 2) : 2
            let color = p.count > 3 ? UIColor(hex: p[3]) : .black
            c.ink.tool = PKInkingTool(.pen, color: color, width: w)
            done(["tool": "pen", "width": Double(w)] as [String: Any])
        case "zoom":
            let z = CGFloat(Double(p.count > 1 ? p[1] : "1") ?? 1)
            let pt = p.count > 3 ? CGPoint(x: Double(p[2]) ?? 0, y: Double(p[3]) ?? 0) : nil
            c.zoom(z, around: pt) {
                // Give WebKit time to repaint at the new scale before the test takes a screenshot.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                    done(["zoom": Double(c.scrollView.zoomScale), "fit": Double(c.fitScale), "webScale": Double(c.webScale)] as [String: Any])
                }
            }
        case "select":
            c.select(p.count > 1 && p[1] != "none" ? p[1] : nil)
            done(["selected": (c.selectedID as Any?) ?? NSNull()])
        case "flush":
            try? c.doc.save()
            c.flushInk()
            DispatchQueue.global().async {
                c.inkStore.flush()
                DispatchQueue.main.async { done(self.files()) }
            }
        default:
            done(["error": "unknown command \(cmd)"])
        }
    }

    private func dump(_ measure: [String: Any]) -> [String: Any] {
        guard let c else { return [:] }
        let pf = c.pageView.convert(c.pageView.bounds, to: nil)
        let strokes: [[String: Any]] = c.ink.drawing.strokes.map { s -> [String: Any] in
            // Model bounds as in S1: path points (stroke transform applied) grown by half the max point width.
            var r = CGRect.null
            var w: CGFloat = 0
            for pt in s.path {
                r = r.union(CGRect(origin: pt.location.applying(s.transform), size: .zero))
                w = max(w, pt.size.width)
            }
            return ["path": rectArray(r), "model": rectArray(r.insetBy(dx: -w / 2, dy: -w / 2)),
                    "render": rectArray(s.renderBounds), "points": s.path.count]
        }
        var d: [String: Any] = [
            "ready": c.webReady, "renderMs": c.renderMs,
            "zoom": Double(c.scrollView.zoomScale), "fit": Double(c.fitScale), "webScale": Double(c.webScale),
            "pageFrameWin": rectArray(pf), "scrollFrameWin": rectArray(c.scrollView.convert(c.scrollView.bounds, to: nil)),
"windowSize": [Double(c.view.window?.bounds.width ?? 0), Double(c.view.window?.bounds.height ?? 0)],
            "size": [Double(c.doc.size.width), Double(c.doc.size.height)],
            "elements": c.doc.elements, "file": c.doc.readBack(), "saves": c.doc.saves,
            "selected": (c.selectedID as Any?) ?? NSNull(), "inputAny": c.inputAny,
            "lastSnippetTap": (c.lastSnippetTap as Any?) ?? NSNull(), "lastDrag": (c.lastDrag as Any?) ?? NSNull(), "lastAdd": (c.lastAdd as Any?) ?? NSNull(),
            "strokes": strokes, "measure": measure, "memMB": physFootprintMB(),
            "snippetRenders": c.scheme.snippetRenders, "ink": c.inkStore.stats(),
        ]
        let js = c.dragJsMs.sorted()
        if !js.isEmpty {
            d["dragJs"] = ["n": js.count, "p50": js[js.count / 2], "p95": js[min(js.count - 1, Int(Double(js.count) * 0.95))], "max": js.last!] as [String: Any]
        }
        return d
    }

    private func files() -> [String: Any] {
        guard let c else { return [:] }
        let fm = FileManager.default
        var list: [String: Any] = [:]
        if let en = fm.enumerator(at: c.doc.dir, includingPropertiesForKeys: [.fileSizeKey]) {
            for case let u as URL in en {
                let rel = String(u.path.dropFirst(c.doc.dir.path.count + 1))
                if let s = try? u.resourceValues(forKeys: [.fileSizeKey]).fileSize { list[rel] = s }
            }
        }
        var r: [String: Any] = ["files": list, "dir": c.doc.dir.path]
        let base = c.doc.dir.appendingPathComponent(c.doc.page).path
        if let img = UIImage(contentsOfFile: base + ".ink.png")?.cgImage { r["pngPx"] = [img.width, img.height] }
        if let d = fm.contents(atPath: base + ".ink.json"), let j = try? JSONSerialization.jsonObject(with: d) { r["inkJson"] = j }
        r["pngStale"] = c.inkStore.pngIsStale(0)
        return r
    }
}
