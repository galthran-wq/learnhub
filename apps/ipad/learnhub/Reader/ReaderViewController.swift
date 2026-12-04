import PDFKit
import PencilKit
import UIKit

/// How the Pencil behaves on a page (spec 09, spike S1). Fingers always scroll and zoom; a finger long-press
/// selects text in both modes.
enum InputMode: String {
    /// Default: the Pencil writes ink.
    case draw
    /// The Pencil selects text (press and drag); ink is not touched.
    case select
}

enum ReaderAction { case askTutor, newNote, quoteToNote }

@MainActor
protocol ReaderHost: AnyObject {
    var inputMode: InputMode { get }
    var canQuoteToNote: Bool { get }
    func readerViewChanged(_ r: ReaderViewController)
    func readerTouched(_ r: ReaderViewController)
    func readerSelectionChanged(_ r: ReaderViewController, anchor: QuoteAnchor?)
    func reader(_ r: ReaderViewController, perform action: ReaderAction, anchors: [QuoteAnchor])
    func readerOpenNote(_ r: ReaderViewController, path: String)
    func readerKeyCommands() -> [UIKeyCommand]
}

/// The native reader for one source: PDFKit `PDFView` (continuous scroll, zoom) with a live PencilKit canvas on
/// every page (S1), highlights and comments from `annotations/<source>.jsonl` (0005), tutor marks, a back stack
/// and bookmarks. Ink is saved per 0006 and uploaded through the outbox (0020).
final class ReaderViewController: UIViewController, PDFPageOverlayViewProvider, PKCanvasViewDelegate, PKToolPickerObserver,
    UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
    let ctx: ProjectContext
    private(set) var source: Source
    let pdfView = ReaderPDFView()
    weak var host: ReaderHost?
    let annotations: AnnotationStore
    private(set) var inkStore: InkStore!
    private(set) var overlays: [Int: InkPageOverlay] = [:]
    var toolPicker: PKToolPicker { InkToolPalette.picker }   // shared with notes
    var currentTool: PKTool = PKInkingTool(.pen, color: .black, width: 2)
    private var pngWork: [Int: DispatchWorkItem] = [:]
    private(set) var backStack: [Int] = []
    private(set) var bookmarks: [Int] = []
    private var bookmarksSha: String?
    private let initialPage: Int
    private(set) var isReady = false
    private var readyWaiters: [CheckedContinuation<Void, Never>] = []
    private(set) var loadError: String?
    private let statusLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .large)
    private var listeners: [UUID] = []
    private var inkManifest: [String: String] = [:]   // file name -> server sha we have locally
    private var aiMarks: [(PDFPage, PDFAnnotation)] = []
    private var editMenu: UIEditMenuInteraction!
    private enum MenuContext { case selection, annotation(String) }
    private var menuContext: MenuContext = .selection
    private var selectGesture: UILongPressGestureRecognizer!
    private var pencilSelectGesture: UIPanGestureRecognizer!
    private var selStart: (PDFPage, CGPoint)?
    private var viewWork: DispatchWorkItem?
    var lastSelectionAnchors: [QuoteAnchor] = []
    /// The highlight last tapped (reported as `active_annotation` in the view state).
    var activeAnnotationID: String?

    var serverInkPrefix: String { "ink/\(source.id)/" }

    init(ctx: ProjectContext, source: Source, page: Int = 1) {
        self.ctx = ctx
        self.source = source
        initialPage = max(1, page)
        annotations = AnnotationStore(ctx: ctx, source: source.id)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    deinit {
        let ls = listeners, c = ctx
        Task { @MainActor in for l in ls { c.removeListener(l) } }
    }

    var document: PDFDocument? { pdfView.document }
    var pageCount: Int { document?.pageCount ?? 0 }

    // MARK: lifecycle

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGray5
        inkStore = InkStore(directory: ctx.projectDir.appendingPathComponent("ink", isDirectory: true)
            .appendingPathComponent(source.id, isDirectory: true))
        inkManifest = loadManifest()

        pdfView.translatesAutoresizingMaskIntoConstraints = false
        pdfView.accessibilityIdentifier = "pdfView"
        pdfView.reader = self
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
        pdfView.pageOverlayViewProvider = self            // before the document (S1)
        pdfView.isInMarkupMode = true                     // PDFKit leaves the page touches to the ink canvases
        pdfView.accessibilityValue = "pages:0"

        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0
        statusLabel.textColor = .secondaryLabel
        statusLabel.accessibilityIdentifier = "readerStatus"
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(statusLabel)
        view.addSubview(spinner)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -20),
            statusLabel.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 12),
            statusLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            statusLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
        ])

        selectGesture = UILongPressGestureRecognizer(target: self, action: #selector(selectPress(_:)))
        selectGesture.minimumPressDuration = 0.35
        selectGesture.delegate = self
        pdfView.addGestureRecognizer(selectGesture)
        pencilSelectGesture = UIPanGestureRecognizer(target: self, action: #selector(pencilSelect(_:)))
        pencilSelectGesture.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        pencilSelectGesture.delegate = self
        pdfView.addGestureRecognizer(pencilSelectGesture)
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.delegate = self
        tap.cancelsTouchesInView = false
        pdfView.addGestureRecognizer(tap)
        editMenu = UIEditMenuInteraction(delegate: self)
        pdfView.addInteraction(editMenu)

        toolPicker.addObserver(self)
        currentTool = toolPicker.selectedTool

        NotificationCenter.default.addObserver(self, selector: #selector(pageChanged), name: .PDFViewPageChanged, object: pdfView)
        NotificationCenter.default.addObserver(self, selector: #selector(scaleChanged), name: .PDFViewScaleChanged, object: pdfView)
        NotificationCenter.default.addObserver(self, selector: #selector(saveAll), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(saveAll), name: UIApplication.didEnterBackgroundNotification, object: nil)

        annotations.onChange = { [weak self] in self?.renderAnnotations() }
        listeners.append(ctx.onFileChanged { [weak self] path, sha, by, device in self?.fileChanged(path, sha: sha, device: device) })
        listeners.append(ctx.onSent { [weak self] item in self?.sent(item) })
        let k = UUID()
        ctx.onReconnect[k] = { [weak self] in
            guard let self, self.isReady else { return }
            Task { await self.annotations.reload(); await self.syncInkFromServer() }
        }
        listeners.append(k)
        Task { await load() }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applyInputPolicy()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let fit = pdfView.scaleFactorForSizeToFit
        if fit > 0 {
            // keep "fit width" when the pane is resized (split view, chat panel), unless the user zoomed in
            let wasFit = lastFit == 0 || abs(pdfView.scaleFactor - lastFit) < 0.01 || pdfView.scaleFactor < fit
            pdfView.minScaleFactor = fit
            pdfView.maxScaleFactor = fit * 4
            if wasFit && abs(fit - lastFit) > 0.001 && document != nil {
                let page = pdfView.currentPage
                pdfView.scaleFactor = fit
                if let page { pdfView.go(to: page) }
            }
            if document != nil { lastFit = fit }
        }
    }
    private var lastFit: CGFloat = 0
    private var scrollObservation: NSKeyValueObservation?

    private func load() async {
        spinner.startAnimating()
        statusLabel.text = "Loading \(source.displayTitle)…"
        do {
            let url = try await ctx.pdfURL(for: source)
            guard let doc = PDFDocument(url: url) else { throw APIError(status: 0, message: "can't open the PDF") }
            pdfView.document = doc
            pdfView.accessibilityValue = "pages:\(doc.pageCount)"
            if let p = doc.page(at: min(initialPage, doc.pageCount) - 1) { pdfView.go(to: p) }
            spinner.stopAnimating()
            statusLabel.text = nil
            statusLabel.isHidden = true
            isReady = true
            let w = readyWaiters
            readyWaiters = []
            for c in w { c.resume() }
            applyInputPolicy()
            // the visible region changes while scrolling within a page too (view_state.visible)
            scrollObservation = pdfScrollView?.observe(\.contentOffset, options: [.new]) { [weak self] _, _ in
                Task { @MainActor in self?.pageChanged() }
            }
            await annotations.reload()
            await loadBookmarks()
            await syncInkFromServer()
        } catch {
            spinner.stopAnimating()
            loadError = error.localizedDescription
            statusLabel.text = "Couldn't open \(source.displayTitle): \(error.localizedDescription)"
            let w = readyWaiters
            readyWaiters = []
            for c in w { c.resume() }
        }
    }

    /// Waits until the PDF is open (or failed), up to `timeout` seconds.
    func waitReady(timeout: TimeInterval = 30) async throws {
        if !isReady && loadError == nil {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                readyWaiters.append(c)
                DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
                    guard let self else { return }
                    let w = self.readyWaiters
                    self.readyWaiters = []
                    for c in w { c.resume() }
                }
            }
        }
        if let e = loadError { throw BridgeFailure(code: "load_failed", message: e) }
        if !isReady { throw BridgeFailure(code: "timeout", message: "the PDF is still loading") }
    }

    // MARK: pages and navigation

    var currentPageNumber: Int {
        guard let p = pdfView.currentPage, let d = document else { return 0 }
        return d.index(for: p) + 1
    }

    var visiblePageNumbers: [Int] {
        guard let d = document else { return [] }
        return pdfView.visiblePages.map { d.index(for: $0) + 1 }.sorted()
    }

    func page(_ n: Int) -> PDFPage? {
        guard let d = document, n >= 1, n <= d.pageCount else { return nil }
        return d.page(at: n - 1)
    }

    func pushBack() {
        let cur = currentPageNumber
        guard cur > 0 else { return }
        if backStack.last != cur { backStack.append(cur) }
        if backStack.count > 100 { backStack.removeFirst() }
        host?.readerViewChanged(self)
    }

    /// Jumps to a page (and quote), pushing the current page onto the back stack. Returns whether the quote was found.
    @discardableResult
    func go(page n: Int, quote: String? = nil, prefix: String? = nil, suffix: String? = nil, pushing: Bool = true) -> Bool? {
        guard let p = page(n) else { return nil }
        if pushing { pushBack() }
        if let quote, !quote.isEmpty {
            if case .found(_, _, let rects, _) = QuoteResolver.resolve(page: p, exact: quote, prefix: prefix, suffix: suffix) {
                let r = rects.dropFirst().reduce(rects[0]) { $0.union($1) }
                pdfView.go(to: r.insetBy(dx: 0, dy: -120), on: p)
                flash(rects, on: p)
                return true
            }
            pdfView.go(to: p)
            return false
        }
        pdfView.go(to: p)
        return nil
    }

    func goBack() {
        guard let n = backStack.popLast(), let p = page(n) else { return }
        pdfView.go(to: p)
        host?.readerViewChanged(self)
    }

    func turnPage(_ delta: Int) {
        let target = currentPageNumber + delta
        if let p = page(target) { pdfView.go(to: p) }
    }

    /// Briefly outlines the found passage after a jump.
    private func flash(_ rects: [CGRect], on page: PDFPage) {
        var marks: [PDFAnnotation] = []
        for r in rects {
            let a = PDFAnnotation(bounds: r.insetBy(dx: -2, dy: -2), forType: .square, withProperties: nil)
            a.color = AIMarkAnnotation.ink.withAlphaComponent(0.8)
            let b = PDFBorder()
            b.lineWidth = 1.5
            a.border = b
            a.userName = "lh-flash"
            page.addAnnotation(a)
            marks.append(a)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) {
            for a in marks { page.removeAnnotation(a) }
        }
    }

    @objc func pageChanged() {
        viewWork?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.host?.readerViewChanged(self)
        }
        viewWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: w)
    }

    func viewState() -> [String: Any] {
        var s: [String: Any] = ["source": source.id, "page": currentPageNumber, "visible_pages": visiblePageNumbers,
                                "page_count": pageCount, "zoom": Double(pdfView.scaleFactor)]
        if let a = lastSelectionAnchors.first, pdfView.currentSelection != nil { s["selection"] = a.quoteJSON }
        s["visible"] = visibleRegions()
        if let id = activeAnnotationID, let a = annotations.annotation(id) {
            var o: [String: Any] = ["id": a.id, "quote": a.quote, "page": a.page]
            if let c = a.comment { o["comment"] = c }
            s["active_annotation"] = o
        }
        return s
    }

    /// On-screen part of each visible page, page-normalized 0..1 from the top of the displayed page (contract 11).
    func visibleRegions() -> [[String: Any]] {
        guard let d = document else { return [] }
        let viewport = pdfView.bounds
        return pdfView.visiblePages.compactMap { pg -> (Int, [String: Any])? in
            let r = pdfView.convert(pg.bounds(for: .cropBox), from: pg)
            guard r.height > 0 else { return nil }
            let v = r.intersection(viewport)
            guard !v.isNull, v.height > 0 else { return nil }
            func q(_ x: CGFloat) -> Double { (Double(min(max(x, 0), 1)) * 1000).rounded() / 1000 }
            return (d.index(for: pg), ["page": d.index(for: pg) + 1, "top": q((v.minY - r.minY) / r.height), "bottom": q((v.maxY - r.minY) / r.height)])
        }.sorted { $0.0 < $1.0 }.map { $0.1 }
    }

    // MARK: input policy (select vs draw)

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

    var mode: InputMode { host?.inputMode ?? .draw }

    /// Draw mode: the Pencil draws, fingers scroll and zoom (PDF gestures take direct touches only, so the Pencil
    /// never pans), a finger long-press selects text. Select mode: canvases ignore touches and the Pencil selects
    /// text by dragging. `-uiTestAnyInput`: fingers draw (the simulator has no Pencil) and drag-scrolling is off.
    func applyInputPolicy() {
        let anyInput = AppConfig.anyInput
        let drawing = mode == .draw
        for o in overlays.values {
            o.canvas.drawingPolicy = anyInput ? .anyInput : .pencilOnly
            o.canvas.isUserInteractionEnabled = drawing
        }
        let direct = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        if let sv = pdfScrollView {
            sv.panGestureRecognizer.allowedTouchTypes = direct
            sv.pinchGestureRecognizer?.allowedTouchTypes = direct
            sv.panGestureRecognizer.isEnabled = !(anyInput && drawing)
            sv.pinchGestureRecognizer?.isEnabled = !(anyInput && drawing)
        }
        selectGesture.isEnabled = !(anyInput && drawing)
        pencilSelectGesture.isEnabled = !drawing
        updateToolPicker()
    }

    func updateToolPicker() {
        let show = mode == .draw && isReady && view.window != nil && host != nil && !AppConfig.isUITest
        toolPicker.setVisible(show, forFirstResponder: pdfView)
        if show { _ = pdfView.becomeFirstResponder() }
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        g is UITapGestureRecognizer
    }

    // MARK: text selection

    @objc private func selectPress(_ g: UILongPressGestureRecognizer) {
        trackSelection(g.state, at: g.location(in: pdfView), wordOnBegin: true)
    }

    @objc private func pencilSelect(_ g: UIPanGestureRecognizer) {
        trackSelection(g.state, at: g.location(in: pdfView), wordOnBegin: false)
    }

    private func trackSelection(_ state: UIGestureRecognizer.State, at p: CGPoint, wordOnBegin: Bool) {
        guard let page = pdfView.page(for: p, nearest: true), let doc = document else { return }
        let pp = pdfView.convert(p, to: page)
        switch state {
        case .began:
            host?.readerTouched(self)
            editMenu.dismissMenu()
            selStart = (page, pp)
            pdfView.currentSelection = wordOnBegin ? page.selectionForWord(at: pp) : nil
            showSelection(pdfView.currentSelection)
        case .changed:
            guard case let (sp, spt)? = selStart else { return }
            let sel = sp === page ? page.selection(from: spt, to: pp) : doc.selection(from: sp, at: spt, to: page, at: pp)
            if let sel, (sel.string ?? "").isEmpty == false { pdfView.currentSelection = sel; showSelection(sel) }
        case .ended:
            selStart = nil
            selectionFinished(at: p)
        case .cancelled, .failed:
            selStart = nil
        default:
            break
        }
    }

    /// Anchors for the current selection, one per page it covers.
    func selectionAnchors() -> [QuoteAnchor] {
        guard let sel = pdfView.currentSelection, let doc = document else { return [] }
        return sel.pages.compactMap { page in
            QuoteAnchor.from(selection: sel, page: page, pageIndex: doc.index(for: page), source: source.id)
        }
    }

    func selectionFinished(at point: CGPoint?) {
        lastSelectionAnchors = selectionAnchors()
        host?.readerSelectionChanged(self, anchor: lastSelectionAnchors.first)
        guard !lastSelectionAnchors.isEmpty else { return }
        menuContext = .selection
        let at = point ?? selectionPoint() ?? CGPoint(x: pdfView.bounds.midX, y: pdfView.bounds.midY)
        editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: at))
    }

    private func selectionPoint() -> CGPoint? {
        guard let sel = pdfView.currentSelection, let page = sel.pages.first else { return nil }
        let r = pdfView.convert(sel.bounds(for: page), from: page)
        return CGPoint(x: r.midX, y: r.minY)
    }

    /// Selects a quote programmatically (keyboard flows and UI tests).
    @discardableResult
    func select(page n: Int, quote: String) -> Bool {
        guard let p = page(n), case .found(_, let sel, _, _) = QuoteResolver.resolve(page: p, exact: quote) else { return false }
        pdfView.currentSelection = sel
        showSelection(sel)
        pdfView.go(to: sel)
        selectionFinished(at: nil)
        return true
    }

    /// PDFView doesn't draw the selection in markup mode, so we tint the selected lines ourselves.
    private var selectionMarks: [(PDFPage, PDFAnnotation)] = []
    func showSelection(_ sel: PDFSelection?) {
        for (pg, a) in selectionMarks { pg.removeAnnotation(a) }
        selectionMarks = []
        guard let sel else { return }
        for pg in sel.pages {
            for r in QuoteResolver.lineRects(sel, page: pg) {
                let a = PDFAnnotation(bounds: r, forType: .highlight, withProperties: nil)
                a.color = UIColor.systemBlue.withAlphaComponent(0.3)
                a.userName = "lh-selection"
                pg.addAnnotation(a)
                selectionMarks.append((pg, a))
            }
        }
    }

    func clearSelection() {
        showSelection(nil)
        pdfView.clearSelection()
        lastSelectionAnchors = []
        host?.readerSelectionChanged(self, anchor: nil)
    }

    // MARK: edit menu

    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                             suggestedActions: [UIMenuElement]) -> UIMenu? {
        switch menuContext {
        case .selection:
            var items: [UIMenuElement] = [
                UIAction(title: "Highlight", image: UIImage(systemName: "highlighter")) { [weak self] _ in self?.highlightSelection() },
                UIAction(title: "Comment", image: UIImage(systemName: "text.bubble")) { [weak self] _ in self?.commentSelection() },
                UIAction(title: "Ask tutor", image: UIImage(systemName: "sparkles")) { [weak self] _ in self?.perform(.askTutor) },
                UIAction(title: "New note", image: UIImage(systemName: "square.and.pencil")) { [weak self] _ in self?.perform(.newNote) },
            ]
            if host?.canQuoteToNote == true {
                items.append(UIAction(title: "Quote in note", image: UIImage(systemName: "text.quote")) { [weak self] _ in self?.perform(.quoteToNote) })
            }
            items.append(UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
                UIPasteboard.general.string = self?.pdfView.currentSelection?.string
            })
            return UIMenu(children: items)
        case .annotation(let id):
            guard let a = annotations.annotation(id) else { return nil }
            var items: [UIMenuElement] = [
                UIAction(title: a.comment == nil ? "Comment" : "Edit comment", image: UIImage(systemName: "text.bubble")) { [weak self] _ in
                    self?.editComment(id)
                },
                UIMenu(title: "Colour", image: UIImage(systemName: "paintpalette"), children: ["yellow", "green", "blue", "pink"].map { c in
                    UIAction(title: c.capitalized, state: a.color == c ? .on : .off) { [weak self] _ in self?.annotations.update(id, ["color": c]) }
                }),
                UIAction(title: "Ask tutor", image: UIImage(systemName: "sparkles")) { [weak self] _ in
                    guard let self else { return }
                    self.host?.reader(self, perform: .askTutor, anchors: [self.anchor(of: a)])
                },
            ]
            if let note = a.note {
                items.append(UIAction(title: "Open note", image: UIImage(systemName: "note.text")) { [weak self] _ in
                    guard let self else { return }
                    self.host?.readerOpenNote(self, path: note)
                })
            } else {
                items.append(UIAction(title: "Expand into note", image: UIImage(systemName: "square.and.pencil")) { [weak self] _ in
                    guard let self else { return }
                    self.host?.reader(self, perform: .newNote, anchors: [self.anchor(of: a)])
                })
            }
            items.append(UIAction(title: "Delete", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in
                self?.annotations.delete(id)
            })
            return UIMenu(children: items)
        }
    }

    func anchor(of a: Annotation) -> QuoteAnchor {
        QuoteAnchor(source: source.id, page: a.page, quote: a.quote, prefix: a.prefix ?? "", suffix: a.suffix ?? "",
                    rects: (a.anchor["rects"] as? [[Double]]) ?? [])
    }

    private func perform(_ action: ReaderAction) {
        let anchors = lastSelectionAnchors.isEmpty ? selectionAnchors() : lastSelectionAnchors
        guard !anchors.isEmpty else { return }
        host?.reader(self, perform: action, anchors: anchors)
        if action != .quoteToNote { clearSelection() }
    }

    // MARK: highlights and comments

    @discardableResult
    func highlightSelection(color: String = "yellow", comment: String? = nil) -> [String] {
        let anchors = lastSelectionAnchors.isEmpty ? selectionAnchors() : lastSelectionAnchors
        let ids = anchors.map { annotations.add(anchor: $0, color: color, comment: comment) }
        clearSelection()
        return ids
    }

    private func commentSelection() {
        let anchors = lastSelectionAnchors.isEmpty ? selectionAnchors() : lastSelectionAnchors
        guard !anchors.isEmpty else { return }
        askText(title: "Comment", initial: "") { [weak self] text in
            guard let self else { return }
            for a in anchors { self.annotations.add(anchor: a, comment: text) }
            self.clearSelection()
        }
    }

    private func editComment(_ id: String) {
        askText(title: "Comment", initial: annotations.annotation(id)?.comment ?? "") { [weak self] text in
            self?.annotations.update(id, ["comment": text])
        }
    }

    private func askText(title: String, initial: String, done: @escaping (String) -> Void) {
        let a = UIAlertController(title: title, message: nil, preferredStyle: .alert)
        a.addTextField { $0.text = initial; $0.accessibilityIdentifier = "commentField" }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        a.addAction(UIAlertAction(title: "Save", style: .default) { _ in done(a.textFields?.first?.text ?? "") })
        present(a, animated: true)
    }

    static func color(_ name: String) -> UIColor {
        switch name {
        case "green": return UIColor(red: 0.55, green: 0.85, blue: 0.45, alpha: 1)
        case "blue": return UIColor(red: 0.45, green: 0.7, blue: 1, alpha: 1)
        case "pink": return UIColor(red: 1, green: 0.55, blue: 0.75, alpha: 1)
        case "purple": return UIColor(red: 0.7, green: 0.6, blue: 1, alpha: 1)
        default: return UIColor(red: 1, green: 0.88, blue: 0.3, alpha: 1)
        }
    }

    private var resolvedRects: [String: (key: String, rects: [CGRect])] = [:]

    /// Line rects of an annotation on its page: our own text search first, the stored `rects` as fallback.
    func rects(for a: Annotation, on page: PDFPage) -> [CGRect] {
        let key = "\(a.page)|\(a.quote)|\(a.prefix ?? "")"
        if let c = resolvedRects[a.id], c.key == key { return c.rects }
        var rects: [CGRect] = []
        if case .found(_, _, let r, _) = QuoteResolver.resolve(page: page, exact: a.quote, prefix: a.prefix, suffix: a.suffix) {
            rects = r
        } else {
            rects = QuoteResolver.rects(fromJSON: a.anchor["rects"], on: page)
        }
        resolvedRects[a.id] = (key, rects)
        return rects
    }

    /// Redraws every highlight from the store (one PDFKit highlight per line; comments get a note icon).
    func renderAnnotations() {
        guard let doc = document else { return }
        var byPage: [Int: [PDFAnnotation]] = [:]
        for a in annotations.items {
            guard let page = page(a.page) else { continue }
            let rs = rects(for: a, on: page)
            guard !rs.isEmpty else { continue }
            for r in rs {
                let h = PDFAnnotation(bounds: r, forType: .highlight, withProperties: nil)
                h.color = Self.color(a.color).withAlphaComponent(a.isAI ? 0.35 : 0.45)
                h.userName = "lh:\(a.id)"
                byPage[a.page - 1, default: []].append(h)
                if a.isAI {
                    let u = PDFAnnotation(bounds: r, forType: .underline, withProperties: nil)
                    u.color = AIMarkAnnotation.ink
                    u.userName = "lh:\(a.id)"
                    byPage[a.page - 1, default: []].append(u)
                }
            }
            if a.comment != nil || a.note != nil {
                let top = rs[0]
                let crop = page.bounds(for: .cropBox)
                let x = min(crop.maxX - 18, max(rs.map(\.maxX).max() ?? top.maxX, top.maxX) + 4)
                let icon = PDFAnnotation(bounds: CGRect(x: x, y: top.midY - 7, width: 14, height: 14), forType: .text, withProperties: nil)
                icon.iconType = a.note != nil ? .note : .comment
                icon.color = Self.color(a.color)
                icon.contents = a.comment ?? a.note
                icon.userName = "lh:\(a.id)"
                byPage[a.page - 1, default: []].append(icon)
            }
        }
        for i in 0..<doc.pageCount {
            guard let page = doc.page(at: i) else { continue }
            let old = page.annotations.filter { $0.userName?.hasPrefix("lh:") == true }
            let new = byPage[i] ?? []
            if old.isEmpty && new.isEmpty { continue }
            for a in old { page.removeAnnotation(a) }
            for a in new { page.addAnnotation(a) }
        }
        host?.readerViewChanged(self)
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        host?.readerTouched(self)
        let p = g.location(in: pdfView)
        guard let page = pdfView.page(for: p, nearest: false) else { return }
        let pp = pdfView.convert(p, to: page)
        // only taps on our own highlights open a menu; ordinary taps on the page do nothing
        let hit = page.annotations.first { a in
            guard let n = a.userName, n.hasPrefix("lh:") else { return false }
            return a.bounds.insetBy(dx: -3, dy: -3).contains(pp)
        }
        if hit == nil && activeAnnotationID != nil {
            activeAnnotationID = nil
            host?.readerViewChanged(self)
        }
        if pdfView.currentSelection != nil && hit == nil {
            clearSelection()
            return
        }
        guard let hit, let name = hit.userName else { return }
        let id = String(name.dropFirst(3))
        activeAnnotationID = id
        menuContext = .annotation(id)
        host?.readerViewChanged(self)
        editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: p))
    }

    // MARK: client tools (11-mvp-contracts)

    func toolNavigate(_ p: [String: Any]) async throws -> [String: Any] {
        try await waitReady()
        let (quote, prefix, suffix) = Self.quoteFields(p)
        var n = (p["page"] as? NSNumber)?.intValue ?? 0
        if n < 1, let q = quote, let found = findPage(quote: q, near: currentPageNumber) { n = found }
        guard page(n) != nil else { throw BridgeFailure(code: "bad_page", message: "page \(p["page"] ?? "nil") of \(pageCount)") }
        var found = go(page: n, quote: quote, prefix: prefix, suffix: suffix)
        if found == false, let pg = page(n) {
            // our text search missed it: scroll to the server's rects (0005 fallback)
            let rects = QuoteResolver.rects(fromJSON: p["rects"], on: pg)
            if let first = rects.first {
                let u = rects.dropFirst().reduce(first) { $0.union($1) }
                pdfView.go(to: u.insetBy(dx: 0, dy: -120), on: pg)
                flash(rects, on: pg)
                found = true
            }
        }
        var r: [String: Any] = ["ok": true, "page": n]
        if let found { r["found"] = found }
        return r
    }

    func toolHighlight(_ p: [String: Any]) async throws -> [String: Any] {
        try await waitReady()
        let (quote, prefix, suffix) = Self.quoteFields(p)
        guard let quote, !quote.isEmpty else { throw BridgeFailure(code: "bad_request", message: "quote missing") }
        let hint = (p["page"] as? NSNumber)?.intValue
        var n = hint ?? 0
        var anchor: QuoteAnchor
        if case let (fn, sel)? = locate(quote: quote, prefix: prefix, suffix: suffix, page: hint), let pg = page(fn),
           let a = QuoteAnchor.from(selection: sel, page: pg, pageIndex: fn - 1, source: source.id) {
            n = fn
            anchor = a
            if anchor.quote.count < quote.count / 2 { anchor.quote = quote }
        } else if let h = hint, page(h) != nil, let rects = p["rects"] as? [[Any]], !rects.isEmpty {
            // our text search missed it (different text order, private-use glyphs): keep the server's rects
            let r = rects.map { $0.compactMap { ($0 as? NSNumber)?.doubleValue } }.filter { $0.count == 4 }
            anchor = QuoteAnchor(source: source.id, page: h, quote: quote, prefix: prefix ?? "", suffix: suffix ?? "", rects: r)
        } else {
            throw BridgeFailure(code: "not_found", message: "quote not found on the page")
        }
        var comment: String?
        var note: String?
        if let s = p["note"] as? String, !s.isEmpty {
            if s.hasSuffix(".md") { note = s } else { comment = s }
        }
        if let c = p["comment"] as? String, !c.isEmpty { comment = c }
        let id = annotations.add(anchor: anchor, kind: "ai", color: p["color"] as? String ?? "yellow",
                                 comment: comment, note: note, author: "ai")
        if !visiblePageNumbers.contains(n) { go(page: n, quote: quote, prefix: prefix, suffix: suffix) }
        return ["ok": true, "annotation_id": id, "page": n]
    }

    func toolAnnotate(_ p: [String: Any]) async throws -> [String: Any] {
        try await waitReady()
        let items = p["items"] as? [[String: Any]] ?? []
        var missing: [Any] = []
        var shapes: [Int: [AIMarkAnnotation.Shape]] = [:]
        func lines(_ spec: Any?) -> (Int, [CGRect])? {
            guard let d = spec as? [String: Any] else { return nil }
            let (q, pre, suf) = Self.quoteFields(d)
            guard let q, !q.isEmpty else { return nil }
            let hint = (d["page"] as? NSNumber)?.intValue
            guard case let (n, sel)? = locate(quote: q, prefix: pre, suffix: suf, page: hint), let pg = page(n) else {
                missing.append(d)
                return nil
            }
            return (n, QuoteResolver.lineRects(sel, page: pg))
        }
        var firstPage: Int?
        for it in items {
            let label = it["label"] as? String
            switch it["kind"] as? String {
            case "underline":
                if case let (n, r)? = lines(it["span"]) { shapes[n, default: []].append(.underline(lines: r)); firstPage = firstPage ?? n }
            case "brace":
                if case let (n, r)? = lines(it["span"]) { shapes[n, default: []].append(.brace(lines: r, label: label)); firstPage = firstPage ?? n }
            case "margin_note":
                if case let (n, r)? = lines(it["at"]) {
                    shapes[n, default: []].append(.marginNote(lines: r, text: it["text"] as? String ?? label ?? ""))
                    firstPage = firstPage ?? n
                }
            case "arrow":
                let a = lines(it["from"]), b = lines(it["to"])
                if case let (na, ra)? = a, case let (nb, rb)? = b {
                    if na == nb {
                        shapes[na, default: []].append(.arrow(from: ra, to: rb, label: label))
                    } else {
                        shapes[na, default: []].append(.arrowEnd(lines: ra, label: "→ p. \(nb)" + (label.map { " · \($0)" } ?? "")))
                        shapes[nb, default: []].append(.arrowEnd(lines: rb, label: "from p. \(na)" + (label.map { " · \($0)" } ?? "")))
                    }
                    firstPage = firstPage ?? na
                }
            default:
                missing.append(it)
            }
        }
        for (n, s) in shapes {
            guard let pg = page(n) else { continue }
            let a = AIMarkAnnotation(page: pg, shapes: s)
            pg.addAnnotation(a)
            aiMarks.append((pg, a))
        }
        if let f = firstPage, !visiblePageNumbers.contains(f) { go(page: f) }
        return ["ok": true, "missing": missing, "drawn": shapes.values.reduce(0) { $0 + $1.count }]
    }

    func toolClearAnnotations() -> [String: Any] {
        for (pg, a) in aiMarks { pg.removeAnnotation(a) }
        let n = aiMarks.count
        aiMarks = []
        return ["ok": true, "cleared": n]
    }

    var aiMarkCount: Int { aiMarks.count }

    /// `quote` (a string or `{exact, prefix?, suffix?}`) with `prefix`/`suffix` from the quote object or the
    /// payload itself (the server sends them next to `quote`).
    static func quoteFields(_ d: [String: Any]) -> (String?, String?, String?) {
        let q = d["quote"]
        let pre = d["prefix"] as? String, suf = d["suffix"] as? String
        if let s = q as? String { return (s, pre, suf) }
        guard let o = q as? [String: Any] else { return (nil, pre, suf) }
        return (o["exact"] as? String ?? o["quote"] as? String, o["prefix"] as? String ?? pre, o["suffix"] as? String ?? suf)
    }

    /// Hinted page first, then ±3 pages, then the whole book (0005 search order).
    func locate(quote: String, prefix: String?, suffix: String?, page hint: Int?) -> (Int, PDFSelection)? {
        var order: [Int] = []
        if let h = hint, page(h) != nil {
            order = [h]
            for d in 1...3 { order += [h - d, h + d] }
        }
        order += Array(1...max(1, pageCount))
        var seen = Set<Int>()
        for n in order where !seen.contains(n) {
            seen.insert(n)
            guard let pg = page(n) else { continue }
            switch QuoteResolver.resolve(page: pg, exact: quote, prefix: prefix, suffix: suffix) {
            case .found(_, let sel, _, _): return (n, sel)
            case .ambiguous:
                if case .found(_, let sel, _, _) = QuoteResolver.resolve(page: pg, exact: quote, occurrence: 1) { return (n, sel) }
            case .notFound: continue
            }
        }
        return nil
    }

    func findPage(quote: String, near: Int) -> Int? { locate(quote: quote, prefix: nil, suffix: nil, page: near).map { $0.0 } }

    // MARK: bookmarks (bookmarks/<source>.json)

    var bookmarksPath: String { "bookmarks/\(source.id).json" }

    private func loadBookmarks() async {
        guard let got = try? await ctx.api.getFile(ctx.project.id, bookmarksPath) else { return }
        bookmarksSha = got.sha
        ctx.transport.setVersion(ctx.project.id, bookmarksPath, got.sha)
        if ctx.outbox.pending(project: ctx.project.id, path: bookmarksPath).isEmpty,
           let o = try? JSONSerialization.jsonObject(with: got.data) as? [String: Any], let pages = o["pages"] as? [Int] {
            bookmarks = pages.sorted()
            host?.readerViewChanged(self)
        }
    }

    var isBookmarked: Bool { bookmarks.contains(currentPageNumber) }

    func toggleBookmark() {
        let n = currentPageNumber
        guard n > 0 else { return }
        if let i = bookmarks.firstIndex(of: n) { bookmarks.remove(at: i) } else { bookmarks.append(n); bookmarks.sort() }
        let data = (try? JSONSerialization.data(withJSONObject: ["v": 1, "pages": bookmarks], options: [.sortedKeys])) ?? Data()
        ctx.outbox.enqueuePut(project: ctx.project.id, path: bookmarksPath, data: data)
        host?.readerViewChanged(self)
    }

    // MARK: live updates

    private func fileChanged(_ path: String, sha: String?, device: String?) {
        if path == annotations.path {
            Task { await annotations.reload() }
        } else if path == bookmarksPath, device != ctx.device {
            Task { await loadBookmarks() }
        } else if path.hasPrefix(serverInkPrefix), path.hasSuffix(".pkdrawing"), device != ctx.device {
            Task { await syncInkFromServer() }
        }
    }

    // MARK: PDFPageOverlayViewProvider (S1)

    func pdfView(_ view: PDFView, overlayViewFor page: PDFPage) -> UIView? {
        guard let doc = view.document else { return nil }
        let idx = doc.index(for: page)
        if let existing = overlays[idx] { return existing }
        let overlay = InkPageOverlay(pageIndex: idx, pageSize: displaySize(of: page))
        let canvas = overlay.canvas
        canvas.delegate = self
        canvas.drawingPolicy = AppConfig.anyInput ? .anyInput : .pencilOnly
        canvas.isUserInteractionEnabled = mode == .draw
        canvas.tool = currentTool
        overlay.isLoading = true
        if let d = inkStore.load(idx) {
            canvas.drawing = d
            if inkStore.pngIsStale(idx) { flushPage(overlay) }
        }
        overlay.isLoading = false
        overlays[idx] = overlay
        return overlay
    }

    func pdfView(_ pdfView: PDFView, willDisplayOverlayView overlayView: UIView, for page: PDFPage) {
        guard let overlay = overlayView as? InkPageOverlay else { return }
        overlays[overlay.pageIndex] = overlay
        toolPicker.addObserver(overlay.canvas)
        overlay.canvas.tool = currentTool
        if AppConfig.sharpZoomInk { DispatchQueue.main.async { self.updateRenderScale(overlay) } }
    }

    func pdfView(_ pdfView: PDFView, willEndDisplayingOverlayView overlayView: UIView, for page: PDFPage) {
        guard let overlay = overlayView as? InkPageOverlay else { return }
        toolPicker.removeObserver(overlay.canvas)
        if overlay.dirty { flushPage(overlay) }
        if overlays[overlay.pageIndex] === overlay { overlays[overlay.pageIndex] = nil }
    }

    // MARK: ink saving and upload (0006, 0020)

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard let overlay = canvasView.inkOverlay, !overlay.isLoading else { return }
        overlay.dirty = true
        // .pkdrawing on disk at once (a few ms); upload and PNG after a pause in writing
        inkStore.saveDrawing(canvasView.drawing, pageIndex: overlay.pageIndex)
        pngWork[overlay.pageIndex]?.cancel()
        let work = DispatchWorkItem { [weak self, weak overlay] in
            guard let self, let overlay else { return }
            self.flushPage(overlay)
        }
        pngWork[overlay.pageIndex] = work
        DispatchQueue.main.asyncAfter(deadline: .now() + AppConfig.inkUploadDelay, execute: work)
    }

    /// Queues the .pkdrawing upload first, then renders the PNG in the background and queues PNG + sidecar.
    func flushPage(_ overlay: InkPageOverlay) {
        pngWork[overlay.pageIndex]?.cancel()
        pngWork[overlay.pageIndex] = nil
        let idx = overlay.pageIndex
        let d = overlay.canvas.drawing
        let name = inkStore.name(idx)
        let p = ctx.project.id
        let base = serverInkPrefix + name
        overlay.dirty = false
        if let data = inkStore.saveDrawing(d, pageIndex: idx) {
            ctx.outbox.enqueuePut(project: p, path: base + ".pkdrawing", data: data)
            inkStore.savePNG(d, pageIndex: idx, pageSize: overlay.pageSize) { [weak self] png, json in
                guard let self, let png, let json else { return }
                self.ctx.outbox.enqueuePut(project: p, path: base + ".ink.png", data: png)
                self.ctx.outbox.enqueuePut(project: p, path: base + ".ink.json", data: json)
            }
        } else if inkManifest[name] != nil || !ctx.outbox.pending(project: p, path: base + ".pkdrawing").isEmpty {
            for ext in [".pkdrawing", ".ink.png", ".ink.json"] { ctx.outbox.enqueueDelete(project: p, path: base + ext) }
        }
    }

    @objc func saveAll() {
        for o in overlays.values where o.dirty { flushPage(o) }
    }

    private func sent(_ item: OutboxItem) {
        guard item.project == ctx.project.id, item.path.hasPrefix(serverInkPrefix), item.path.hasSuffix(".pkdrawing") else { return }
        let name = String(item.path.dropFirst(serverInkPrefix.count).dropLast(".pkdrawing".count))
        inkManifest[name] = item.kind == .delete ? nil : ctx.transport.version(ctx.project.id, item.path)
        saveManifest()
    }

    private var manifestURL: URL { inkStore.dir.appendingPathComponent("manifest.json") }
    private func loadManifest() -> [String: String] {
        guard let d = try? Data(contentsOf: manifestURL), let m = try? JSONSerialization.jsonObject(with: d) as? [String: String] else { return [:] }
        return m
    }
    private func saveManifest() {
        if let d = try? JSONSerialization.data(withJSONObject: inkManifest) { try? d.write(to: manifestURL, options: .atomic) }
    }

    /// Downloads drawings that changed on the server (another install, an undo) unless local edits are queued.
    func syncInkFromServer() async {
        guard let entries = try? await ctx.api.tree(ctx.project.id, prefix: serverInkPrefix) else { return }
        let p = ctx.project.id
        var serverNames = Set<String>()
        for e in entries {
            ctx.transport.setVersion(p, e.path, e.sha)
            guard e.path.hasSuffix(".pkdrawing") else { continue }
            let name = String(e.path.dropFirst(serverInkPrefix.count).dropLast(".pkdrawing".count))
            serverNames.insert(name)
            guard let num = Int(name), inkManifest[name] != e.sha, ctx.outbox.pending(project: p, path: e.path).isEmpty else { continue }
            guard let got = try? await ctx.api.getFile(p, e.path) else { continue }
            let idx = num - 1
            inkStore.writeDownloaded(got.data, pageIndex: idx)
            inkManifest[name] = got.sha
            if let o = overlays[idx], let d = try? PKDrawing(data: got.data) {
                o.isLoading = true
                o.canvas.drawing = d
                o.isLoading = false
            }
        }
        // drawings deleted on the server (e.g. undo) and not edited here since
        for (name, _) in inkManifest where !serverNames.contains(name) {
            let path = serverInkPrefix + name + ".pkdrawing"
            guard ctx.outbox.pending(project: p, path: path).isEmpty, let num = Int(name) else { continue }
            inkStore.remove(num - 1)
            inkManifest[name] = nil
            if let o = overlays[num - 1] {
                o.isLoading = true
                o.canvas.drawing = PKDrawing()
                o.isLoading = false
            }
        }
        saveManifest()
    }

    /// Number of strokes on a page (UI tests).
    func strokeCount(page n: Int) -> Int {
        if let o = overlays[n - 1] { return o.canvas.drawing.strokes.count }
        return inkStore.load(n - 1)?.strokes.count ?? 0
    }

    // MARK: tools

    func toolPickerSelectedToolDidChange(_ toolPicker: PKToolPicker) {
        currentTool = toolPicker.selectedTool
        for o in overlays.values { o.canvas.tool = currentTool }
    }

    // MARK: zoom sharpness (S1 "Sharp zoom ink", off by default)

    private var scaleWork: DispatchWorkItem?

    @objc private func scaleChanged() {
        guard AppConfig.sharpZoomInk else { return }
        scaleWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.updateAllRenderScales() }
        scaleWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: w)
    }

    func sharpZoomChanged() {
        if AppConfig.sharpZoomInk { updateAllRenderScales() } else { for o in overlays.values { o.setRenderMagnification(1) } }
    }

    func updateAllRenderScales() { for o in overlays.values { updateRenderScale(o) } }

    func updateRenderScale(_ o: InkPageOverlay) {
        guard o.window != nil else { return }
        let r = o.convert(o.bounds, to: nil)
        let m = r.width / max(o.pageSize.width, 1)
        guard m.isFinite, m > 0 else { return }
        o.setRenderMagnification(AppConfig.sharpZoomInk ? m : 1)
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

/// PDFView that can be first responder (reader shortcuts with no web focus, and the PencilKit tool picker),
/// and whose shortcuts win over PDFView's built-in ones with the same keys (S4: unique `lh…` selectors).
final class ReaderPDFView: PDFView {
    weak var reader: ReaderViewController?
    override var canBecomeFirstResponder: Bool { true }

    override var keyCommands: [UIKeyCommand]? {
        let mine = reader?.host?.readerKeyCommands() ?? []
        let inherited = (super.keyCommands ?? []).filter { c in
            !mine.contains { $0.input == c.input && $0.modifierFlags == c.modifierFlags }
        }
        return mine + inherited
    }
}
