import PencilKit
import UIKit
import WebKit

/// S6: one canvas page (`02.canvas.json`) with a live PencilKit layer on top and an "AI" web panel.
///
/// View stack inside the zooming scroll view (`pageView` is the page, 1 pt = 1 canvas pt):
///   1. `webView`   one WKWebView rendering every element with the shared renderer (spikes/s6-canvas/canvasweb),
///                  non-interactive. Re-laid-out at k x with CSS scale(k) after a zoom so text stays sharp.
///   2. `ink`       transparent PKCanvasView covering the page (content coords = page pt). Pencil draws.
///   3. `selection` outline + corner handles of the selected element (non-interactive).
/// Fingers/trackpad: gesture recognizers on `pageView` (an ancestor of the canvas, so they see touches that
/// land on it). A one-finger drag that starts on an element moves it, on a selected element's corner resizes
/// it; anywhere else the scroll view pans. Pinch zooms. A tap selects; tapping a snippet reports its anchor.
final class CanvasViewController: UIViewController, UIScrollViewDelegate, PKCanvasViewDelegate,
                                  UIGestureRecognizerDelegate, WKNavigationDelegate {
    private(set) var doc: CanvasDocument!
    private(set) var loadError: String?
    let scrollView = UIScrollView()
    let pageView = UIView()
    private(set) var webView: WKWebView!
    private(set) var panel: WKWebView!
    let ink = PKCanvasView()
    let selection = SelectionOverlay()
    let bridge = Bridge()
    private(set) var scheme: CanvasSchemeHandler!
    private(set) var inkStore: InkStore!
    let toolPicker = PKToolPicker()
    private let pickerAnchor = ToolPickerAnchor()
    let toast = UILabel()
    private(set) var fitScale: CGFloat = 0
    private(set) var webScale: CGFloat = 1
    private(set) var webReady = false
    private(set) var renderMs = 0.0
    var debug: CanvasDebug?

    // Interaction state (reported by the debug dump).
    private(set) var selectedID: String?
    private(set) var lastSnippetTap: [String: Any]?
    private(set) var lastDrag: [String: Any]?
    private(set) var lastAdd: [String: Any]?
    private(set) var inputAny = LaunchFlags.anyInput
    let movePan = UIPanGestureRecognizer()
    let tap = UITapGestureRecognizer()
    private enum Kind { case move, resize(Int) }   // corner: 0 TL, 1 TR, 2 BL, 3 BR
    private var drag: (id: String, kind: Kind, start: CGRect, aspect: CGFloat?)?
    private var jsBusy = false
    private var jsPending: (String, CGRect)?
    private(set) var dragJsMs: [Double] = []
    private var pngWork: DispatchWorkItem?

    static let maxWebScale: CGFloat = 3

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGray5
        do {
            doc = try CanvasDocument(reset: ProcessInfo.processInfo.arguments.contains("-uiTestResetCanvas"))
        } catch {
            loadError = "\(error)"
            let l = UILabel(frame: view.bounds.insetBy(dx: 40, dy: 200))
            l.text = "Canvas failed to load: \(error)"
            l.numberOfLines = 0
            view.addSubview(l)
            return
        }
        inkStore = InkStore(directory: doc.dir, layer: doc.page)
        scheme = CanvasSchemeHandler(artifactDir: doc.dir)
        if LaunchFlags.debug { debug = CanvasDebug(controller: self) }
        buildViews()
        buildGestures()
        loadInk()
        registerBridge()
        applyInputPolicy(any: inputAny)
        NotificationCenter.default.addObserver(self, selector: #selector(flushInk), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(flushInk), name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard doc != nil, debug == nil else { return }
        toolPicker.addObserver(ink)
        toolPicker.setVisible(true, forFirstResponder: pickerAnchor)
        pickerAnchor.becomeFirstResponder()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        flushInk()
    }

    private func webConfig() -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(scheme, forURLScheme: CanvasSchemeHandler.scheme)
        return c
    }

    private func buildViews() {
        let size = doc.size
        scrollView.delegate = self
        scrollView.contentInsetAdjustmentBehavior = .never
        scrollView.backgroundColor = .systemGray5
        scrollView.accessibilityIdentifier = "canvasScroll"
        scrollView.delaysContentTouches = false
        pageView.frame = CGRect(origin: .zero, size: size)
        pageView.backgroundColor = .white
        pageView.layer.shadowColor = UIColor.black.cgColor
        pageView.layer.shadowOpacity = 0.18
        pageView.layer.shadowRadius = 4
        pageView.layer.shadowOffset = .zero
        pageView.accessibilityIdentifier = "canvasPage"
        scrollView.addSubview(pageView)
        scrollView.contentSize = size

        webView = WKWebView(frame: pageView.bounds, configuration: webConfig())
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isUserInteractionEnabled = false
        webView.isInspectable = true
        webView.navigationDelegate = self
        webView.accessibilityIdentifier = "canvasWeb"
        pageView.addSubview(webView)
        layoutWebLayer()
        webView.load(URLRequest(url: URL(string: "lh://app/host.html")!))

        ink.frame = pageView.bounds
        ink.backgroundColor = .clear
        ink.isOpaque = false
        ink.overrideUserInterfaceStyle = .light   // white paper: never invert ink for dark mode
        ink.isScrollEnabled = false
        ink.contentInsetAdjustmentBehavior = .never
        ink.contentSize = size
        ink.minimumZoomScale = 1
        ink.maximumZoomScale = 1
        ink.delegate = self
        ink.tool = PKInkingTool(.pen, color: .black, width: 2)
        ink.accessibilityIdentifier = "canvasInk"
        pageView.addSubview(ink)

        selection.frame = pageView.bounds
        selection.isUserInteractionEnabled = false
        pageView.addSubview(selection)

        let pc = webConfig()
        pc.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: Bridge.name)
        panel = WKWebView(frame: .zero, configuration: pc)
        panel.accessibilityIdentifier = "aiPanel"
        panel.isInspectable = true
        bridge.webView = panel
        panel.load(URLRequest(url: URL(string: "lh://app/panel.html")!))

        toast.font = .systemFont(ofSize: 13, weight: .medium)
        toast.textColor = .white
        toast.backgroundColor = UIColor.black.withAlphaComponent(0.75)
        toast.layer.cornerRadius = 8
        toast.clipsToBounds = true
        toast.textAlignment = .center
        toast.alpha = 0
        toast.accessibilityIdentifier = "canvasToast"

        view.addSubview(pickerAnchor)
        for v in [scrollView, panel!, toast] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        let safe = view.safeAreaLayoutGuide
        let top = debug.map { $0.bottomAnchor } ?? safe.topAnchor
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: top, constant: debug == nil ? 0 : 4),
            scrollView.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            panel.topAnchor.constraint(equalTo: scrollView.topAnchor),
            panel.leadingAnchor.constraint(equalTo: scrollView.trailingAnchor),
            panel.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            panel.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            panel.widthAnchor.constraint(equalToConstant: 250),
            toast.centerXAnchor.constraint(equalTo: scrollView.centerXAnchor),
            toast.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -16),
            toast.heightAnchor.constraint(equalToConstant: 34),
            toast.widthAnchor.constraint(greaterThanOrEqualToConstant: 200),
        ])
    }

    private func buildGestures() {
        let fingers = [UITouch.TouchType.direct, .indirectPointer].map { NSNumber(value: $0.rawValue) }
        movePan.addTarget(self, action: #selector(handlePan(_:)))
        movePan.maximumNumberOfTouches = 1
        movePan.allowedTouchTypes = fingers           // never the Pencil: it writes
        movePan.delegate = self
        pageView.addGestureRecognizer(movePan)
        tap.addTarget(self, action: #selector(handleTap(_:)))
        tap.allowedTouchTypes = fingers
        pageView.addGestureRecognizer(tap)
        scrollView.panGestureRecognizer.require(toFail: movePan)
        scrollView.panGestureRecognizer.allowedTouchTypes = fingers
        scrollView.pinchGestureRecognizer?.allowedTouchTypes = fingers
    }

    /// Device: Pencil draws, fingers arrange/scroll. `any` (simulator tests): every touch draws.
    func applyInputPolicy(any: Bool) {
        inputAny = any
        ink.drawingPolicy = any ? .anyInput : .pencilOnly
        movePan.isEnabled = !any
        tap.isEnabled = !any
        scrollView.panGestureRecognizer.isEnabled = !any
        scrollView.pinchGestureRecognizer?.isEnabled = !any
    }

    // MARK: Zoom and layout

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard doc != nil, scrollView.bounds.width > 0 else { return }
        let b = scrollView.bounds.size
        let fit = min((b.width - 24) / doc.size.width, (b.height - 24) / doc.size.height)
        guard abs(fit - fitScale) > 0.0001 else { return }
        let rel = fitScale > 0 ? scrollView.zoomScale / fitScale : 1
        fitScale = fit
        scrollView.minimumZoomScale = fit
        scrollView.maximumZoomScale = fit * 4
        scrollView.zoomScale = fit * rel
        centerPage()
        updateWebScale()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { pageView }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        centerPage()
        selection.zoom = scrollView.zoomScale
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        updateWebScale()
    }

    func centerPage() {
        let b = scrollView.bounds.size, f = pageView.frame.size
        let x = max(0, (b.width - f.width) / 2), y = max(0, (b.height - f.height) / 2)
        scrollView.contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    }

    /// Page rect -> visible: zoom to Z x fit, keeping page point `p` in the middle.
    func zoom(_ z: CGFloat, around p: CGPoint?, completion: @escaping () -> Void) {
        let target = min(max(fitScale * z, scrollView.minimumZoomScale), scrollView.maximumZoomScale)
        let c = p ?? CGPoint(x: doc.size.width / 2, y: doc.size.height / 2)
        let b = scrollView.bounds.size
        scrollView.zoom(to: CGRect(x: c.x - b.width / target / 2, y: c.y - b.height / target / 2,
                                   width: b.width / target, height: b.height / target), animated: false)
        centerPage()
        selection.zoom = scrollView.zoomScale
        updateWebScale(completion: completion)
    }

    /// The web layer is laid out at k x its page size and scaled back by 1/k, with the renderer painting at
    /// CSS scale(k): WebKit then rasterises text at the on-screen resolution. Capped (memory: WebKit treats
    /// the whole web view as visible and tiles all of it).
    func updateWebScale(completion: (() -> Void)? = nil) {
        let k = (min(max(scrollView.zoomScale, 1), Self.maxWebScale) * 100).rounded() / 100
        guard abs(k - webScale) > 0.01 else { completion?(); return }
        webScale = k
        layoutWebLayer()
        guard webReady else { completion?(); return }
        webView.callAsyncJavaScript("return LHCanvas.setScale(k)", arguments: ["k": Double(k)], in: nil, in: .page) { _ in
            completion?()
        }
    }

    private func layoutWebLayer() {
        let k = webScale, s = doc.size
        webView.transform = .identity
        webView.bounds = CGRect(x: 0, y: 0, width: s.width * k, height: s.height * k)
        webView.center = CGPoint(x: s.width / 2, y: s.height / 2)
        webView.transform = CGAffineTransform(scaleX: 1 / k, y: 1 / k)
    }

    // MARK: Web layer

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView else { return }
        renderWeb()
    }

    func renderWeb() {
        let t0 = CACurrentMediaTime()
        webView.callAsyncJavaScript("await LHCanvas.setScale(k); return await lhHostRender(doc)",
                                    arguments: ["doc": doc.json, "k": Double(webScale)], in: nil, in: .page) { [weak self] r in
            guard let self else { return }
            self.renderMs = (CACurrentMediaTime() - t0) * 1000
            if case .failure(let e) = r { self.showToast("render failed: \(e)") }
            self.webReady = true
        }
    }

    func updateWeb() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            webView.callAsyncJavaScript("return await LHCanvas.update(doc)", arguments: ["doc": doc.json], in: nil, in: .page) { _ in c.resume() }
        }
    }

    func measureWeb(_ done: @escaping ([String: Any]) -> Void) {
        guard webReady else { return done(["ready": false]) }
        webView.callAsyncJavaScript("return LHCanvas.measure()", arguments: [:], in: nil, in: .page) { r in
            if case .success(let v) = r, let d = v as? [String: Any] { done(d) } else { done(["error": "\(r)"]) }
        }
    }

    /// Live drag: at most one setRect in flight; the newest rect wins.
    private func pushRect(_ id: String, _ r: CGRect) {
        if jsBusy { jsPending = (id, r); return }
        jsBusy = true
        let t0 = CACurrentMediaTime()
        webView.callAsyncJavaScript("return LHCanvas.setRect(id, x, y, w, h)",
                                    arguments: ["id": id, "x": Double(r.minX), "y": Double(r.minY), "w": Double(r.width), "h": Double(r.height)],
                                    in: nil, in: .page) { [weak self] _ in
            guard let self else { return }
            self.dragJsMs.append((CACurrentMediaTime() - t0) * 1000)
            self.jsBusy = false
            if let p = self.jsPending { self.jsPending = nil; self.pushRect(p.0, p.1) }
        }
    }

    // MARK: Gestures

    /// Where the finger landed (page pt). The pan only recognises after ~10 pt of slop, so hit-testing and
    /// the drag offset use this point: the element then stays exactly under the finger, with no jump.
    private var touchDown: CGPoint?

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if g === movePan { touchDown = touch.location(in: pageView) }
        return true
    }

    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard g === movePan else { return true }
        let p = touchDown ?? g.location(in: pageView)
        let tol = 22 / max(scrollView.zoomScale, 0.1)
        if let id = selectedID, let r = doc.rect(id: id) {
            let corners = [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY),
                           CGPoint(x: r.minX, y: r.maxY), CGPoint(x: r.maxX, y: r.maxY)]
            if let i = corners.firstIndex(where: { hypot($0.x - p.x, $0.y - p.y) <= tol }) {
                let type = doc.elements[doc.index(of: id)!]["type"] as? String ?? ""
                drag = (id, .resize(i), r, type == "text" ? nil : r.width / max(r.height, 1))
                return true
            }
        }
        guard let id = doc.element(at: p), let r = doc.rect(id: id) else { return false }
        drag = (id, .move, r, nil)
        select(id)
        return true
    }

    @objc private func handlePan(_ g: UIPanGestureRecognizer) {
        guard let d = drag else { return }
        let now = g.location(in: pageView), from = touchDown ?? now
        let t = CGPoint(x: now.x - from.x, y: now.y - from.y)
        var r = d.start
        switch d.kind {
        case .move:
            r = r.offsetBy(dx: t.x, dy: t.y)
        case .resize(let c):
            let left = c == 0 || c == 2, top = c == 0 || c == 1
            var x0 = r.minX, y0 = r.minY, x1 = r.maxX, y1 = r.maxY
            if left { x0 = min(x0 + t.x, x1 - 16) } else { x1 = max(x1 + t.x, x0 + 16) }
            if top { y0 = min(y0 + t.y, y1 - 16) } else { y1 = max(y1 + t.y, y0 + 16) }
            if let a = d.aspect {   // images, SVG and snippets keep their aspect ratio; width leads
                let h = (x1 - x0) / a
                if top { y0 = y1 - h } else { y1 = y0 + h }
            }
            r = CGRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
        }
        switch g.state {
        case .changed:
            doc.setRect(id: d.id, r)
            selection.rect = doc.rect(id: d.id)
            pushRect(d.id, doc.rect(id: d.id)!)
        case .ended:
            doc.setRect(id: d.id, r)
            let final = doc.rect(id: d.id)!
            selection.rect = final
            pushRect(d.id, final)
            do { try doc.save() } catch { showToast("save failed: \(error)") }
            let kind: String
            if case .resize(let c) = d.kind { kind = "resize\(c)" } else { kind = "move" }
            lastDrag = ["id": d.id, "kind": kind, "from": rectArray(d.start), "to": rectArray(final), "translation": [Double(t.x), Double(t.y)]] as [String: Any]
            drag = nil
        case .cancelled, .failed:
            doc.setRect(id: d.id, d.start)
            selection.rect = d.start
            pushRect(d.id, d.start)
            drag = nil
        default: break
        }
    }

    @objc private func handleTap(_ g: UITapGestureRecognizer) {
        let p = g.location(in: pageView)
        guard let id = doc.element(at: p), let i = doc.index(of: id) else { return select(nil) }
        select(id)
        let e = doc.elements[i]
        if e["type"] as? String == "snippet", let a = e["anchor"] as? [String: Any] {
            // The reader would navigate here (S4 `navigate`); the spike reports it.
            lastSnippetTap = ["id": id, "anchor": a] as [String: Any]
            let rect = (a["rect"] as? [Any] ?? []).map { "\($0)" }.joined(separator: ", ")
            showToast("Snippet \(id) → \(a["source"] ?? "?") p.\(a["page"] ?? "?") [\(rect)]")
            bridge.emit("snippet_tapped", ["id": id, "anchor": a] as [String: Any])
        }
    }

    func select(_ id: String?) {
        selectedID = id
        selection.zoom = scrollView.zoomScale
        selection.rect = id.flatMap { doc.rect(id: $0) }
    }

    func showToast(_ s: String) {
        toast.text = "  \(s)  "
        toast.accessibilityLabel = s
        toast.alpha = 1
        UIView.animate(withDuration: 0.3, delay: 3, options: []) { self.toast.alpha = 0 }
    }

    // MARK: Bridge (AI panel)

    private func registerBridge() {
        bridge.on("canvas_get") { [weak self] _ in
            guard let self else { throw Bridge.Failure(code: "gone", message: "") }
            return ["doc": self.doc.json]
        }
        bridge.on("canvas_add") { [weak self] payload in
            guard let self else { throw Bridge.Failure(code: "gone", message: "") }
            let e: [String: Any]
            do { e = try self.doc.add(payload) } catch let err as CanvasDocument.Invalid {
                self.lastAdd = ["error": err.message]
                throw Bridge.Failure(code: "bad_payload", message: err.message)
            }
            try self.doc.save()
            await self.updateWeb()
            self.lastAdd = e
            return ["element": e, "id": e["id"] ?? ""] as [String: Any]
        }
    }

    // MARK: Ink (S1 InkStore rules: .pkdrawing now, PNG + JSON debounced in the background)

    private func loadInk() {
        guard let d = inkStore.load(0) else { return }
        ink.drawing = d
        if inkStore.pngIsStale(0) { inkStore.savePNG(d, pageIndex: 0, pageSize: doc.size) }
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        inkStore.saveDrawing(canvasView.drawing, pageIndex: 0)
        pngWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.flushInk() }
        pngWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: w)
    }

    @objc func flushInk() {
        guard doc != nil else { return }
        pngWork?.cancel()
        pngWork = nil
        inkStore.saveDrawing(ink.drawing, pageIndex: 0)
        inkStore.savePNG(ink.drawing, pageIndex: 0, pageSize: doc.size)
    }
}

func rectArray(_ r: CGRect) -> [Double] { [r.minX, r.minY, r.width, r.height].map { (Double($0) * 100).rounded() / 100 } }

/// Selection outline + corner handles, drawn in page coordinates at a constant on-screen size.
final class SelectionOverlay: UIView {
    private let outline = CAShapeLayer()
    private let handles = CAShapeLayer()
    var rect: CGRect? { didSet { redraw() } }
    var zoom: CGFloat = 1 { didSet { if oldValue != zoom { redraw() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        outline.fillColor = nil
        outline.strokeColor = UIColor.systemBlue.cgColor
        handles.fillColor = UIColor.white.cgColor
        handles.strokeColor = UIColor.systemBlue.cgColor
        layer.addSublayer(outline)
        layer.addSublayer(handles)
    }

    required init?(coder: NSCoder) { fatalError() }

    private func redraw() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        guard let r = rect else { outline.path = nil; handles.path = nil; return }
        let z = max(zoom, 0.1)
        outline.lineWidth = 1.5 / z
        outline.lineDashPattern = [NSNumber(value: Double(6 / z)), NSNumber(value: Double(4 / z))]
        outline.path = UIBezierPath(rect: r).cgPath
        handles.lineWidth = 1.5 / z
        let s = 10 / z
        let p = UIBezierPath()
        for c in [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY), CGPoint(x: r.minX, y: r.maxY), CGPoint(x: r.maxX, y: r.maxY)] {
            p.append(UIBezierPath(rect: CGRect(x: c.x - s / 2, y: c.y - s / 2, width: s, height: s)))
        }
        handles.path = p.cgPath
    }
}
