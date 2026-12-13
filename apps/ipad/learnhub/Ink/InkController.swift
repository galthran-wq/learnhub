import PencilKit
import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// Native Pencil ink over the web app (decision 0023; contract 11 §iPad bridge "Ink").
///
/// - One `PaneInk` per ink scroller the web app reports (`ink_layout`): a reader pane or a note.
/// - Input routing. Fingers and the trackpad/mouse pointer always go to WebKit (scroll, select, tap). Every WebKit
///   gesture recognizer is made blind to the Pencil, so the Pencil never scrolls, selects or taps in WebKit itself.
///   Instead, at hit-testing time (`prepare(at:)`), the Pencil is routed to exactly one of:
///   - the drawing recognizer of the pane under it (pen, highlighter, eraser);
///   - our text-selection drag (the "Select text" tool), which the page carries out (`ink_select`);
///   - our tap, which the page turns into a click (`ink_tap`): anywhere outside the ink areas (toolbars, menus).
///   With the lasso the pane's canvas takes touches itself.
/// - Pinch is the web reader's own (touch events, a CSS transform while it runs); its reports move the ink with it.
/// - Undo works on layers (before/after drawings), so it survives re-layout; the strip's buttons drive it.
/// - The Pencil's double-tap and squeeze follow the user's system preference.
@MainActor
final class InkController: NSObject, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    weak var host: UIView?
    weak var webView: ShellWebView!
    let bridge: Bridge
    let layers: InkLayers
    private(set) var panes: [String: PaneInk] = [:]
    private(set) var occluders: [CGRect] = []
    private(set) var layoutSeq = 0
    private var link: CADisplayLink?

    // tools
    struct ToolState: Equatable { var tool = "pen"; var color = "#1c1917"; var width: CGFloat = 2; var eraser = "stroke" }
    private(set) var tool = ToolState()
    private var previousTool = "eraser"
    var isSelectTool: Bool { tool.tool == "select" }

    // undo (one entry per edit: every layer it changed, before and after)
    private var undoStack: [[(InkLayer, PKDrawing, PKDrawing)]] = []
    private var redoStack: [[(InkLayer, PKDrawing, PKDrawing)]] = []

    // recognizers
    let pinch = UIPinchGestureRecognizer()
    let pencilTap = UITapGestureRecognizer()
    let pencilSelect = UIPanGestureRecognizer()
    private var pinchPane: PaneInk?
    private let pencilless = NSHashTable<UIGestureRecognizer>.weakObjects()
    private var scribble: (view: UIView, interaction: UIScribbleInteraction)?
    private var observers: [NSObjectProtocol] = []
    var onChange: (() -> Void)?

    // Pencil activity: the web shows its tool strip only while the Pencil is in use (`pencil_active`)
    static var pencilIdleSeconds: TimeInterval = 25
    private(set) var pencilActive = false
    private var pencilTimer: Timer?
    private let pencilSensor = PencilSensor()
    private let pencilHover = UIHoverGestureRecognizer()

    init(bridge: Bridge, layers: InkLayers) {
        self.bridge = bridge
        self.layers = layers
        super.init()
        layers.onLayerChange = { [weak self] l in self?.layerChanged(l) }
    }

    func attach(host: UIView, webView: ShellWebView) {
        self.host = host
        self.webView = webView
        webView.router = self
        pinch.addTarget(self, action: #selector(onPinch(_:)))
        pinch.delegate = self
        pinch.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        // not added: the web reader zooms itself with a touch pinch (a CSS transform, then a re-render), and the ink
        // follows its reports; kept for `ink_pinch` if a native gesture is ever needed again
        pencilTap.addTarget(self, action: #selector(onPencilTap(_:)))
        pencilTap.delegate = self
        pencilTap.allowedTouchTypes = pencilTypes
        host.addGestureRecognizer(pencilTap)
        pencilSelect.addTarget(self, action: #selector(onPencilSelect(_:)))
        pencilSelect.delegate = self
        pencilSelect.allowedTouchTypes = pencilTypes
        pencilSelect.maximumNumberOfTouches = 1
        host.addGestureRecognizer(pencilSelect)
        // any Pencil touch-down (it then goes on to draw, tap or select as before) and Pencil hover
        pencilSensor.onPencil = { [weak self] in self?.pencilSeen() }
        host.addGestureRecognizer(pencilSensor)
        pencilHover.addTarget(self, action: #selector(onPencilHover(_:)))
        pencilHover.allowedTouchTypes = pencilTypes   // the Pencil only: the mouse pointer's hover stays WebKit's
        pencilHover.delegate = self
        host.addGestureRecognizer(pencilHover)
        let pi = UIPencilInteraction()
        pi.delegate = self
        host.addInteraction(pi)
        let nc = NotificationCenter.default
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification] {
            observers.append(nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.layers.flushAll() }
            })
        }
        observers.append(nc.addObserver(forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.keepPencilOutOfWebKit() }
        })
        keepPencilOutOfWebKit()
        disableScribble()
        // the scroll view each pane follows is the one WebKit shows (PaneInk.recheckScrollView)
        scrollCheck = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.panes.values.forEach { $0.recheckScrollView() } }
        }
    }
    private var scrollCheck: Timer?

    func detach() {
        scrollCheck?.invalidate()
        scrollCheck = nil
        layers.flushAll()
        for p in panes.values { p.detach() }
        panes = [:]
        link?.invalidate()
        link = nil
        for o in observers { NotificationCenter.default.removeObserver(o) }
        observers = []
    }

    /// The Pencil, for our Pencil-only recognizers (tap, select).
    var pencilTypes: [NSNumber] { [NSNumber(value: UITouch.TouchType.pencil.rawValue)] }
    /// Who draws: the Pencil (and, in simulator tests, fingers: `-uiTestAnyInput`).
    var drawTypes: [NSNumber] {
        var t = pencilTypes
        if AppConfig.anyInput { t.append(NSNumber(value: UITouch.TouchType.direct.rawValue)) }
        return t
    }

    /// Simulator tests (fingers draw): a finger drag on a page must not also scroll it.
    func applyScrollPolicy(to pane: PaneInk) {
        guard AppConfig.anyInput, let pan = pane.scrollView?.panGestureRecognizer else { return }
        let drawing = ["pen", "highlighter", "eraser"].contains(tool.tool)
        if pan.isEnabled == drawing { pan.isEnabled = !drawing }
    }

    // MARK: layout from the web app

    func applyLayout(_ p: [String: Any]) {
        guard let host, let webView else { return }
        layoutSeq = (p["seq"] as? NSNumber)?.intValue ?? layoutSeq + 1
        let reports = ((p["scrollers"] as? [[String: Any]]) ?? []).compactMap(InkScrollerReport.init)
        occluders = ((p["occluders"] as? [[NSNumber]]) ?? []).compactMap { a in
            a.count == 4 ? CGRect(x: a[0].doubleValue, y: a[1].doubleValue, width: a[2].doubleValue, height: a[3].doubleValue) : nil
        }
        let ids = Set(reports.map(\.id))
        for (id, pane) in panes where !ids.contains(id) {
            pane.detach()
            panes[id] = nil
        }
        for r in reports {
            if let pane = panes[r.id] {
                pane.update(r)
            } else {
                let pane = PaneInk(controller: self, report: r)
                panes[r.id] = pane
                pane.resolveScrollView(for: r)
                pane.attach(to: host, above: webView)
                applyTool(to: pane)
            }
        }
        applyOccluders()
        keepPencilOutOfWebKit()
        disableScribble()
        onChange?()
    }

    /// The web's floating UI over the pages (menus, the options capsule): no ink is shown there.
    func applyOccluders() {
        guard let webView else { return }
        let main = webView.scrollView.contentOffset
        for pane in panes.values {
            let f = pane.container.frame
            let holes = occluders.map { $0.offsetBy(dx: webView.frame.minX - main.x - f.minX, dy: webView.frame.minY - main.y - f.minY) }
                .filter { $0.intersects(pane.container.bounds) }
            if holes.isEmpty { pane.container.layer.mask = nil; continue }
            let path = UIBezierPath(rect: pane.container.bounds)
            for h in holes { path.append(UIBezierPath(rect: h)) }
            let m = (pane.container.layer.mask as? CAShapeLayer) ?? CAShapeLayer()
            m.fillRule = .evenOdd
            m.path = path.cgPath
            pane.container.layer.mask = m
        }
    }

    /// The web view's own scroll view moved (the keyboard): every pane follows.
    func mainScrolled() {
        for p in panes.values { p.layoutFrame() }
        applyOccluders()
    }

    func needTicks() {
        guard link == nil else { return }
        let l = CADisplayLink(target: self, selector: #selector(tick))
        l.add(to: .main, forMode: .common)
        link = l
    }

    @objc private func tick() {
        var more = false
        for p in panes.values where p.tick() { more = true }
        if !more { link?.invalidate(); link = nil }
    }

    func paneApplied(_ p: PaneInk) {
        applyOccluders()
        sendExtents(for: p)
        onChange?()
    }

    private func layerChanged(_ l: InkLayer) {
        if l.kind == .note { bridge.emit("ink_extent", ["layer": l.base, "h": Double(l.bottom)]) }
        onChange?()
    }

    /// Notes: the web keeps writing room below the ink (sent when a note pane appears, and on every change).
    func sendExtents(for pane: PaneInk) {
        for l in pane.currentLayers() where l.kind == .note { bridge.emit("ink_extent", ["layer": l.base, "h": Double(l.bottom)]) }
    }

    // MARK: tools

    func setTool(_ p: [String: Any]) {
        var t = tool
        if let v = p["tool"] as? String { t.tool = v }
        if let v = p["color"] as? String { t.color = v }
        if let v = (p["width"] as? NSNumber)?.doubleValue, v > 0 { t.width = v }
        if let v = p["eraser"] as? String { t.eraser = v }
        if t.tool != tool.tool { previousTool = tool.tool }
        tool = t
        for pane in panes.values { applyTool(to: pane) }
        onChange?()
    }

    var pkTool: PKTool {
        switch tool.tool {
        case "highlighter": return PKInkingTool(.marker, color: UIColor(hex: tool.color) ?? .yellow, width: tool.width)
        case "eraser": return PKEraserTool(tool.eraser == "pixel" ? .bitmap : .vector)
        case "lasso": return PKLassoTool()
        default: return PKInkingTool(.pen, color: UIColor(hex: tool.color) ?? .black, width: tool.width)
        }
    }

    func applyTool(to pane: PaneInk) {
        pane.canvas.tool = pkTool
        pane.canvas.drawingPolicy = AppConfig.anyInput ? .anyInput : .pencilOnly
        let rec = pane.drawingRecognizer
        rec.allowedTouchTypes = drawTypes   // never fingers on the device, never the trackpad/mouse pointer
        rec.isEnabled = !isSelectTool
        pane.setLasso(tool.tool == "lasso")
        applyScrollPolicy(to: pane)
        if tool.tool == "lasso" { pane.canvas.becomeFirstResponder() }
    }

    /// The Pencil touched, hovered, was double-tapped or squeezed: the web shows its strip (on the first sign), and
    /// hides it after `pencilIdleSeconds` without any.
    func pencilSeen() {
        pencilTimer?.invalidate()
        pencilTimer = Timer.scheduledTimer(withTimeInterval: Self.pencilIdleSeconds, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.pencilIdle() }
        }
        guard !pencilActive else { return }
        pencilActive = true
        bridge.emit("pencil_active", ["active": true])
    }

    func pencilIdle() {
        if panes.values.contains(where: \.isDrawing) { pencilSeen(); return }   // a long stroke is activity
        pencilTimer = nil
        guard pencilActive else { return }
        pencilActive = false
        bridge.emit("pencil_active", ["active": false])
    }

    /// A new page load starts with no strip: tell it again if the Pencil is in use.
    func resendPencilState() {
        if pencilActive { bridge.emit("pencil_active", ["active": true]) }
    }

    @objc private func onPencilHover(_ g: UIHoverGestureRecognizer) {
        if g.state == .began || g.state == .changed { pencilSeen() }
    }

    /// Pencil double-tap / squeeze: switch tools here and tell the strip.
    private func pencilAction(_ action: String) {
        pencilSeen()
        switch action {
        case "eraser":
            let next = tool.tool == "eraser" ? (previousTool == "eraser" ? "pen" : previousTool) : "eraser"
            setTool(["tool": next])
            bridge.emit("ink_tool_changed", ["tool": next])
        case "previous":
            let next = previousTool == tool.tool ? "pen" : previousTool
            setTool(["tool": next])
            bridge.emit("ink_tool_changed", ["tool": next])
        case "palette":
            bridge.emit("ink_palette", [String: Any]())
        default:
            break
        }
    }

    private static func name(_ a: UIPencilPreferredAction) -> String {
        switch a {
        case .switchEraser: return "eraser"
        case .switchPrevious: return "previous"
        case .showColorPalette: return "palette"
        default:
            if #available(iOS 16.0, *), a == .showInkAttributes { return "palette" }
            if #available(iOS 17.5, *), a == .showContextualPalette { return "palette" }
            return "ignore"
        }
    }

    func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
        pencilAction(Self.name(UIPencilInteraction.preferredTapAction))
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        pencilAction(Self.name(UIPencilInteraction.preferredTapAction))
    }

    @available(iOS 17.5, *)
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        guard squeeze.phase == .ended else { return }
        pencilAction(Self.name(UIPencilInteraction.preferredSqueezeAction))
    }

    // MARK: undo

    func recordUndo(_ changes: [(InkLayer, PKDrawing, PKDrawing)]) {
        undoStack.append(changes)
        if undoStack.count > 200 { undoStack.removeFirst() }
        redoStack = []
        sendUndoState()
    }

    func undo(_ action: String) {
        if action == "redo" {
            guard let e = redoStack.popLast() else { return }
            for (l, _, after) in e { l.set(after, from: nil) }
            undoStack.append(e)
        } else {
            guard let e = undoStack.popLast() else { return }
            for (l, before, _) in e { l.set(before, from: nil) }
            redoStack.append(e)
        }
        sendUndoState()
    }

    private func sendUndoState() {
        bridge.emit("ink_state", ["canUndo": !undoStack.isEmpty, "canRedo": !redoStack.isEmpty])
        onChange?()
    }

    var undoDepth: (Int, Int) { (undoStack.count, redoStack.count) }

    // MARK: routing

    /// Called from the web view's hit test, before UIKit hands the touch to gesture recognizers: the Pencil goes to the
    /// pane under it (draw / select) or to our tap (anywhere else). Fingers and the pointer aren't affected (the
    /// recognizers involved take only the Pencil).
    func prepare(at pWeb: CGPoint, event: UIEvent? = nil) {
        guard let host, let webView else { return }
        if let event, event.type == .touches { releaseStuckGestures(pencilDown: Self.pencilDown(event.allTouches ?? [])) }
        let p = webView.convert(pWeb, to: host)
        let target = paneAt(p)
        for pane in panes.values {
            let rec = pane.drawingRecognizer
            guard !pane.isDrawing else { continue }
            let on = pane === target && !isSelectTool
            if rec.isEnabled != on { rec.isEnabled = on }
        }
        if pencilSelect.state != .began && pencilSelect.state != .changed { pencilSelect.isEnabled = target != nil && isSelectTool }
        if pencilTap.state == .possible { pencilTap.isEnabled = target == nil || isSelectTool }
    }

    /// Whether a Pencil is on the glass in this touch event: a Pencil touch that has begun earlier and not ended (a
    /// touch beginning now is a new stroke, so whatever a recognizer still holds from before is stale).
    static func pencilDown(_ touches: Set<UITouch>, anyInput: Bool = AppConfig.anyInput) -> Bool {
        touches.contains { ($0.type == .pencil || anyInput) && ($0.phase == .moved || $0.phase == .stationary) }
    }

    /// A touch is landing and no Pencil is down, yet one of our Pencil recognizers is still in the middle of a gesture:
    /// its end was lost (seen on the device after closing a note drawn in). An active recognizer on the host holds
    /// every other gesture in the window back, so fingers neither scrolled nor tapped anywhere, even after a reload of
    /// the page, until the next Pencil stroke ended it. Cancel it now; the pane shows its layers as they are.
    func releaseStuckGestures(pencilDown: Bool) {
        guard !pencilDown else { return }
        for pane in panes.values where pane.isDrawing { pane.releaseStuckStroke(); stuckReleases += 1 }
        for g in [pencilSelect, pencilTap] as [UIGestureRecognizer] where g.state == .began || g.state == .changed {
            g.isEnabled = false
            g.isEnabled = true
            stuckReleases += 1
        }
    }
    private(set) var stuckReleases = 0

    /// The pane whose ink area holds `p` (host coordinates), not under the web's floating UI.
    func paneAt(_ p: CGPoint) -> PaneInk? {
        guard let webView, let host else { return nil }
        let main = webView.scrollView.contentOffset
        let web = host.convert(p, to: webView)
        let viewport = CGPoint(x: web.x + main.x, y: web.y + main.y)
        if occluders.contains(where: { $0.contains(viewport) }) { return nil }
        return panes.values.first { $0.contains(p) }
    }

    /// A point in host coordinates → viewport px for the page.
    func viewportPoint(_ p: CGPoint) -> CGPoint {
        guard let webView, let host else { return p }
        let w = host.convert(p, to: webView)
        let main = webView.scrollView.contentOffset
        return CGPoint(x: w.x + main.x, y: w.y + main.y)
    }

    @objc private func onPencilTap(_ g: UITapGestureRecognizer) {
        guard g.state == .ended, let host else { return }
        let v = viewportPoint(g.location(in: host))
        bridge.emit("ink_tap", ["x": Double(v.x), "y": Double(v.y)])
    }

    @objc private func onPencilSelect(_ g: UIPanGestureRecognizer) {
        guard let host else { return }
        let v = viewportPoint(g.location(in: host))
        let phase: String
        switch g.state {
        case .began: phase = "begin"
        case .changed: phase = "change"
        case .ended: phase = "end"
        default: return
        }
        if phase == "begin" {
            // the drag recognizer begins after some movement: start where the Pencil touched down
            let t = g.translation(in: host)
            let start = viewportPoint(CGPoint(x: g.location(in: host).x - t.x, y: g.location(in: host).y - t.y))
            bridge.emit("ink_select", ["phase": "begin", "x": Double(start.x), "y": Double(start.y)])
            bridge.emit("ink_select", ["phase": "change", "x": Double(v.x), "y": Double(v.y)])
            return
        }
        bridge.emit("ink_select", ["phase": phase, "x": Double(v.x), "y": Double(v.y)])
    }

    @objc private func onPinch(_ g: UIPinchGestureRecognizer) {
        guard let host else { return }
        let v = viewportPoint(g.location(in: host))
        switch g.state {
        case .began:
            guard let pane = paneAt(g.location(in: host)), pane.report.zoomable else { return }
            pinchPane = pane
            // stop the two-finger scroll that started with the pinch: the reader keeps the fingers' point in place
            if let pan = pane.scrollView?.panGestureRecognizer { pan.isEnabled = false; pan.isEnabled = true }
            bridge.emit("ink_pinch", ["scroller": pane.id, "phase": "begin", "scale": 1, "x": Double(v.x), "y": Double(v.y)])
        case .changed:
            guard let pane = pinchPane else { return }
            bridge.emit("ink_pinch", ["scroller": pane.id, "phase": "change", "scale": Double(g.scale), "x": Double(v.x), "y": Double(v.y)])
        case .ended, .cancelled, .failed:
            guard let pane = pinchPane else { return }
            pinchPane = nil
            bridge.emit("ink_pinch", ["scroller": pane.id, "phase": "end", "scale": Double(g.scale), "x": Double(v.x), "y": Double(v.y)])
        default:
            break
        }
    }

    func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        guard let host else { return false }
        if g === pinch { return paneAt(g.location(in: host))?.report.zoomable == true }
        return true
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        g === pinch || g === pencilHover
    }

    // MARK: WebKit and the Pencil

    /// Takes the Pencil away from every WebKit gesture recognizer (tap, selection, loupe, touch events, hover) and its
    /// scroll views, so only our recognizers react to it. WebKit adds recognizers lazily: re-applied on every layout
    /// and when the keyboard shows. A recognizer in the middle of a touch is left alone until it is done (its touch
    /// types changed under a Pencil touch, it might never see that touch end and hold WebKit's other gestures back).
    func keepPencilOutOfWebKit() {
        guard let webView else { return }
        let pencil = NSNumber(value: UITouch.TouchType.pencil.rawValue)
        let ours = Set(panes.values.map { ObjectIdentifier($0.drawingRecognizer) })
        var busy = false
        func walk(_ v: UIView) {
            for g in v.gestureRecognizers ?? [] where !ours.contains(ObjectIdentifier(g)) && g.allowedTouchTypes.contains(pencil) {
                if g.state != .possible || g.numberOfTouches > 0 { busy = true; continue }
                g.allowedTouchTypes = g.allowedTouchTypes.filter { $0 != pencil }
                pencilless.add(g)
            }
            v.subviews.forEach(walk)
        }
        walk(webView)
        if busy, !pencilRetry {
            pencilRetry = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                self?.pencilRetry = false
                self?.keepPencilOutOfWebKit()
            }
        }
    }
    private var pencilRetry = false

    var pencilFilteredCount: Int { pencilless.allObjects.count }

    /// Scribble must never turn the Pencil into typed text.
    private func disableScribble() {
        guard let cv = webView?.scrollView.subviews.first(where: { NSStringFromClass(type(of: $0)).contains("WKContentView") }),
              scribble?.view !== cv else { return }
        if let s = scribble { s.view.removeInteraction(s.interaction) }
        let i = UIScribbleInteraction(delegate: self)
        cv.addInteraction(i)
        scribble = (cv, i)
    }
    var scribbleOff: Bool { scribble != nil }
}

extension InkController: UIScribbleInteractionDelegate {
    func scribbleInteraction(_ interaction: UIScribbleInteraction, shouldBeginAt location: CGPoint) -> Bool { false }
}

extension UIColor {
    convenience init?(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        self.init(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
}

/// Notices every Pencil touch-down on its view and fails at once: it never takes, delays or cancels a touch, so the
/// Pencil goes on to draw, tap or select exactly as before.
final class PencilSensor: UIGestureRecognizer {
    var onPencil: (() -> Void)?

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if touches.contains(where: { $0.type == .pencil }) { onPencil?() }
        state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}
