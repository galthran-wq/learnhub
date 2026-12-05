import PencilKit
import UIKit
import WebKit

/// The ink layout of one scroll container, as the web app reports it (`ink_layout`, contract 11 §iPad bridge).
/// All lengths are CSS px = pt (the app's page zoom is 1).
struct InkScrollerReport: Equatable {
    struct Surface: Equatable {
        let layer: String      // base path of the layer's files
        let rect: CGRect       // content px
    }
    let id: String
    let project: String
    let rect: CGRect           // scrollport, viewport px
    let content: CGSize
    let scroll: CGPoint
    let scale: CGFloat         // px per layer pt
    let zoomable: Bool
    let surfaces: [Surface]    // book pages and notes
    let shas: [String: String]?

    init?(_ o: [String: Any]) {
        func r(_ v: Any?) -> CGRect? {
            guard let a = v as? [NSNumber], a.count == 4 else { return nil }
            return CGRect(x: a[0].doubleValue, y: a[1].doubleValue, width: a[2].doubleValue, height: a[3].doubleValue)
        }
        guard let id = o["id"] as? String, let project = o["project"] as? String, let rect = r(o["rect"]),
              let c = o["content"] as? [NSNumber], c.count == 2, let s = o["scroll"] as? [NSNumber], s.count == 2,
              let scale = (o["scale"] as? NSNumber)?.doubleValue, scale > 0 else { return nil }
        self.id = id
        self.project = project
        self.rect = rect
        content = CGSize(width: c[0].doubleValue, height: c[1].doubleValue)
        scroll = CGPoint(x: s[0].doubleValue, y: s[1].doubleValue)
        self.scale = scale
        zoomable = (o["zoomable"] as? Bool) ?? false
        var out: [Surface] = []
        if let pages = o["pages"] as? [String: Any], let prefix = pages["prefix"] as? String,
           let first = (pages["first"] as? NSNumber)?.intValue, let rects = pages["rects"] as? [NSNumber] {
            var i = 0
            while i + 3 < rects.count {
                let n = first + i / 4
                out.append(Surface(layer: prefix + String(format: "%04d", n),
                                   rect: CGRect(x: rects[i].doubleValue, y: rects[i + 1].doubleValue, width: rects[i + 2].doubleValue, height: rects[i + 3].doubleValue)))
                i += 4
            }
        }
        for sf in (o["surfaces"] as? [[String: Any]]) ?? [] {
            if let l = sf["layer"] as? String, let rr = r(sf["rect"]) { out.append(Surface(layer: l, rect: rr)) }
        }
        surfaces = out
        shas = o["shas"] as? [String: String]
    }

    /// Where each surface starts in canvas (drawing) coordinates: content px / scale.
    func origin(_ s: Surface) -> CGPoint { CGPoint(x: s.rect.minX / scale, y: s.rect.minY / scale) }
}

/// A view with its own undo manager: PencilKit registers its undo actions with the canvas's responder chain, and
/// each pane clears them when it re-assembles (the app's own undo works on layers, see InkController).
final class PaneInkView: UIView {
    let um = UndoManager()
    override var undoManager: UndoManager? { um }
}

/// The ink over one scroll container of the web app (a reader pane or a note), spike/decision 0023.
///
/// A `PKCanvasView` the size of the scrollport sits over the web view, clipped to it. Its drawing holds the strokes of
/// every layer laid out in the scroller, translated to *canvas coordinates* (content px / scale), and it copies the
/// scroller's native scroll view (WebKit's `WKChildScrollView` for an `overflow: auto` element) from KVO,
/// synchronously, so ink and page move in the same Core Animation transaction (spike S8's overlay, per pane). Its
/// `zoomScale` is the reader's zoom, so PencilKit renders the strokes at screen resolution: sharp at every zoom.
///
/// A new layout (zoom, spread, Pages flip) is applied in the commit that shows it: the report arrives before
/// WebKit's layer tree commit, so it waits until the native scroll view's content size matches (or two frames when
/// the size doesn't change, at most 0.3 s).
///
/// Edits are split back into layers: unchanged strokes keep their layer; new or changed strokes go to the surface
/// under their centre (else the nearest one). Each changed layer is saved.
@MainActor
final class PaneInk: NSObject, PKCanvasViewDelegate {
    unowned let controller: InkController
    let id: String
    let container = PaneInkView()
    let canvas = PKCanvasView()
    private(set) var report: InkScrollerReport
    private var pending: InkScrollerReport?
    private var pendingTicks = 0
    private var pendingSince = Date()
    private(set) weak var scrollView: UIScrollView?
    private var kvo: [NSKeyValueObservation] = []
    private var isLoading = false
    /// Layer of each stroke now in the canvas (strokes keyed by signature; a multiset).
    private var assembled: [StrokeSig: [String]] = [:]
    /// Layer → its strokes' signatures in the canvas, as assembled.
    private var layerSigs: [String: [StrokeSig]] = [:]
    private var needsAssemble = false
    private(set) var syncCount = 0
    private(set) var assembleCount = 0
    private(set) var appliedSeq = 0
    var lastApplyDelay: TimeInterval = 0

    init(controller: InkController, report: InkScrollerReport) {
        self.controller = controller
        id = report.id
        self.report = report
        super.init()
        container.clipsToBounds = true
        container.backgroundColor = .clear
        container.isOpaque = false
        container.isUserInteractionEnabled = false
        container.overrideUserInterfaceStyle = .light   // white paper: never invert ink for dark mode
        container.accessibilityIdentifier = "inkPane"
        container.tintColor = UIColor(red: 0.706, green: 0.325, blue: 0.035, alpha: 1)   // the app accent (terracotta #b45309): lasso handles
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.overrideUserInterfaceStyle = .light
        canvas.isScrollEnabled = false
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.bouncesZoom = false
        canvas.minimumZoomScale = 0.05
        canvas.maximumZoomScale = 20
        canvas.delegate = self
        canvas.isUserInteractionEnabled = false
        canvas.accessibilityIdentifier = "inkCanvas"
        container.addSubview(canvas)
    }

    /// The container goes over the web view; the drawing recognizer onto the host (an ancestor of both, as in S8), so
    /// every touch still reaches WebKit and only the Pencil draws.
    func attach(to host: UIView, above web: UIView) {
        host.insertSubview(container, aboveSubview: web)
        host.addGestureRecognizer(canvas.drawingGestureRecognizer)
        apply(report, force: true)
    }

    /// Lasso: the canvas takes its recognizer back and receives touches itself (PencilKit's selection lives in the
    /// canvas); fingers don't scroll this pane meanwhile.
    func setLasso(_ own: Bool) {
        let rec = canvas.drawingGestureRecognizer
        if own, rec.view !== canvas { canvas.addGestureRecognizer(rec) }
        if !own, rec.view !== controller.host, let host = controller.host { host.addGestureRecognizer(rec) }
        canvas.isUserInteractionEnabled = own
        container.isUserInteractionEnabled = own
    }
    var lassoOwns: Bool { canvas.isUserInteractionEnabled }

    func detach() {
        kvo = []
        for l in currentLayers() { l.unobserve(self) }
        for l in currentLayers() { l.flushIfDirty() }
        canvas.drawingGestureRecognizer.view?.removeGestureRecognizer(canvas.drawingGestureRecognizer)
        container.removeFromSuperview()
    }

    var drawingRecognizer: UIGestureRecognizer { canvas.drawingGestureRecognizer }
    var isDrawing: Bool { [.began, .changed].contains(canvas.drawingGestureRecognizer.state) }

    // MARK: layout

    /// A new report for this scroller. Applied now, or in the commit that shows it.
    func update(_ r: InkScrollerReport) {
        resolveScrollView(for: r)
        let sameGeometry = r.scale == report.scale && r.surfaces.map(\.rect) == report.surfaces.map(\.rect) && r.surfaces.map(\.layer) == report.surfaces.map(\.layer)
        if sameGeometry {
            // the frame moved, the file list changed or the size grew: nothing on screen jumps
            apply(r, force: false)
            return
        }
        pending = r
        pendingTicks = 0
        pendingSince = Date()
        if let sv = scrollView, matches(sv.contentSize, r.content), !matches(sv.contentSize, report.content) {
            applyPending()   // WebKit was faster than the message
        } else {
            controller.needTicks()
        }
    }

    /// Display-link tick while a layout is pending: content size still the old one → wait (≤ 0.3 s).
    func tick() -> Bool {
        guard let p = pending else { return false }
        pendingTicks += 1
        if scrollView == nil { resolveScrollView(for: p) }
        let sizeChanges = !matches(p.content, report.content)
        if sizeChanges, let sv = scrollView {
            // KVO applies it in the commit; this is the fallback
            if !matches(sv.contentSize, p.content), Date().timeIntervalSince(pendingSince) < 0.3 { return true }
        } else if pendingTicks < 2 {
            return true   // nothing to wait for: WebKit commits within a frame or two of the message
        }
        applyPending()
        return false
    }

    private func applyPending() {
        guard let p = pending else { return }
        pending = nil
        lastApplyDelay = Date().timeIntervalSince(pendingSince)
        apply(p, force: false)
    }

    private func matches(_ a: CGSize, _ b: CGSize) -> Bool { abs(a.width - b.width) < 1.5 && abs(a.height - b.height) < 1.5 }

    /// Applies a report: frame, zoom, content size, offset, the layers and their strokes.
    func apply(_ r: InkScrollerReport, force: Bool) {
        let old = report
        report = r
        layoutFrame()
        let z = r.scale
        if abs(canvas.zoomScale - z) > 1e-6 { canvas.zoomScale = z }
        let size = CGSize(width: max(r.content.width, r.rect.width), height: max(r.content.height, r.rect.height))
        if canvas.contentSize != size { canvas.contentSize = size }
        sync()
        // layers: observe the ones laid out here; make the ones with ink exist
        let layers = currentLayers(create: true)
        for l in layers {
            l.observe(self) { [weak self] _ in self?.layerChanged() }
            if case .page = l.kind, let s = r.surfaces.first(where: { $0.layer == l.base }) {
                l.pageSize = CGSize(width: s.rect.width / z, height: s.rect.height / z)
            }
        }
        if let shas = r.shas {
            for s in r.surfaces where shas[s.layer] != nil || controller.layers.existing(r.project, s.layer) != nil {
                controller.layers.layer(r.project, s.layer).sync(remote: shas[s.layer])
            }
        }
        let moved = force || old.scale != r.scale || old.surfaces != r.surfaces
        if moved { assemble() }
        appliedSeq += 1
        controller.paneApplied(self)
    }

    /// The container covers the scrollport, in the host view's coordinates.
    func layoutFrame() {
        guard let web = controller.webView else { return }
        let main = web.scrollView.contentOffset
        let f = CGRect(x: web.frame.minX + report.rect.minX - main.x, y: web.frame.minY + report.rect.minY - main.y,
                       width: report.rect.width, height: report.rect.height)
        if container.frame != f { container.frame = f }
        if canvas.frame != container.bounds { canvas.frame = container.bounds }
    }

    /// The scroll view WebKit made for this scroller: a UIScrollView inside the web view whose frame is the
    /// scrollport. None while the content doesn't overflow (then the reported offset holds).
    func resolveScrollView(for r: InkScrollerReport) {
        guard let web = controller.webView else { return }
        if let sv = scrollView, sv.window != nil, matchesFrame(sv, r, web) { return }
        var found: UIScrollView?
        func walk(_ v: UIView) {
            if found != nil { return }
            for s in v.subviews {
                if let sv = s as? UIScrollView, sv !== web.scrollView, !(sv is PKCanvasView), matchesFrame(sv, r, web) { found = sv; return }
                walk(s)
            }
        }
        walk(web.scrollView)
        guard found !== scrollView else { return }
        scrollView = found
        kvo = []
        guard let sv = found else { return }
        let fire: (UIScrollView) -> Void = { [weak self] _ in
            if Thread.isMainThread { MainActor.assumeIsolated { self?.scrolled() } } else { DispatchQueue.main.async { self?.scrolled() } }
        }
        controller.applyScrollPolicy(to: self)
        kvo = [
            sv.observe(\.contentOffset, options: []) { s, _ in fire(s) },
            sv.observe(\.contentSize, options: []) { s, _ in fire(s) },
            sv.observe(\.bounds, options: []) { s, _ in fire(s) },
        ]
        controller.keepPencilOutOfWebKit()
    }

    private func matchesFrame(_ sv: UIScrollView, _ r: InkScrollerReport, _ web: WKWebView) -> Bool {
        let f = sv.convert(sv.bounds, to: web)
        let main = web.scrollView.contentOffset
        let want = r.rect.offsetBy(dx: -main.x, dy: -main.y)
        return abs(f.minX - want.minX) < 2 && abs(f.minY - want.minY) < 2 && abs(f.width - want.width) < 2 && abs(f.height - want.height) < 2
    }

    private func scrolled() {
        if let p = pending, let sv = scrollView, matches(sv.contentSize, p.content), !matches(p.content, report.content) {
            applyPending()   // the commit with the new layout: same transaction
            return
        }
        sync()
    }

    /// Copies the scroller's offset onto the canvas. Called synchronously from KVO, in the same run-loop turn and
    /// Core Animation transaction as the scroll change itself.
    func sync() {
        let off = scrollView?.contentOffset ?? report.scroll
        if canvas.contentOffset != off { canvas.contentOffset = off }
        syncCount += 1
    }

    /// Scroll offset in effect (native scroll view, else the reported one).
    var offset: CGPoint { scrollView?.contentOffset ?? report.scroll }

    // MARK: strokes

    /// The layers laid out here that have (or may get) ink.
    func currentLayers(create: Bool = false) -> [InkLayer] {
        let lib = controller.layers
        var out: [InkLayer] = []
        var local = Set<String>()
        if create {
            // folders of laid-out layers that have local drawings (scanned once per apply)
            let folders = Set(report.surfaces.map { ($0.layer as NSString).deletingLastPathComponent })
            for f in folders { local.formUnion(lib.localLayers(report.project, folder: f)) }
        }
        for s in report.surfaces {
            if let l = lib.existing(report.project, s.layer) { out.append(l); continue }
            if create, report.shas?[s.layer] != nil || local.contains(s.layer) { out.append(lib.layer(report.project, s.layer)) }
        }
        return out
    }

    private func layerChanged() {
        if isDrawing { needsAssemble = true; return }
        assemble()
    }

    /// Rebuilds the canvas drawing from the layers laid out here.
    func assemble() {
        var strokes: [PKStroke] = []
        assembled = [:]
        layerSigs = [:]
        for s in report.surfaces {
            guard let l = controller.layers.existing(report.project, s.layer), !l.isEmpty else { continue }
            let o = report.origin(s)
            let t = CGAffineTransform(translationX: o.x, y: o.y)
            var sigs: [StrokeSig] = []
            for var st in l.drawing.strokes {
                st.transform = st.transform.concatenating(t)
                let sig = StrokeSig(st)
                assembled[sig, default: []].append(s.layer)
                sigs.append(sig)
                strokes.append(st)
            }
            layerSigs[s.layer] = sigs
        }
        isLoading = true
        canvas.drawing = PKDrawing(strokes: strokes)
        isLoading = false
        container.um.removeAllActions()
        needsAssemble = false
        assembleCount += 1
        refreshRender()
    }

    /// S1: a drawing set while zoomed may not be drawn until the canvas re-renders (seen in CI right after the
    /// first assembly); a zoom and offset nudge forces it. Twice, since the first can land before PencilKit's own
    /// layout pass.
    func refreshRender() {
        for delay in [0.0, 0.08, 0.35] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, !self.isDrawing, self.container.window != nil else { return }
                let z = self.canvas.zoomScale, o = self.canvas.contentOffset
                self.canvas.zoomScale = z * 1.001
                self.canvas.contentOffset = CGPoint(x: o.x, y: o.y + 0.5)
                self.canvas.zoomScale = z
                self.canvas.setNeedsLayout()
                self.canvas.layoutIfNeeded()
                self.sync()
            }
        }
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !isLoading else { return }
        split(canvasView.drawing)
    }

    func canvasViewDidEndUsingTool(_ canvasView: PKCanvasView) {
        if needsAssemble { DispatchQueue.main.async { [weak self] in if self?.isDrawing == false { self?.assemble() } } }
    }

    /// Splits the canvas's strokes back into layers and saves every layer that changed.
    private func split(_ d: PKDrawing) {
        var pool = assembled
        var byLayer: [String: [PKStroke]] = [:]
        var sigs: [String: [StrokeSig]] = [:]
        for st in d.strokes {
            let sig = StrokeSig(st)
            var layer: String?
            if var ls = pool[sig], !ls.isEmpty { layer = ls.removeFirst(); pool[sig] = ls }
            if layer == nil { layer = surface(for: st)?.layer }
            guard let layer else { continue }
            byLayer[layer, default: []].append(st)
            sigs[layer, default: []].append(sig)
        }
        var changes: [(InkLayer, PKDrawing, PKDrawing)] = []
        for name in Set(byLayer.keys).union(layerSigs.keys) {
            let new = sigs[name] ?? []
            guard new != (layerSigs[name] ?? []) else { continue }
            guard let s = report.surfaces.first(where: { $0.layer == name }) else { continue }
            let o = report.origin(s)
            let back = CGAffineTransform(translationX: -o.x, y: -o.y)
            let strokes = (byLayer[name] ?? []).map { st -> PKStroke in var c = st; c.transform = c.transform.concatenating(back); return c }
            let l = controller.layers.layer(report.project, name)
            if case .page = l.kind { l.pageSize = CGSize(width: s.rect.width / report.scale, height: s.rect.height / report.scale) }
            l.observe(self) { [weak self] _ in self?.layerChanged() }
            changes.append((l, l.drawing, PKDrawing(strokes: strokes)))
        }
        // the new state is what is assembled now
        assembled = [:]
        for (name, ss) in sigs { for s in ss { assembled[s, default: []].append(name) } }
        layerSigs = sigs
        guard !changes.isEmpty else { return }
        for (l, _, after) in changes { l.set(after, from: self) }
        controller.recordUndo(changes.map { ($0.0, $0.1, $0.2) })
        container.um.removeAllActions()
    }

    /// The surface under a stroke's centre (canvas coordinates), else the nearest one.
    private func surface(for st: PKStroke) -> InkScrollerReport.Surface? {
        let b = st.renderBounds
        guard !b.isNull, !b.isInfinite else { return report.surfaces.first }
        let c = CGPoint(x: b.midX, y: b.midY)
        var best: (InkScrollerReport.Surface, CGFloat)?
        for s in report.surfaces {
            let o = report.origin(s)
            let r = CGRect(origin: o, size: CGSize(width: s.rect.width / report.scale, height: s.rect.height / report.scale))
            if r.contains(c) { return s }
            let dx = max(r.minX - c.x, 0, c.x - r.maxX), dy = max(r.minY - c.y, 0, c.y - r.maxY)
            let dist = hypot(dx, dy)
            if best == nil || dist < best!.1 { best = (s, dist) }
        }
        return best?.0
    }

    // MARK: geometry for routing and tests

    /// Whether a point (host view coordinates) is over this scroller's ink area.
    func contains(_ p: CGPoint) -> Bool { container.superview != nil && container.frame.contains(p) }

    /// A layer rect (layer pt) → window, through the ink canvas.
    func canvasToWindow(_ layer: String, _ r: CGRect) -> CGRect {
        guard let s = report.surfaces.first(where: { $0.layer == layer }) else { return .null }
        let o = report.origin(s), z = canvas.zoomScale
        // a scroll view's own coordinates are its content's (bounds.origin = contentOffset)
        return canvas.convert(CGRect(x: (o.x + r.minX) * z, y: (o.y + r.minY) * z, width: r.width * z, height: r.height * z), to: nil)
    }
}

/// Identifies a stroke across splits and re-assembly: same path (creation date, point count), same transform.
struct StrokeSig: Hashable {
    let date: Double
    let count: Int
    let t: [Double]

    init(_ s: PKStroke) {
        date = s.path.creationDate.timeIntervalSinceReferenceDate
        count = s.path.count
        let m = s.transform
        t = [m.a, m.b, m.c, m.d, m.tx, m.ty].map { (Double($0) * 1000).rounded() / 1000 }
    }
}
