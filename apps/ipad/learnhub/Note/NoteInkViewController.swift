import PencilKit
import UIKit
import WebKit

/// Where the PencilKit layer lives relative to the scrolling web view (S8 compares both).
enum NoteInkMode: String, CaseIterable {
    /// A viewport-sized PKCanvasView on top of the WKWebView. Its own zoomScale/contentOffset/contentSize are
    /// set from the web view's scroll view on every change (KVO, synchronous), so PencilKit renders at the
    /// on-screen resolution.
    case overlay
    /// A note-sized PKCanvasView added inside the web view's scroll view, above WebKit's content view,
    /// scaled by a transform: it scrolls with the content by construction, but is rasterised at 1 note pt.
    case content

    static var launch: NoteInkMode {
        let a = ProcessInfo.processInfo.arguments
        if let i = a.firstIndex(of: "-noteMode"), i + 1 < a.count, let m = NoteInkMode(rawValue: a[i + 1]) { return m }
        return NoteInkMode(rawValue: UserDefaults.standard.string(forKey: "noteMode") ?? "") ?? .overlay
    }
}

/// S8: a TipTap note (spikes/s8-note-ink/noteweb, bundled as `noteweb/`) in a WKWebView with native
/// PencilKit ink on top, in note coordinates (NoteGeometry). Pencil draws; fingers scroll, tap, select and
/// type in the web editor.
///
/// Input routing: the canvas itself never receives touches (`isUserInteractionEnabled = false`), and its
/// `drawingGestureRecognizer` is moved to `host`, an ancestor of the web view. Every touch is hit-tested to
/// WebKit's content view; the drawing recognizer on the ancestor sees it too, and with `.pencilOnly` it only
/// accepts the Pencil. All of WebKit's own recognizers (and the scroll view's pan/pinch) get `allowedTouchTypes`
/// without the Pencil, so the Pencil never scrolls, selects or taps text.
final class NoteInkViewController: UIViewController, PKCanvasViewDelegate, WKNavigationDelegate,
                                    UIScribbleInteractionDelegate, PKToolPickerObserver {
    let mode: NoteInkMode
    let host = UIView()
    private(set) var webView: WKWebView!
    let canvas = PKCanvasView()
    let bridge = Bridge()
    private(set) var store: NoteStore!
    var debug: NoteDebug?
    let toolPicker = PKToolPicker()
    private let pickerAnchor = ToolPickerAnchor()
    private var hostWidth: NSLayoutConstraint?
    private var kvo: [NSKeyValueObservation] = []

    private(set) var ready = false
    private(set) var loadMs = 0.0
    private(set) var inputAny = LaunchFlags.anyInput
    /// When the lasso tool is active, the canvas takes touches itself with its own drawing recognizer (the
    /// configuration of a plain PKCanvasView; PencilKit's selection handling lives inside the canvas).
    /// `-noteLassoOnHost` keeps the recognizer on `host` instead (A/B).
    var lassoInteractive = !ProcessInfo.processInfo.arguments.contains("-noteLassoOnHost")
    private(set) var syncCount = 0
    private(set) var syncMsMax = 0.0
    private(set) var pencilFiltered = 0
    private(set) var noteHeight: CGFloat = 0
    private(set) var inkExtentSent: CGFloat = -1
    private(set) var lastMeasure: [String: Any] = [:]
    private(set) var saveLog: [[String: Any]] = []
    private(set) var webEvents: [String: Int] = [:]
    private var pngWork: DispatchWorkItem?
    private var noteWork: DispatchWorkItem?
    private var t0 = CACurrentMediaTime()

    init(mode: NoteInkMode) {
        self.mode = mode
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGray5
        store = NoteStore(reset: ProcessInfo.processInfo.arguments.contains("-uiTestResetNote"))
        if LaunchFlags.debug { debug = NoteDebug(controller: self) }
        buildViews()
        routeInput()
        loadInk()
        registerBridge()
        applyInputPolicy(any: inputAny)
        observeScroll()
        t0 = CACurrentMediaTime()
        if let dir = Bundle.main.url(forResource: "noteweb", withExtension: nil) {
            webView.loadFileURL(dir.appendingPathComponent("host.html"), allowingReadAccessTo: dir)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(flushAll), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(flushAll), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(command(_:)), name: .noteCommand, object: nil)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard debug == nil else { return }
        toolPicker.addObserver(canvas)
        toolPicker.addObserver(self)
        toolPicker.setVisible(true, forFirstResponder: pickerAnchor)
        pickerAnchor.becomeFirstResponder()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        flushAll()
    }

    // MARK: Views

    private func buildViews() {
        let c = WKWebViewConfiguration()
        // iPad defaults to desktop-class browsing, which would ignore the fixed-width viewport.
        c.defaultWebpagePreferences.preferredContentMode = .mobile
        c.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: Bridge.name)
        webView = WKWebView(frame: .zero, configuration: c)
        webView.isOpaque = false
        webView.backgroundColor = .white
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isInspectable = true
        webView.navigationDelegate = self
        webView.accessibilityIdentifier = "noteWeb"
        bridge.webView = webView

        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.overrideUserInterfaceStyle = .light   // white paper: never invert ink for dark mode
        canvas.isScrollEnabled = false
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.bouncesZoom = false
        canvas.minimumZoomScale = 0.05
        canvas.maximumZoomScale = 20
        canvas.delegate = self
        canvas.tool = PKInkingTool(.pen, color: .black, width: 3)
        canvas.accessibilityIdentifier = "noteInk"

        host.backgroundColor = .white
        host.translatesAutoresizingMaskIntoConstraints = false
        host.accessibilityIdentifier = "noteHost"
        view.addSubview(pickerAnchor)
        view.addSubview(host)
        webView.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(webView)
        let safe = view.safeAreaLayoutGuide
        let top = debug.map { $0.bottomAnchor } ?? safe.topAnchor
        let fullWidth = host.widthAnchor.constraint(equalTo: safe.widthAnchor)
        fullWidth.priority = .defaultHigh
        hostWidth = host.widthAnchor.constraint(equalToConstant: 744)
        NSLayoutConstraint.activate([
            host.topAnchor.constraint(equalTo: top, constant: debug == nil ? 0 : 4),
            host.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            host.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor),
            fullWidth,
            webView.topAnchor.constraint(equalTo: host.topAnchor),
            webView.bottomAnchor.constraint(equalTo: host.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: host.trailingAnchor),
        ])
        switch mode {
        case .overlay:
            canvas.translatesAutoresizingMaskIntoConstraints = false
            host.addSubview(canvas)
            NSLayoutConstraint.activate([
                canvas.topAnchor.constraint(equalTo: webView.topAnchor),
                canvas.bottomAnchor.constraint(equalTo: webView.bottomAnchor),
                canvas.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
                canvas.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
            ])
        case .content:
            canvas.layer.anchorPoint = .zero
            canvas.bounds = CGRect(x: 0, y: 0, width: NoteGeometry.columnWidth, height: 1000)
            canvas.layer.position = .zero
            webView.scrollView.addSubview(canvas)
        }
    }

    /// Simulates a narrower iPad (744 = iPad mini portrait) or Split View; nil = full width.
    func setHostWidth(_ w: CGFloat?) {
        if let w { hostWidth?.constant = w; hostWidth?.isActive = true } else { hostWidth?.isActive = false }
        view.setNeedsLayout()
        view.layoutIfNeeded()
    }

    // MARK: Input

    private func routeInput() {
        host.addGestureRecognizer(canvas.drawingGestureRecognizer)
        canvas.isUserInteractionEnabled = false
    }

    /// Device: Pencil draws, fingers use the web editor. `any` (simulator tests): every touch draws, and the
    /// web view's pan/pinch are off so a drag draws instead of scrolling (as in S1).
    func applyInputPolicy(any: Bool) {
        inputAny = any
        canvas.drawingPolicy = any ? .anyInput : .pencilOnly
        webView.scrollView.panGestureRecognizer.isEnabled = !any
        webView.scrollView.pinchGestureRecognizer?.isEnabled = !any
    }

    /// WebKit's content view (its bounds are CSS px; the scroll view zooms it).
    var contentView: UIView? {
        webView.scrollView.subviews.first { NSStringFromClass(type(of: $0)).contains("WKContentView") }
    }

    /// Takes the Pencil away from every WebKit gesture recognizer (tap, selection, loupe, touch events) and the
    /// scroll view, so only the drawing recognizer reacts to it. WebKit adds some recognizers lazily, so this
    /// runs again whenever the editor gains focus.
    func keepPencilOutOfWebKit() {
        let pencil = NSNumber(value: UITouch.TouchType.pencil.rawValue)
        var n = 0
        func walk(_ v: UIView) {
            guard v !== canvas else { return }
            for g in v.gestureRecognizers ?? [] where g !== canvas.drawingGestureRecognizer {
                if g.allowedTouchTypes.contains(pencil) {
                    g.allowedTouchTypes = g.allowedTouchTypes.filter { $0 != pencil }
                    n += 1
                }
            }
            v.subviews.forEach(walk)
        }
        walk(webView)
        pencilFiltered += n
    }

    private var scribbleOff = false
    private func disableScribble() {
        guard !scribbleOff, let cv = contentView else { return }
        cv.addInteraction(UIScribbleInteraction(delegate: self))
        scribbleOff = true
    }

    func scribbleInteraction(_ interaction: UIScribbleInteraction, shouldBeginAt location: CGPoint) -> Bool { false }

    /// Lasso: with `lassoInteractive`, the canvas takes its drawing recognizer back and receives touches
    /// itself (PencilKit's selection handling lives inside the canvas), while fingers are blocked from the
    /// web view under it; otherwise the recognizer stays on `host`.
    func toolChanged() {
        let own = canvas.tool is PKLassoTool && lassoInteractive
        let rec = canvas.drawingGestureRecognizer
        if own, rec.view !== canvas { canvas.addGestureRecognizer(rec) }
        if !own, rec.view !== host { host.addGestureRecognizer(rec) }
        canvas.isUserInteractionEnabled = own
        // PencilKit's lasso selection (handles, drag, edit menu) only works while the canvas is first responder.
        if canvas.tool is PKLassoTool { canvas.becomeFirstResponder() }
    }

    func toolPickerSelectedToolDidChange(_ toolPicker: PKToolPicker) {
        DispatchQueue.main.async { self.toolChanged() }
    }

    // MARK: Scroll / zoom sync

    private func observeScroll() {
        let sv = webView.scrollView
        let fire: (UIScrollView) -> Void = { [weak self] _ in
            if Thread.isMainThread {
                MainActor.assumeIsolated { self?.sync() }
            } else {
                DispatchQueue.main.async { self?.sync() }
            }
        }
        kvo = [
            sv.observe(\.contentOffset, options: []) { s, _ in fire(s) },
            sv.observe(\.contentSize, options: []) { s, _ in fire(s) },
            sv.observe(\.zoomScale, options: []) { s, _ in fire(s) },
            sv.observe(\.bounds, options: []) { s, _ in fire(s) },
        ]
    }

    /// Applies the web view's scroll state to the ink layer. Called synchronously from KVO, i.e. in the same
    /// run-loop turn and Core Animation transaction as the scroll change itself.
    func sync() {
        let start = CACurrentMediaTime()
        let sv = webView.scrollView
        let z = sv.zoomScale
        guard z > 0 else { return }
        switch mode {
        case .overlay:
            if abs(canvas.zoomScale - z) > 1e-6 { canvas.zoomScale = z }
            let size = CGSize(width: max(sv.contentSize.width, NoteGeometry.columnWidth * z),
                              height: max(sv.contentSize.height, noteHeight * z))
            if canvas.contentSize != size { canvas.contentSize = size }
            if canvas.contentOffset != sv.contentOffset { canvas.contentOffset = sv.contentOffset }
        case .content:
            let h = max(noteHeight, sv.contentSize.height / z, 1)
            let b = CGRect(x: 0, y: 0, width: NoteGeometry.columnWidth, height: h)
            if canvas.bounds != b { canvas.bounds = b }
            let t = CGAffineTransform(scaleX: z, y: z)
            if canvas.transform != t { canvas.transform = t }
            if canvas.layer.position != .zero { canvas.layer.position = .zero }
            if sv.subviews.last !== canvas { sv.bringSubviewToFront(canvas) }
        }
        syncCount += 1
        syncMsMax = max(syncMsMax, (CACurrentMediaTime() - start) * 1000)
    }

    var fitZoom: CGFloat { NoteGeometry.fitZoom(viewWidth: webView.bounds.width) }

    /// Note rect -> window, through WebKit's content view (CSS px) = where the text is.
    func webToWindow(_ r: CGRect) -> CGRect {
        if let cv = contentView { return cv.convert(r, to: nil) }
        let z = webView.scrollView.zoomScale
        return webView.scrollView.convert(CGRect(x: r.minX * z, y: r.minY * z, width: r.width * z, height: r.height * z), to: nil)
    }

    /// Note rect -> window, through the ink canvas = where the ink is.
    func canvasToWindow(_ r: CGRect) -> CGRect {
        switch mode {
        case .overlay:
            let z = canvas.zoomScale
            return canvas.convert(CGRect(x: r.minX * z, y: r.minY * z, width: r.width * z, height: r.height * z), to: nil)
        case .content:
            return canvas.convert(r, to: nil)
        }
    }

    /// Distance (window pt) between where the text layer and the ink layer put the same note points.
    func modelDrift() -> CGFloat {
        let h = max(noteHeight, 100)
        let r = CGRect(x: 0, y: 0, width: NoteGeometry.columnWidth, height: h)
        let a = webToWindow(r), b = canvasToWindow(r)
        return NoteGeometry.drift([a.origin, CGPoint(x: a.maxX, y: a.maxY)], [b.origin, CGPoint(x: b.maxX, y: b.maxY)])
    }

    /// Same, from the presentation layers (what Core Animation is showing right now).
    func presentationDrift() -> CGFloat {
        let sv = webView.scrollView
        guard let a = sv.layer.presentation()?.bounds.origin else { return 0 }
        switch mode {
        case .overlay:
            guard let b = canvas.layer.presentation()?.bounds.origin else { return 0 }
            return hypot(a.x - b.x, a.y - b.y)
        case .content:
            return 0
        }
    }

    /// Zoom to `factor` x fit, keeping note point `p` (default: current centre) in the middle of the view.
    func zoom(factor: CGFloat, around p: CGPoint?) {
        let sv = webView.scrollView
        let b = sv.bounds.size
        let geo = NoteGeometry(zoom: sv.zoomScale, contentOffset: sv.contentOffset)
        let center = p ?? geo.notePoint(CGPoint(x: b.width / 2, y: b.height / 2))
        let target = min(max(fitZoom * factor, sv.minimumZoomScale), sv.maximumZoomScale)
        sv.setZoomScale(target, animated: false)
        var o = NoteGeometry.offset(showing: center, at: CGPoint(x: b.width / 2, y: b.height / 2), zoom: sv.zoomScale)
        o.x = min(max(o.x, 0), max(0, sv.contentSize.width - b.width))
        o.y = min(max(o.y, 0), max(0, sv.contentSize.height - b.height))
        sv.setContentOffset(o, animated: false)
    }

    /// Scroll so that note y is at the top of the view (clamped to the content).
    func scroll(toNoteY y: CGFloat, animated: Bool) {
        let sv = webView.scrollView
        let maxY = max(0, sv.contentSize.height - sv.bounds.height)
        sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: min(max(y * sv.zoomScale, 0), maxY)), animated: animated)
    }

    // MARK: Web

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let opts: [String: Any] = ["content": store.loadNote() ?? NSNull(), "editable": true, "inkExtent": Double(inkBottom())]
        webView.callAsyncJavaScript("return await LHNote.init(opts)", arguments: ["opts": opts], in: nil, in: .page) { [weak self] r in
            guard let self else { return }
            self.loadMs = (CACurrentMediaTime() - self.t0) * 1000
            if case .success(let v) = r, let m = v as? [String: Any] { self.took(m) }
            self.keepPencilOutOfWebKit()
            self.disableScribble()
            if self.debug == nil, let cv = self.contentView { self.toolPicker.setVisible(true, forFirstResponder: cv) }
            self.ready = true
            self.sync()
        }
    }

    private func took(_ m: [String: Any]) {
        lastMeasure = m
        if let h = m["height"] as? Double { noteHeight = CGFloat(h) }
    }

    func measure(_ done: @escaping ([String: Any]) -> Void) {
        guard ready else { return done(["ready": false]) }
        webView.callAsyncJavaScript("return LHNote.measure()", arguments: [:], in: nil, in: .page) { [weak self] r in
            if case .success(let v) = r, let d = v as? [String: Any] { self?.took(d); done(d) } else { done(["error": "\(r)"]) }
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

    private func registerBridge() {
        bridge.on("note_resized") { [weak self] p in
            guard let self else { return true }
            self.webEvents["note_resized", default: 0] += 1
            if let h = p["height"] as? Double { self.noteHeight = CGFloat(h); self.sync() }
            return true
        }
        bridge.on("note_changed") { [weak self] _ in
            guard let self else { return true }
            self.webEvents["note_changed", default: 0] += 1
            self.scheduleNoteSave()
            return true
        }
        bridge.on("note_focus") { [weak self] p in
            guard let self else { return true }
            self.webEvents["note_focus", default: 0] += 1
            if p["focused"] as? Bool == true { self.keepPencilOutOfWebKit() }
            return true
        }
    }

    private func scheduleNoteSave() {
        noteWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.saveNote(nil) }
        noteWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: w)
    }

    func saveNote(_ done: (() -> Void)?) {
        guard ready else { done?(); return }
        js("return LHNote.getJSON()") { [weak self] v in
            if let self, let v, !(v is NSNull) { self.store.saveNote(v) }
            done?()
        }
    }

    @objc private func command(_ n: Notification) {
        guard let c = n.object as? String else { return }
        switch c {
        case "insert": js("return await LHNote.insertAbove(n)", ["n": 5]) { _ in }
        case "pen": canvas.tool = PKInkingTool(.pen, color: .black, width: 3); toolChanged()
        case "lasso": canvas.tool = PKLassoTool(); toolChanged()
        default: break
        }
    }

    // MARK: Ink (0006 rules: .pkdrawing now, PNG + .ink.json debounced in the background)

    private func loadInk() {
        guard let d = store.ink.load(0) else { return }
        canvas.drawing = d
        if store.ink.pngIsStale(0) { store.ink.savePNG(d, pageIndex: 0, pageSize: NoteGeometry.inkExtent(strokeBounds: d.bounds)) }
    }

    func inkBottom() -> CGFloat {
        let b = canvas.drawing.bounds
        return b.isNull || canvas.drawing.strokes.isEmpty ? 0 : b.maxY
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        store.ink.saveDrawing(canvasView.drawing, pageIndex: 0)
        log("pkdrawing", ["strokes": canvasView.drawing.strokes.count])
        // The note grows to hold its ink (plus writing room below).
        let bottom = inkBottom()
        if abs(bottom - inkExtentSent) > 1, ready {
            inkExtentSent = bottom
            js("return LHNote.setInkExtent(h)", ["h": Double(bottom)]) { _ in }
        }
        pngWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.flushInk() }
        pngWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: w)
    }

    private func log(_ what: String, _ extra: [String: Any] = [:]) {
        var e = extra
        e["what"] = what
        e["t"] = ((CACurrentMediaTime() - t0) * 1000).rounded() / 1000
        saveLog.append(e)
        if saveLog.count > 200 { saveLog.removeFirst(saveLog.count - 200) }
    }

    @objc func flushAll() {
        flushInk()
        saveNote(nil)
    }

    func flushInk(completion: (() -> Void)? = nil) {
        pngWork?.cancel()
        pngWork = nil
        let d = canvas.drawing
        store.ink.saveDrawing(d, pageIndex: 0)
        let extent = NoteGeometry.inkExtent(strokeBounds: d.bounds)
        store.ink.savePNG(d, pageIndex: 0, pageSize: extent) { [weak self] in
            self?.log("png", ["h": Double(extent.height), "strokes": d.strokes.count])
            completion?()
        }
    }
}

extension Notification.Name {
    /// Toolbar -> note screen ("insert", "pen", "lasso").
    static let noteCommand = Notification.Name("lh.noteCommand")
}

/// Files of the S8 demo note: Documents/notes/s8/
///   s8-demo.note.json   the TipTap document (stand-in for the .md body; the format is not what S8 tests)
///   s8-demo.pkdrawing   ink, note coordinates (pt = CSS px, origin = note column top-left)
///   s8-demo.ink.png     PKDrawing.image([0, 0, 720, h], scale 3), light appearance
///   s8-demo.ink.json    {"layer": "s8-demo", "size": {"w": 720, "h": h, "unit": "pt"}, "scale": 3, ...}
final class NoteStore {
    static let slug = "s8-demo"
    let dir: URL
    let ink: InkStore
    var noteURL: URL { dir.appendingPathComponent("\(Self.slug).note.json") }
    private(set) var noteSaves = 0

    init(reset: Bool) {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        dir = docs.appendingPathComponent("notes", isDirectory: true).appendingPathComponent("s8", isDirectory: true)
        if reset { try? FileManager.default.removeItem(at: dir) }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        ink = InkStore(directory: dir, layer: Self.slug)
        ink.layerSpace = "note (top-left of the 720 pt note column, 1 pt = 1 CSS px)"
        ink.renderBand = 2000
    }

    func loadNote() -> Any? {
        guard let d = try? Data(contentsOf: noteURL) else { return nil }
        return try? JSONSerialization.jsonObject(with: d)
    }

    func saveNote(_ json: Any) {
        guard JSONSerialization.isValidJSONObject(json),
              let d = try? JSONSerialization.data(withJSONObject: json, options: [.sortedKeys]) else { return }
        try? d.write(to: noteURL, options: .atomic)
        noteSaves += 1
    }

    func files() -> [String: Any] {
        var list: [String: Any] = [:]
        let fm = FileManager.default
        for name in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] {
            let attrs = try? fm.attributesOfItem(atPath: dir.appendingPathComponent(name).path)
            let mtime = (attrs?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
            list[name] = ["bytes": (attrs?[.size] as? NSNumber)?.intValue ?? 0, "mtime": mtime] as [String: Any]
        }
        return list
    }
}
