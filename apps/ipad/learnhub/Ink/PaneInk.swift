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
/// the size doesn't change; at most `commitWait` when the size never comes to match).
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
    /// The report the canvas's drawing was assembled for: each layer's strokes sit at its surface's origin in it
    /// (content px / scale). Every drawing <-> layer conversion goes through it.
    private(set) var asm: InkScrollerReport
    /// A report that is `asm` scaled by `gestureScale` about a point and moved by `shift` px (a zoom gesture's CSS
    /// transform on the page layer) is shown by scaling the canvas view the same way, as the page layer is scaled:
    /// its drawing, zoom and rendered tiles stay as they are, and the canvas grows (in its own units) to cover the
    /// pane when scaled down. Re-assembling on every step (a new drawing makes PencilKit drop its tiles) and setting
    /// `zoomScale` step by step (its tiles then come back at mixed scales, in the wrong places, or not at all) both
    /// left the ink missing or misplaced while a zoom-out gesture ran. The settled layout re-assembles once.
    private(set) var gestureScale: CGFloat = 1
    private(set) var shift: CGPoint = .zero
    private(set) var rescaleCount = 0
    private var settleWork: DispatchWorkItem?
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
    /// What the pane did lately (wall-clock time, event), for the UI tests' settle timelines.
    private(set) var trace: [(Double, String)] = []
    func note(_ e: @autoclosure () -> String) {
        guard AppConfig.isUITest else { return }
        trace.append((Date().timeIntervalSince1970, e()))
        if trace.count > 600 { trace.removeFirst(trace.count - 600) }
    }
    /// Strokes in the canvas's drawing that aren't where the last assembly or split put them (debug).
    var strayCanvasStrokes: Int {
        var pool = assembled
        var n = 0
        for st in canvas.drawing.strokes {
            let sig = StrokeSig(st)
            if var ls = pool[sig], !ls.isEmpty { ls.removeFirst(); pool[sig] = ls } else { n += 1 }
        }
        return n
    }

    init(controller: InkController, report: InkScrollerReport) {
        self.controller = controller
        id = report.id
        self.report = report
        asm = report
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
        canvas.layer.anchorPoint = .zero   // scaled about the container's origin (layoutCanvas)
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
        // a stroke still running (the note closed under the Pencil): end it before its recognizer leaves the host
        let rec = canvas.drawingGestureRecognizer
        if rec.state != .possible { rec.isEnabled = false }
        rec.view?.removeGestureRecognizer(rec)
        container.removeFromSuperview()
    }

    var drawingRecognizer: UIGestureRecognizer { canvas.drawingGestureRecognizer }
    var isDrawing: Bool { [.began, .changed].contains(canvas.drawingGestureRecognizer.state) }

    /// The drawing recognizer says a stroke is running but no Pencil is down (its end was lost): every other gesture
    /// in the window waits behind it, so fingers neither scroll nor tap anywhere, through a reload of the page, until
    /// the next Pencil stroke ends it. Cancel it and show the layers as they are.
    func releaseStuckStroke() {
        let rec = canvas.drawingGestureRecognizer
        guard [.began, .changed].contains(rec.state) else { return }
        rec.isEnabled = false
        rec.isEnabled = true
        stuckReleases += 1
        if let p = pending { pending = nil; apply(p, force: false) }
        assemble()
    }
    private(set) var stuckReleases = 0

    // MARK: layout

    /// A new report for this scroller. Applied now, or in the commit that shows it.
    func update(_ r: InkScrollerReport) {
        resolveScrollView(for: r)
        let sameGeometry = r.scale == report.scale && r.surfaces.map(\.rect) == report.surfaces.map(\.rect) && r.surfaces.map(\.layer) == report.surfaces.map(\.layer)
        note("update s=\(r.scale) same=\(sameGeometry) content=\(r.content) sv=\(svState) drawing=\(isDrawing)")
        if sameGeometry {
            // the frame moved, the file list changed or the size grew: nothing on screen jumps
            apply(r, force: false)
            return
        }
        pending = r
        pendingTicks = 0
        pendingSince = Date()
        if !isDrawing, let sv = scrollView, matches(sv.contentSize, r.content), !matches(sv.contentSize, report.content) {
            applyPending()   // WebKit was faster than the message
        } else {
            controller.needTicks()
        }
    }

    /// How long a new layout whose content size changes waits for WebKit to show it. A zoom's commit re-renders every
    /// page, and WebKit's layer tree commit with the new layout can come well after the report: 0.13 s+ in the
    /// simulator, longer on the device. Applied before it, the ink sits where the new layout puts the pages, over the
    /// old frame (the zoom gesture's scaled pages), until WebKit catches up — the device's "right while pinching, off
    /// the page once the zoom settles". The old layout stays correct meanwhile; this only bounds a size that never
    /// comes to match.
    static let commitWait: TimeInterval = 2.0

    /// Display-link tick while a layout is pending: content size still the old one → wait for WebKit's commit (KVO
    /// applies it in that commit; `commitWait` at most); no size change → two frames.
    func tick() -> Bool {
        guard let p = pending else { return false }
        if isDrawing { return true }   // applied once the stroke has ended
        pendingTicks += 1
        if liveScrollView == nil { resolveScrollView(for: p) }
        let sizeChanges = !matches(p.content, report.content)
        let waited = Date().timeIntervalSince(pendingSince)
        if sizeChanges, let sv = liveScrollView {
            // KVO applies it in the commit; this is the fallback
            if !matches(sv.contentSize, p.content), waited < Self.commitWait { return true }
        } else if sizeChanges, overflows(p), waited < Self.commitWait {
            return true   // WebKit makes the scroll view with the commit that shows this layout (found above, then KVO)
        } else if pendingTicks < 2 {
            return true   // nothing to wait for: WebKit commits within a frame or two of the message
        }
        applyPending()
        return false
    }

    /// The scroll view again (WebKit may have made or dropped it with the new layout), then the offset.
    private func resync() {
        resolveScrollView(for: report)
        sync()
    }

    private func overflows(_ r: InkScrollerReport) -> Bool { r.content.width > r.rect.width + 1 || r.content.height > r.rect.height + 1 }

    /// Every half second (InkController): the scroll view WebKit shows for this scroller is the one followed. WebKit
    /// drops it when the content stops overflowing (zoomed out until every page fits) and makes a new one when it
    /// overflows again, in a commit after the report; KVO on a dropped scroll view, or none, and the ink no longer
    /// scrolled with the page until the next re-layout (device: "the marks do not scroll with the page").
    func recheckScrollView() {
        guard pending == nil else { return }   // tick resolves it while a layout waits
        let before = scrollView
        resolveScrollView(for: report)
        if scrollView !== before || (scrollView == nil && overflows(report)) {
            if scrollView !== before { scrollViewChanges += 1; note("scroll view changed: \(svState)") }
            sync()
        }
    }
    private(set) var scrollViewChanges = 0

    private func applyPending() {
        guard let p = pending else { return }
        resolveScrollView(for: p)
        pending = nil
        lastApplyDelay = Date().timeIntervalSince(pendingSince)
        if let sv = scrollView, !matches(p.content, report.content), !matches(sv.contentSize, p.content) {
            earlyApplies += 1   // laid out for a frame WebKit hasn't shown yet: the ink is off the page until it does
            note("early apply s=\(p.scale) content=\(p.content) sv=\(svState) after=\(lastApplyDelay)")
        }
        note("applyPending s=\(p.scale) after=\(lastApplyDelay)")
        apply(p, force: false)
    }

    private(set) var earlyApplies = 0
    private var lastSvSize: CGSize = .zero

    private func matches(_ a: CGSize, _ b: CGSize) -> Bool { abs(a.width - b.width) < 1.5 && abs(a.height - b.height) < 1.5 }

    /// Applies a report: frame, zoom, content size, offset, the layers and their strokes.
    func apply(_ r: InkScrollerReport, force: Bool) {
        let old = report
        report = r
        note("apply s=\(r.scale) force=\(force) sv=\(svState)")
        layoutFrame()
        let z = r.scale
        var moved = force || old.scale != r.scale || old.surfaces != r.surfaces
        settleWork?.cancel()
        if moved, !force, let t = uniformShift(r) {
            // the assembled layout, scaled and moved: scale the canvas view, keep its drawing and tiles
            gestureScale = r.scale / asm.scale
            shift = t
            moved = false
            rescaleCount += 1
            note("rescale k=\(gestureScale) shift=\(t)")
            layoutCanvas()
            if abs(gestureScale - 1) > 1e-4 || abs(t.x) > 0.01 || abs(t.y) > 0.01 {
                // settled like this (a lone page zoomed, no re-layout follows): draw it sharp at this scale
                let w = DispatchWorkItem { [weak self] in if self?.isDrawing == false { self?.assemble() } }
                settleWork = w
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4, execute: w)
            }
        } else if moved {
            gestureScale = 1   // assembled below, at this report's origins and zoom
            shift = .zero
            if abs(canvas.zoomScale - z) > 1e-6 { canvas.zoomScale = z }
            layoutCanvas()
        }
        updateContentSize()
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
        if moved {
            assemble()
            // a re-layout was seen (the 4k zoom-out in CI before the fix) to leave the canvas at the scroll offset the
            // pane had before it for good: follow the scroller again once WebKit's commits around it are done
            for d in [0.1, 0.5] { DispatchQueue.main.asyncAfter(deadline: .now() + d) { [weak self] in self?.resync() } }
        }
        appliedSeq += 1
        controller.paneApplied(self)
    }

    /// If `r` lays the surfaces of `asm` out scaled by r.scale / asm.scale and translated by one vector, that
    /// vector (content px); nil when anything else changed.
    func uniformShift(_ r: InkScrollerReport) -> CGPoint? {
        guard !AppConfig.inkNoRescale, !r.surfaces.isEmpty, r.surfaces.count == asm.surfaces.count else { return nil }
        let m = r.scale / asm.scale
        var t: CGPoint?
        for (a, b) in zip(asm.surfaces, r.surfaces) {
            guard a.layer == b.layer, abs(b.rect.width - a.rect.width * m) < 0.75, abs(b.rect.height - a.rect.height * m) < 0.75 else { return nil }
            let tt = CGPoint(x: b.rect.minX - a.rect.minX * m, y: b.rect.minY - a.rect.minY * m)
            if let t0 = t {
                if abs(t0.x - tt.x) > 0.5 || abs(t0.y - tt.y) > 0.5 { return nil }
            } else {
                t = tt
            }
        }
        return t
    }

    /// The canvas content covers the assembled content, every surface and the part of the canvas on screen
    /// (canvas px at the assembled zoom).
    private func updateContentSize() {
        let a = asm, off = canvasOffset(), b = canvas.bounds.size
        var w = max(a.content.width, a.rect.width, off.x + b.width), h = max(a.content.height, a.rect.height, off.y + b.height)
        for s in a.surfaces { w = max(w, s.rect.maxX); h = max(h, s.rect.maxY) }
        let size = CGSize(width: ceil(w), height: ceil(h))
        if canvas.contentSize.width < size.width - 0.5 || canvas.contentSize.height < size.height - 0.5 || (gestureScale == 1 && shift == .zero && canvas.contentSize != size) {
            canvas.contentSize = size
        }
    }

    /// The canvas view over the container: unscaled at rest; during a zoom gesture scaled by `gestureScale` about the
    /// container's origin, its bounds grown or shrunk so that it still covers the container exactly.
    private func layoutCanvas() {
        let k = gestureScale
        let size = CGSize(width: container.bounds.width / k, height: container.bounds.height / k)
        if canvas.bounds.size != size { canvas.bounds.size = size }
        if canvas.layer.position != .zero { canvas.layer.position = .zero }
        let t = k == 1 ? CGAffineTransform.identity : CGAffineTransform(scaleX: k, y: k)
        if canvas.transform != t { canvas.transform = t }
    }

    /// The canvas offset that puts the assembled drawing where the page layer is now.
    private func canvasOffset() -> CGPoint {
        let o = liveScrollView?.contentOffset ?? report.scroll
        return CGPoint(x: (o.x - shift.x) / gestureScale, y: (o.y - shift.y) / gestureScale)
    }

    /// Where a layer's strokes start in canvas (drawing) coordinates.
    func origin(_ layer: String) -> CGPoint? {
        asm.surfaces.first { $0.layer == layer }.map { asm.origin($0) }
    }

    /// The container covers the scrollport, in the host view's coordinates.
    func layoutFrame() {
        guard let web = controller.webView else { return }
        let main = web.scrollView.contentOffset
        let f = CGRect(x: web.frame.minX + report.rect.minX - main.x, y: web.frame.minY + report.rect.minY - main.y,
                       width: report.rect.width, height: report.rect.height)
        if container.frame != f { container.frame = f }
        layoutCanvas()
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
        if let sv = scrollView, sv.contentSize != lastSvSize {
            lastSvSize = sv.contentSize
            note("sv size=\(sv.contentSize) off=\(sv.contentOffset) pending=\(pending.map { "\($0.content)" } ?? "none")")
        }
        if let p = pending, !isDrawing, let sv = scrollView, matches(sv.contentSize, p.content), !matches(p.content, report.content) {
            applyPending()   // the commit with the new layout: same transaction
            return
        }
        sync()
    }

    /// Copies the scroller's offset onto the canvas. Called synchronously from KVO, in the same run-loop turn and
    /// Core Animation transaction as the scroll change itself.
    func sync() {
        let off = canvasOffset()
        if canvas.contentOffset != off { canvas.contentOffset = off }
        if gestureScale != 1 || shift != .zero { updateContentSize() }
        syncCount += 1
    }

    var hasPending: Bool { pending != nil }
    private var svState: String { scrollView.map { "\($0.contentSize) off=\($0.contentOffset)" } ?? "nil" }

    /// Scroll offset in effect (native scroll view, else the reported one).
    var offset: CGPoint { liveScrollView?.contentOffset ?? report.scroll }
    /// The scroller's native scroll view while WebKit still shows it (it drops it when the content stops overflowing,
    /// e.g. zoomed out until every page fits; its last offset then means nothing).
    private var liveScrollView: UIScrollView? { scrollView.flatMap { $0.window != nil ? $0 : nil } }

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
        settleWork?.cancel()
        if asm != report || shift != .zero || gestureScale != 1 {
            asm = report
            shift = .zero
            gestureScale = 1
            if abs(canvas.zoomScale - report.scale) > 1e-6 { canvas.zoomScale = report.scale }
            layoutCanvas()
            updateContentSize()
            sync()
        }
        for s in report.surfaces {
            guard let l = controller.layers.existing(report.project, s.layer), !l.isEmpty else { continue }
            let o = asm.origin(s)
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
        let drawing = PKDrawing(strokes: strokes)
        note("assemble s=\(report.scale) zoom=\(canvas.zoomScale) strokes=\(strokes.count) off=\(canvas.contentOffset) size=\(canvas.contentSize)")
        isLoading = true
        canvas.drawing = drawing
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
                guard let self, !self.isDrawing, self.container.window != nil, self.gestureScale == 1 else { return }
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

    func canvasViewDidFinishRendering(_ canvasView: PKCanvasView) {
        note("rendered")
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !isLoading else { return }
        note("drawingDidChange strokes=\(canvasView.drawing.strokes.count)")
        split(canvasView.drawing)
    }



    func canvasViewDidEndUsingTool(_ canvasView: PKCanvasView) {
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.isDrawing else { return }
            if self.pending != nil { self.applyPending() }   // a new layout that came in during the stroke
            if self.needsAssemble { self.assemble() }
        }
    }

    /// Splits the canvas's strokes back into layers and saves every layer that changed.
    ///
    /// Strokes leave a layer only through the eraser or the lasso, and only from a layer on screen: those are the
    /// only ways a person removes ink. A drawing that drops strokes in any other way (PencilKit ending a stroke it had
    /// lost track of, on a drawing it held from before the last assembly) would otherwise empty pages nobody touched
    /// and delete their files. Then the layer keeps its strokes, gets only the new ones, and the canvas is assembled
    /// again from the layers.
    private func split(_ d: PKDrawing) {
        var pool = assembled
        var byLayer: [String: [PKStroke]] = [:]
        var fresh: [String: [(PKStroke, StrokeSig)]] = [:]   // not in the canvas as assembled: drawn, moved, cut
        var sigs: [String: [StrokeSig]] = [:]
        for st in d.strokes {
            let sig = StrokeSig(st)
            var layer: String?
            if var ls = pool[sig], !ls.isEmpty { layer = ls.removeFirst(); pool[sig] = ls }
            let isNew = layer == nil
            if layer == nil { layer = surface(for: st)?.layer }
            guard let layer else { continue }
            byLayer[layer, default: []].append(st)
            if isNew { fresh[layer, default: []].append((st, sig)) }
            sigs[layer, default: []].append(sig)
        }
        let removes = Self.toolRemovesStrokes(controller.tool.tool)
        var changes: [(InkLayer, PKDrawing, PKDrawing)] = []
        var refused = false
        for name in Set(byLayer.keys).union(layerSigs.keys) {
            let new = sigs[name] ?? []
            let old = layerSigs[name] ?? []
            guard new != old else { continue }
            guard let s = report.surfaces.first(where: { $0.layer == name }), let o = origin(name) else { continue }
            let back = CGAffineTransform(translationX: -o.x, y: -o.y)
            let toLayer = { (st: PKStroke) -> PKStroke in var c = st; c.transform = c.transform.concatenating(back); return c }
            let l = controller.layers.layer(report.project, name)
            var strokes = (byLayer[name] ?? []).map(toLayer)
            if Self.losesStrokes(old: old, new: new), !(removes && onScreen(name)) {
                refused = true
                refusedSplits += 1
                // the layer as it is, plus what was drawn; what was "lost" stays expected in the canvas
                let added = fresh[name] ?? []
                sigs[name] = old + added.map(\.1)
                strokes = l.drawing.strokes + added.map { toLayer($0.0) }
                if added.isEmpty { continue }
            }
            if case .page = l.kind { l.pageSize = CGSize(width: s.rect.width / report.scale, height: s.rect.height / report.scale) }
            l.observe(self) { [weak self] _ in self?.layerChanged() }
            changes.append((l, l.drawing, PKDrawing(strokes: strokes)))
        }
        // the new state is what is assembled now
        assembled = [:]
        for (name, ss) in sigs { for s in ss { assembled[s, default: []].append(name) } }
        layerSigs = sigs
        if refused {
            // the canvas lacks strokes its layers have: show the layers again once no stroke is running
            needsAssemble = true
            DispatchQueue.main.async { [weak self] in if self?.isDrawing == false { self?.assemble() } }
        }
        guard !changes.isEmpty else { return }
        for (l, _, after) in changes { l.set(after, from: refused ? nil : self) }
        controller.recordUndo(changes.map { ($0.0, $0.1, $0.2) })
        container.um.removeAllActions()
    }
    private(set) var refusedSplits = 0

    /// The tools that take strokes away: the eraser, and the lasso (it moves, cuts and deletes). Pen and highlighter
    /// only add.
    nonisolated static func toolRemovesStrokes(_ tool: String) -> Bool { tool == "eraser" || tool == "lasso" }

    /// Whether `new` lacks a stroke of `old` (both multisets).
    nonisolated static func losesStrokes(old: [StrokeSig], new: [StrokeSig]) -> Bool {
        var left: [StrokeSig: Int] = [:]
        for s in new { left[s, default: 0] += 1 }
        for s in old {
            guard let n = left[s], n > 0 else { return true }
            left[s] = n - 1
        }
        return false
    }

    /// Whether a layer's surface is (partly) in the part of the canvas on screen, where a Pencil can reach it.
    func onScreen(_ layer: String) -> Bool {
        guard let s = asm.surfaces.first(where: { $0.layer == layer }), let o = origin(layer) else { return false }
        let z = max(canvas.zoomScale, 0.0001), off = canvas.contentOffset, b = canvas.bounds.size
        let visible = CGRect(x: off.x / z, y: off.y / z, width: b.width / z, height: b.height / z).insetBy(dx: -24 / z, dy: -24 / z)
        return visible.intersects(CGRect(origin: o, size: CGSize(width: s.rect.width / asm.scale, height: s.rect.height / asm.scale)))
    }

    /// The surface under a stroke's centre (canvas coordinates), else the nearest one.
    private func surface(for st: PKStroke) -> InkScrollerReport.Surface? {
        let b = st.renderBounds
        guard !b.isNull, !b.isInfinite else { return report.surfaces.first }
        let c = CGPoint(x: b.midX, y: b.midY)
        var best: (InkScrollerReport.Surface, CGFloat)?
        for s in report.surfaces {
            guard let o = origin(s.layer) else { continue }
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
        guard report.surfaces.contains(where: { $0.layer == layer }), let o = origin(layer) else { return .null }
        let z = canvas.zoomScale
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
