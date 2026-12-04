import PencilKit
import UIKit
import WebKit

/// Native Pencil ink over a note open in a web panel (decision 0017, contract §Notes "Note ink" and §iPad
/// bridge "Native note ink"; spike S8, the "overlay" architecture).
///
/// The web app lays the note out as the whole document (720 px viewport, column at the origin) when the shell
/// says `lhHost.noteInk`, and reports it with `note_view {path}`. This layer then puts a viewport-sized
/// `PKCanvasView` over the web view and copies the web view's scroll view (zoomScale, contentOffset,
/// contentSize) onto it from KVO, synchronously, so ink and text move in the same Core Animation transaction and
/// PencilKit renders at the on-screen resolution. Strokes are stored in note coordinates (NoteGeometry).
///
/// Input routing:
/// - The canvas itself takes no touches. Its `drawingGestureRecognizer` sits on the panel's view, an ancestor of
///   the web view, and with `.pencilOnly` accepts only the Pencil. Every touch is hit-tested into WebKit, so
///   fingers scroll, place the caret, select and type.
/// - WebKit's own recognizers (and the scroll view's pan and pinch) don't accept the Pencil. WebKit adds some
///   lazily, so this is re-applied when the editor gains focus or the keyboard shows.
/// - A Scribble interaction that never begins sits on WebKit's content view, so the Pencil never turns into text.
/// - With the lasso tool the canvas takes its recognizer back and becomes interactive and first responder (a
///   plain PKCanvasView's configuration; PencilKit's selection lives inside the canvas).
/// - "Pencil selects" (⌘⇧D): the canvas takes nothing, and the Pencil is given back to WebKit.
///
/// Saving (0006): the `.pkdrawing` is written locally on every change. After a pause it is queued in the outbox,
/// then the PNG (banded) and the sidecar are rendered in the background and queued after it.
@MainActor
final class NoteInkLayer: NSObject, PKCanvasViewDelegate, PKToolPickerObserver, UIScribbleInteractionDelegate {
    let ctx: ProjectContext
    /// `notes/…/<slug>.md`
    let notePath: String
    let paths: (drawing: String, png: String, json: String)
    let store: InkStore
    let canvas = PKCanvasView()
    private(set) weak var panel: WebPanelController?
    private let pickerAnchor = ToolPickerAnchor()
    private var kvo: [NSKeyValueObservation] = []
    /// Recognizers we took the Pencil from (given back in "Pencil selects" and on detach).
    private let pencilless = NSHashTable<UIGestureRecognizer>.weakObjects()
    private var scribble: (view: UIView, interaction: UIScribbleInteraction)?
    private var listeners: [UUID] = []
    private var observers: [NSObjectProtocol] = []
    private var uploadWork: DispatchWorkItem?
    private var isLoading = false
    private(set) var attached = false
    private(set) var mode: InputMode = .draw
    private(set) var dirty = false
    private(set) var inkExtentSent: CGFloat = -1
    private(set) var syncCount = 0
    private(set) var downloads = 0
    /// While the lasso is the tool, the canvas owns touches (fingers don't reach the text meanwhile).
    var lassoOwnsTouches = true
    /// Called when strokes, the server version or the input state change (UI-test status).
    var onChange: (() -> Void)?

    /// The server version of `.pkdrawing` our local file corresponds to (nil: none known).
    private(set) var serverSha: String? {
        get { try? String(contentsOf: shaURL, encoding: .utf8) }
        set {
            if let v = newValue { try? v.write(to: shaURL, atomically: true, encoding: .utf8) } else { try? FileManager.default.removeItem(at: shaURL) }
        }
    }
    private var shaURL: URL { URL(fileURLWithPath: store.drawingURL(0).path + ".server-sha") }

    init?(ctx: ProjectContext, panel: WebPanelController, notePath: String) {
        guard let p = NoteGeometry.inkPaths(note: notePath) else { return nil }
        self.ctx = ctx
        self.panel = panel
        self.notePath = notePath
        paths = p
        let base = String(notePath.dropLast(3))
        let folder = (base as NSString).deletingLastPathComponent
        let slug = (base as NSString).lastPathComponent
        store = InkStore(directory: ctx.projectDir.appendingPathComponent(folder, isDirectory: true), layer: slug)
        store.layerSpace = "note column (top-left origin)"
        store.renderBand = NoteGeometry.renderBand
        super.init()
    }

    var webView: WKWebView? { panel?.webView }
    private var host: UIView? { panel?.view }
    var picker: PKToolPicker { InkToolPalette.picker }

    /// WebKit's content view (its bounds are CSS px; the scroll view zooms it).
    var contentView: UIView? {
        webView?.scrollView.subviews.first { NSStringFromClass(type(of: $0)).contains("WKContentView") }
    }

    // MARK: attach / detach

    func attach(mode: InputMode) {
        guard !attached, let panel, let webView = panel.webView, let host = panel.view else { return }
        attached = true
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
        canvas.accessibilityIdentifier = "noteInk"
        canvas.translatesAutoresizingMaskIntoConstraints = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        host.insertSubview(canvas, aboveSubview: webView)
        NSLayoutConstraint.activate([
            canvas.topAnchor.constraint(equalTo: webView.topAnchor),
            canvas.bottomAnchor.constraint(equalTo: webView.bottomAnchor),
            canvas.leadingAnchor.constraint(equalTo: webView.leadingAnchor),
            canvas.trailingAnchor.constraint(equalTo: webView.trailingAnchor),
        ])
        pickerAnchor.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
        pickerAnchor.isUserInteractionEnabled = false
        host.addSubview(pickerAnchor)
        host.addGestureRecognizer(canvas.drawingGestureRecognizer)
        canvas.isUserInteractionEnabled = false

        if let d = store.load(0) { setDrawing(d) }
        picker.addObserver(canvas)
        picker.addObserver(self)
        canvas.tool = picker.selectedTool
        observeScroll()

        let nc = NotificationCenter.default
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
            observers.append(nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.flushIfDirty() }
            })
        }
        observers.append(nc.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.webChanged() }
        })
        listeners.append(ctx.onFileChanged { [weak self] path, _, _, device in
            guard let self, path == self.paths.drawing, device != self.ctx.device else { return }
            Task { await self.syncFromServer() }
        })
        listeners.append(ctx.onSent { [weak self] item in self?.sent(item) })
        let k = UUID()
        ctx.onReconnect[k] = { [weak self] in
            guard let self else { return }
            Task { await self.syncFromServer() }
        }
        listeners.append(k)

        applyInputPolicy(mode)
        webChanged()
        // ink saved locally but never rendered or sent (the app was killed): finish the job
        if store.pngIsStale(0), !canvas.drawing.strokes.isEmpty { flush() }
        Task { await syncFromServer() }
    }

    /// Flushes unsent ink and takes the layer off the panel.
    func detach() {
        guard attached else { return }
        flushIfDirty()
        attached = false
        kvo = []
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
        for l in listeners { ctx.removeListener(l) }
        listeners = []
        givePencilBack()
        if let s = scribble { s.view.removeInteraction(s.interaction) }
        scribble = nil
        picker.setVisible(false, forFirstResponder: pickerAnchor)
        picker.setVisible(false, forFirstResponder: canvas)
        if let cv = contentView { picker.setVisible(false, forFirstResponder: cv) }
        picker.removeObserver(canvas)
        picker.removeObserver(self)
        canvas.drawingGestureRecognizer.view?.removeGestureRecognizer(canvas.drawingGestureRecognizer)
        canvas.removeFromSuperview()
        pickerAnchor.removeFromSuperview()
    }

    /// The web side (re)laid out the note (`note_view` again, a reload, the keyboard): WebKit may have new
    /// recognizers or a new content view.
    func webChanged() {
        guard attached else { return }
        if mode == .draw { keepPencilOutOfWebKit() }
        disableScribble()
        updateToolPicker()
        sendExtent(force: true)
        sync()
    }

    /// Shows the tool picker for this note when nothing else is focused (no reader on screen).
    func takeFocus() {
        guard attached, mode == .draw else { return }
        updateToolPicker()
        pickerAnchor.becomeFirstResponder()
    }

    // MARK: input

    func applyInputPolicy(_ m: InputMode) {
        mode = m
        guard attached, let webView else { return }
        let anyInput = AppConfig.anyInput
        let drawing = m == .draw
        canvas.drawingPolicy = anyInput ? .anyInput : .pencilOnly
        canvas.drawingGestureRecognizer.isEnabled = drawing
        // simulator tests: fingers draw (no Pencil there), so a drag must not scroll
        webView.scrollView.panGestureRecognizer.isEnabled = !(anyInput && drawing)
        webView.scrollView.pinchGestureRecognizer?.isEnabled = !(anyInput && drawing)
        if drawing { keepPencilOutOfWebKit() } else { givePencilBack() }
        toolChanged()
        updateToolPicker()
        onChange?()
    }

    /// Takes the Pencil away from every WebKit gesture recognizer (tap, selection, loupe, touch events) and the
    /// scroll view, so only the drawing recognizer reacts to it.
    func keepPencilOutOfWebKit() {
        guard let webView else { return }
        let pencil = NSNumber(value: UITouch.TouchType.pencil.rawValue)
        let drawingRec = canvas.drawingGestureRecognizer
        func walk(_ v: UIView) {
            guard v !== canvas else { return }
            for g in v.gestureRecognizers ?? [] where g !== drawingRec && g.allowedTouchTypes.contains(pencil) {
                g.allowedTouchTypes = g.allowedTouchTypes.filter { $0 != pencil }
                pencilless.add(g)
            }
            v.subviews.forEach(walk)
        }
        walk(webView)
    }

    /// "Pencil selects" and detach: WebKit gets the Pencil back (select text, place the caret).
    func givePencilBack() {
        let pencil = NSNumber(value: UITouch.TouchType.pencil.rawValue)
        for g in pencilless.allObjects where !g.allowedTouchTypes.contains(pencil) {
            g.allowedTouchTypes = g.allowedTouchTypes + [pencil]
        }
        pencilless.removeAllObjects()
    }

    var pencilFilteredCount: Int { pencilless.allObjects.count }

    private func disableScribble() {
        guard let cv = contentView, scribble?.view !== cv else { return }
        if let s = scribble { s.view.removeInteraction(s.interaction) }
        let i = UIScribbleInteraction(delegate: self)
        cv.addInteraction(i)
        scribble = (cv, i)
    }

    func scribbleInteraction(_ interaction: UIScribbleInteraction, shouldBeginAt location: CGPoint) -> Bool { false }

    var scribbleOff: Bool { scribble != nil && scribble?.view === contentView }

    /// Lasso: the canvas takes its drawing recognizer back and receives touches itself; otherwise the recognizer
    /// stays on the panel's view and the canvas is touch-transparent.
    func toolChanged() {
        guard attached, let host else { return }
        let own = mode == .draw && canvas.tool is PKLassoTool && lassoOwnsTouches
        let rec = canvas.drawingGestureRecognizer
        if own, rec.view !== canvas { canvas.addGestureRecognizer(rec) }
        if !own, rec.view !== host { host.addGestureRecognizer(rec) }
        canvas.isUserInteractionEnabled = own
        if own {
            // PencilKit's lasso selection (handles, drag, menu) needs the canvas to be first responder; keep the
            // palette up for it so the user can switch back.
            if !AppConfig.isUITest { picker.setVisible(true, forFirstResponder: canvas) }
            canvas.becomeFirstResponder()
        }
    }

    var lassoActive: Bool { canvas.isUserInteractionEnabled }

    func toolPickerSelectedToolDidChange(_ toolPicker: PKToolPicker) {
        DispatchQueue.main.async { [weak self] in self?.toolChanged() }
    }

    func updateToolPicker() {
        guard attached else { return }
        let show = mode == .draw && !AppConfig.isUITest
        picker.setVisible(show, forFirstResponder: pickerAnchor)
        picker.setVisible(show, forFirstResponder: canvas)
        if let cv = contentView { picker.setVisible(show, forFirstResponder: cv) }
    }

    // MARK: scroll / zoom sync

    private func observeScroll() {
        guard let sv = webView?.scrollView else { return }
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

    /// Applies the web view's scroll state to the ink layer. Called synchronously from KVO, in the same run-loop
    /// turn and Core Animation transaction as the scroll change itself.
    func sync() {
        guard attached, let sv = webView?.scrollView else { return }
        let z = sv.zoomScale
        guard z > 0, z.isFinite else { return }
        if abs(canvas.zoomScale - z) > 1e-6 { canvas.zoomScale = z }
        let size = NoteGeometry.canvasContentSize(webContentSize: sv.contentSize, zoom: z, inkBottom: inkBottom())
        if canvas.contentSize != size { canvas.contentSize = size }
        if canvas.contentOffset != sv.contentOffset { canvas.contentOffset = sv.contentOffset }
        syncCount += 1
    }

    var fitZoom: CGFloat { NoteGeometry.fitZoom(viewWidth: webView?.bounds.width ?? NoteGeometry.columnWidth) }

    /// Note rect -> window, through WebKit's content view (CSS px) = where the text is.
    func webToWindow(_ r: CGRect) -> CGRect {
        if let cv = contentView { return cv.convert(r, to: nil) }
        guard let sv = webView?.scrollView else { return .null }
        let z = sv.zoomScale
        return sv.convert(CGRect(x: r.minX * z, y: r.minY * z, width: r.width * z, height: r.height * z), to: nil)
    }

    /// Note rect -> window, through the ink canvas = where the ink is.
    func canvasToWindow(_ r: CGRect) -> CGRect {
        let z = canvas.zoomScale
        return canvas.convert(CGRect(x: r.minX * z, y: r.minY * z, width: r.width * z, height: r.height * z), to: nil)
    }

    /// Distance (window pt) between where the text layer and the ink layer put the same note points.
    func modelDrift(height: CGFloat) -> CGFloat {
        let r = CGRect(x: 0, y: 0, width: NoteGeometry.columnWidth, height: max(height, 100))
        let a = webToWindow(r), b = canvasToWindow(r)
        guard !a.isNull, !b.isNull else { return -1 }
        return NoteGeometry.drift([a.origin, CGPoint(x: a.maxX, y: a.maxY)], [b.origin, CGPoint(x: b.maxX, y: b.maxY)])
    }

    // MARK: ink

    func inkBottom() -> CGFloat {
        let d = canvas.drawing
        return d.strokes.isEmpty || d.bounds.isNull ? 0 : d.bounds.maxY
    }

    /// Replaces the strokes without treating it as an edit (loaded from disk or the server).
    func setDrawing(_ d: PKDrawing) {
        isLoading = true
        canvas.drawing = d
        isLoading = false
        sendExtent(force: false)
        sync()
        onChange?()
    }

    /// Tells the web how far down the ink goes (the note keeps writing room below it).
    func sendExtent(force: Bool) {
        let b = inkBottom()
        guard force || abs(b - inkExtentSent) > 1, let panel, panel.isLoaded else { return }
        inkExtentSent = b
        panel.bridge.emit("ink_extent", ["h": Double(b)])
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !isLoading else { return }
        dirty = true
        // .pkdrawing on disk at once (a few ms); upload, PNG and sidecar after a pause in writing
        store.saveDrawing(canvasView.drawing, pageIndex: 0)
        sendExtent(force: false)
        sync()
        uploadWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.flush() }
        uploadWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + AppConfig.inkUploadDelay, execute: w)
        onChange?()
    }

    func flushIfDirty() { if dirty || uploadWork != nil { flush() } }

    /// Queues the .pkdrawing first, then renders the PNG + sidecar in the background and queues them after it.
    /// No strokes left: the three files are deleted on the server. `rendered` runs once the PNG is written.
    func flush(rendered: (() -> Void)? = nil) {
        uploadWork?.cancel()
        uploadWork = nil
        dirty = false
        let d = canvas.drawing
        let p = ctx.project.id
        let outbox = ctx.outbox
        let paths = paths
        if let data = store.saveDrawing(d, pageIndex: 0) {
            outbox.enqueuePut(project: p, path: paths.drawing, data: data)
            let extent = NoteGeometry.inkExtent(strokeBounds: d.bounds)
            // captures the outbox, not self: the layer may be gone (pane closed) before the render finishes
            store.savePNG(d, pageIndex: 0, pageSize: extent) { png, json in
                if let png, let json {
                    outbox.enqueuePut(project: p, path: paths.png, data: png)
                    outbox.enqueuePut(project: p, path: paths.json, data: json)
                }
                rendered?()
            }
        } else {
            if serverSha != nil || !outbox.pending(project: p, path: paths.drawing).isEmpty {
                for path in [paths.drawing, paths.png, paths.json] { outbox.enqueueDelete(project: p, path: path) }
            }
            rendered?()
        }
        onChange?()
    }

    private func sent(_ item: OutboxItem) {
        guard item.project == ctx.project.id, item.path == paths.drawing else { return }
        serverSha = item.kind == .delete ? nil : ctx.transport.version(ctx.project.id, item.path)
        onChange?()
    }

    /// Takes the server's drawing when it changed there (another install, an undo) and nothing is waiting here;
    /// re-sends local ink the server never got.
    func syncFromServer() async {
        let p = ctx.project.id
        let entries: [TreeEntry]
        do { entries = try await ctx.api.tree(p, prefix: paths.drawing) } catch { return }
        guard attached else { return }
        for other in [paths.png, paths.json] {
            if let e = try? await ctx.api.tree(p, prefix: other).first(where: { $0.path == other }) {
                if ctx.outbox.pending(project: p, path: other).isEmpty { ctx.transport.setVersion(p, other, e.sha) }
            }
        }
        let busy = dirty || uploadWork != nil || !ctx.outbox.pending(project: p, path: paths.drawing).isEmpty
        guard !busy else { return }
        if let remote = entries.first(where: { $0.path == paths.drawing })?.sha {
            ctx.transport.setVersion(p, paths.drawing, remote)
            guard remote != serverSha else { return }
            guard let got = try? await ctx.api.getFile(p, paths.drawing), let d = try? PKDrawing(data: got.data) else { return }
            guard attached, !dirty, uploadWork == nil, ctx.outbox.pending(project: p, path: paths.drawing).isEmpty else { return }
            store.writeDownloaded(got.data, pageIndex: 0)
            serverSha = got.sha
            downloads += 1
            setDrawing(d)
            store.savePNG(d, pageIndex: 0, pageSize: NoteGeometry.inkExtent(strokeBounds: d.bounds))
        } else if serverSha != nil {
            // deleted on the server and not edited here since
            store.remove(0)
            serverSha = nil
            setDrawing(PKDrawing())
        } else if !canvas.drawing.strokes.isEmpty {
            flush()   // local ink the server never got
        }
    }
}
