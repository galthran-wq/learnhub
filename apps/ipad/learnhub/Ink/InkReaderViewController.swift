import PDFKit
import PencilKit
import UIKit

/// Launch arguments (also readable as UserDefaults keys):
///   -uiTestAnyInput      canvases accept finger input (simulator / XCUITest); PDF scrolling by drag is disabled
///   -uiTestDebug         shows the debug command field (dbgCmd) and output labels (dbgOut, dbgStatus); hides the tool picker
///   -uiTestResetInk      deletes the document's ink folder at launch
///   -inkScaleFix YES|NO  re-rasterise PencilKit layers at the on-screen magnification when zooming (default YES)
enum LaunchFlags {
    static let args = ProcessInfo.processInfo.arguments
    static var anyInput: Bool { args.contains("-uiTestAnyInput") }
    static var debug: Bool { args.contains("-uiTestDebug") }
    static var resetInk: Bool { args.contains("-uiTestResetInk") }
    static var noOverlays: Bool { args.contains("-noInkOverlays") }   // perf baseline: plain PDFView
    static var pool: Bool { args.contains("-inkPool") }               // A/B: re-target torn-down overlays (off by default: no measurable gain in S1)
    /// Sharp-ink-at-zoom (canvas zoomScale) is OFF by default: in the simulator it breaks the *live* stroke at
    /// high zoom (S1-RESULTS.md). Toggle in the app ("Sharp zoom ink") or with -inkScaleFix YES.
    static var scaleFix: Bool { UserDefaults.standard.object(forKey: "inkScaleFix") as? Bool ?? false }
}

/// Live ink on a continuously scrolling PDF: a `PDFView` with a `PKCanvasView` on every page
/// (`PDFPageOverlayViewProvider`, iOS 16+). Pencil draws, fingers scroll and zoom.
final class InkReaderViewController: UIViewController, PDFPageOverlayViewProvider, PKCanvasViewDelegate, PKToolPickerObserver {
    let documentURL: URL?
    let docID: String
    let pdfView = PDFView()
    private(set) var store: InkStore!
    private(set) var overlays: [Int: InkPageOverlay] = [:]
    let toolPicker = PKToolPicker()
    private let pickerAnchor = ToolPickerAnchor()
    var currentTool: PKTool = PKInkingTool(.pen, color: .black, width: 2)
    var anyInput = LaunchFlags.anyInput
    var scaleFix = LaunchFlags.scaleFix
    /// How to make PencilKit show strokes committed while zoomed: "drawing" | "zoom" | "none".
    var refreshMode = UserDefaults.standard.string(forKey: "inkRefresh") ?? "none"
    private var pngWork: [Int: DispatchWorkItem] = [:]
    private var pool: [InkPageOverlay] = []
    var overlaysReused = 0
    var debug: InkDebugController?

    // Lifecycle stats for the debug dump.
    var overlaysCreated = 0
    var overlaysEnded = 0
    var maxLiveOverlays = 0
    var createdPerPage: [Int: Int] = [:]

    init(documentURL: URL?, docID: String) {
        self.documentURL = documentURL
        self.docID = docID
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    var document: PDFDocument? { pdfView.document }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGray5
        store = InkStore(docID: docID, reset: LaunchFlags.resetInk)

        pdfView.translatesAutoresizingMaskIntoConstraints = false
        pdfView.accessibilityIdentifier = "pdfView"
        view.addSubview(pdfView)
        NSLayoutConstraint.activate([
            pdfView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            pdfView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            pdfView.topAnchor.constraint(equalTo: view.topAnchor),
            pdfView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        pdfView.displayMode = .singlePageContinuous
        pdfView.displayDirection = .vertical
        pdfView.usePageViewController(false)
        pdfView.autoScales = true
        // Must be set before the document so PDFKit asks for overlays for the first pages.
        if !LaunchFlags.noOverlays { pdfView.pageOverlayViewProvider = self }
        // Markup mode: PDFView stops using its own gestures (text selection etc.) on the page so the overlays get the Pencil.
        pdfView.isInMarkupMode = true
        if let url = documentURL, let doc = PDFDocument(url: url) {
            pdfView.document = doc
            pdfView.accessibilityValue = "pages:\(doc.pageCount)"
        } else {
            pdfView.accessibilityValue = "pages:0"
        }

        view.addSubview(pickerAnchor)
        toolPicker.addObserver(self)
        toolPicker.selectedTool = currentTool
        toolPicker.setVisible(true, forFirstResponder: pickerAnchor)

        if LaunchFlags.debug {
            debug = InkDebugController(reader: self)
            // Tests never query PDFKit's page/annotation accessibility elements; on link-heavy PDFs
            // (thinkpython2's index pages) XCUITest snapshots of them fail. Keep the PDFView element itself.
            pdfView.accessibilityElementsHidden = true
        }

        NotificationCenter.default.addObserver(self, selector: #selector(scaleFixToggled),
                                               name: .inkScaleFixChanged, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(scaleChanged),
                                               name: .PDFViewScaleChanged, object: pdfView)
        NotificationCenter.default.addObserver(self, selector: #selector(saveAll),
                                               name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(saveAll),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applyInputPolicy()
        showToolPicker(!LaunchFlags.debug)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let fit = pdfView.scaleFactorForSizeToFit
        if fit > 0 {
            pdfView.minScaleFactor = fit
            pdfView.maxScaleFactor = fit * 4
        }
    }

    func showToolPicker(_ on: Bool) {
        if on {
            toolPicker.setVisible(true, forFirstResponder: pickerAnchor)
            pickerAnchor.becomeFirstResponder()
        } else {
            toolPicker.setVisible(false, forFirstResponder: pickerAnchor)
            pickerAnchor.resignFirstResponder()
        }
    }

    // MARK: Input routing

    var pdfScrollView: UIScrollView? {
        func find(_ v: UIView) -> UIScrollView? {
            for s in v.subviews {
                if s is PKCanvasView { continue }
                if let sv = s as? UIScrollView { return sv }
                if let f = find(s) { return f }
            }
            return nil
        }
        return find(pdfView)
    }

    /// Device: Pencil draws, fingers scroll/zoom (PDF gestures accept direct touches only, so a Pencil
    /// stroke can never pan the PDF). -uiTestAnyInput: fingers draw and PDF drag-scrolling is off.
    func applyInputPolicy() {
        for o in overlays.values { o.canvas.drawingPolicy = anyInput ? .anyInput : .pencilOnly }
        let direct = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        if let sv = pdfScrollView {
            sv.panGestureRecognizer.allowedTouchTypes = direct
            sv.pinchGestureRecognizer?.allowedTouchTypes = direct
            sv.panGestureRecognizer.isEnabled = !anyInput
            sv.pinchGestureRecognizer?.isEnabled = !anyInput
        }
        for g in pdfView.gestureRecognizers ?? [] { g.allowedTouchTypes = direct }
    }

    // MARK: PDFPageOverlayViewProvider

    func pdfView(_ view: PDFView, overlayViewFor page: PDFPage) -> UIView? {
        guard let doc = view.document else { return nil }
        let idx = doc.index(for: page)
        if let existing = overlays[idx] { return existing }
        let overlay: InkPageOverlay
        if let i = pool.firstIndex(where: { $0.superview == nil }) {
            overlay = pool.remove(at: i)
            overlay.reuse(pageIndex: idx, pageSize: displaySize(of: page))
            overlaysReused += 1
        } else {
            overlay = InkPageOverlay(pageIndex: idx, pageSize: displaySize(of: page))
        }
        let canvas = overlay.canvas
        canvas.delegate = self
        canvas.drawingPolicy = anyInput ? .anyInput : .pencilOnly
        canvas.tool = currentTool
        overlay.isLoading = true
        if let d = store.load(idx) {
            canvas.drawing = d
            if store.pngIsStale(idx) { store.savePNG(d, pageIndex: idx, pageSize: overlay.pageSize) }
        }
        overlay.isLoading = false
        overlays[idx] = overlay
        overlaysCreated += 1
        createdPerPage[idx, default: 0] += 1
        maxLiveOverlays = max(maxLiveOverlays, overlays.count)
        return overlay
    }

    func pdfView(_ pdfView: PDFView, willDisplayOverlayView overlayView: UIView, for page: PDFPage) {
        guard let overlay = overlayView as? InkPageOverlay else { return }
        // PDFKit may re-show a cached overlay without asking for a new one.
        pool.removeAll { $0 === overlay }
        overlays[overlay.pageIndex] = overlay
        toolPicker.addObserver(overlay.canvas)
        overlay.canvas.tool = currentTool
        if scaleFix { DispatchQueue.main.async { self.updateRenderScale(overlay) } }
    }

    func pdfView(_ pdfView: PDFView, willEndDisplayingOverlayView overlayView: UIView, for page: PDFPage) {
        guard let overlay = overlayView as? InkPageOverlay else { return }
        toolPicker.removeObserver(overlay.canvas)
        if overlay.dirty { flushPage(overlay) }
        if overlays[overlay.pageIndex] === overlay { overlays[overlay.pageIndex] = nil }
        overlaysEnded += 1
        if LaunchFlags.pool && pool.count < 6 && !pool.contains(where: { $0 === overlay }) { pool.append(overlay) }
    }

    // MARK: Saving

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard let overlay = canvasView.inkOverlay, !overlay.isLoading else { return }
        overlay.dirty = true
        let mode = refreshMode
        DispatchQueue.main.async { overlay.refreshRender(mode: mode) }
        // .pkdrawing immediately (a few ms), PNG debounced.
        store.saveDrawing(canvasView.drawing, pageIndex: overlay.pageIndex)
        pngWork[overlay.pageIndex]?.cancel()
        let work = DispatchWorkItem { [weak self, weak overlay] in
            guard let self, let overlay else { return }
            self.flushPage(overlay)
        }
        pngWork[overlay.pageIndex] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: work)
    }

    func flushPage(_ overlay: InkPageOverlay) {
        pngWork[overlay.pageIndex]?.cancel()
        pngWork[overlay.pageIndex] = nil
        let d = overlay.canvas.drawing
        store.saveDrawing(d, pageIndex: overlay.pageIndex)
        store.savePNG(d, pageIndex: overlay.pageIndex, pageSize: overlay.pageSize)
        overlay.dirty = false
    }

    @objc func saveAll() {
        for o in overlays.values where o.dirty { flushPage(o) }
    }

    // MARK: Tools

    func toolPickerSelectedToolDidChange(_ toolPicker: PKToolPicker) {
        currentTool = toolPicker.selectedTool
        for o in overlays.values { o.canvas.tool = currentTool }
    }

    /// viaPicker: false keeps the exact width (the picker snaps widths to its presets).
    func setTool(_ tool: PKTool, viaPicker: Bool = true) {
        currentTool = tool
        if viaPicker { toolPicker.selectedTool = tool }
        for o in overlays.values { o.canvas.tool = tool }
    }

    // MARK: Zoom sharpness

    private var scaleWork: DispatchWorkItem?

    @objc private func scaleChanged() {
        guard scaleFix else { return }
        // Re-render once the zoom settles (PDFKit re-renders its own tiles the same way).
        scaleWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.updateAllRenderScales() }
        scaleWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: w)
    }

    @objc private func scaleFixToggled() {
        scaleFix = LaunchFlags.scaleFix
        if scaleFix { updateAllRenderScales() } else { resetRenderScale() }
    }

    func updateAllRenderScales() {
        for o in overlays.values { updateRenderScale(o) }
    }

    /// On-screen points per page point for this overlay.
    func magnification(_ o: InkPageOverlay) -> CGFloat {
        let r = o.convert(o.bounds, to: nil)
        return r.width / max(o.pageSize.width, 1)
    }

    func updateRenderScale(_ o: InkPageOverlay) {
        guard o.window != nil else { return }
        let m = magnification(o)
        guard m.isFinite, m > 0 else { return }
        o.setRenderMagnification(scaleFix ? m : 1)
    }

    func resetRenderScale() {
        for o in overlays.values { o.setRenderMagnification(1) }
    }
}

extension PKCanvasView {
    /// The page overlay hosting this canvas (the canvas sits inside the overlay's scaler view).
    var inkOverlay: InkPageOverlay? {
        var v = superview
        while let cur = v { if let o = cur as? InkPageOverlay { return o }; v = cur.superview }
        return nil
    }
}

extension Notification.Name {
    static let inkScaleFixChanged = Notification.Name("inkScaleFixChanged")
}

/// Invisible first responder that keeps the shared PKToolPicker visible no matter which page
/// overlays exist (overlays come and go while scrolling).
final class ToolPickerAnchor: UIView {
    override var canBecomeFirstResponder: Bool { true }
}
