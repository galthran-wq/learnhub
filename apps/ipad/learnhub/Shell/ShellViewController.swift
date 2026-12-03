import PDFKit
import SwiftUI
import UIKit
import WebKit

/// S4 shell: native PDFKit reader (main area) + a WKWebView side panel, joined by `Bridge`.
final class ShellViewController: UIViewController, UIGestureRecognizerDelegate {
    let reader = ReaderPDFView()
    let webView: WKWebView
    let bridge = Bridge()
    private let toolbar = UIStackView()
    private let divider = UIView()
    private let statusLabel = UILabel()
    private let benchLabel = UILabel()
    private var panelWidth: NSLayoutConstraint!
    private var lastPanelWidth: CGFloat = 380
    /// Page numbers (1-based). PDFKit's `currentDestination` was imprecise in continuous mode
    /// (going back to it landed 3 pages off in CI), so the stack stores pages.
    private var backStack: [Int] = []
    private let stalls = MainThreadStallMonitor()
    private var selectionWork: Task<Void, Never>?

    // Debug state, exposed to XCUITest through the accessibility value of `debugStatus`.
    private var webInputFocused = false
    private var lastReply: [String: Any] = [:]
    private var lastChat = ""
    private var askAI = ""
    private var lastQuoteScreenRect: CGRect?
    private var requestCount = 0
    private var pageEvents = 0

    init() {
        let config = WKWebViewConfiguration()
        webView = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: Bridge.name)
        bridge.webView = webView
    }

    required init?(coder: NSCoder) { fatalError() }

    // MARK: Layout
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground

        reader.accessibilityIdentifier = "pdfView"
        reader.displayMode = .singlePageContinuous
        reader.displayDirection = .vertical
        reader.autoScales = true
        reader.usePageViewController(false)
        reader.shell = self
        if let url = Bundle.main.url(forResource: "book", withExtension: "pdf"), let doc = PDFDocument(url: url) {
            reader.document = doc
            reader.accessibilityValue = "pages:\(doc.pageCount)"
        } else {
            reader.accessibilityValue = "pages:0"
        }
        let tap = UITapGestureRecognizer(target: self, action: #selector(readerTapped))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        reader.addGestureRecognizer(tap)

        webView.accessibilityIdentifier = "webPanel"
        webView.isInspectable = true
        webView.scrollView.keyboardDismissMode = .none
        if let index = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web") {
            webView.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        }

        divider.backgroundColor = .separator
        divider.accessibilityIdentifier = "panelDivider"
        divider.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragDivider(_:))))
        let grip = UIView()
        grip.backgroundColor = .secondaryLabel
        grip.layer.cornerRadius = 2
        grip.translatesAutoresizingMaskIntoConstraints = false
        divider.addSubview(grip)

        toolbar.axis = .horizontal
        toolbar.spacing = 8
        toolbar.isLayoutMarginsRelativeArrangement = true
        toolbar.directionalLayoutMargins = .init(top: 0, leading: 12, bottom: 0, trailing: 12)
        let title = UILabel()
        title.text = "learnhub · S4 shell"
        title.font = .preferredFont(forTextStyle: .headline)
        toolbar.addArrangedSubview(title)
        toolbar.addArrangedSubview(UIView())
        for (label, id, action) in [("Back", "backButton", #selector(lhGoBack)),
                                    ("Highlight", "highlightButton", #selector(lhHighlightSelection)),
                                    ("Ask AI", "askAIButton", #selector(lhAskAI)),
                                    ("Panel", "togglePanelButton", #selector(lhTogglePanel))] {
            var cfg = UIButton.Configuration.bordered()
            cfg.title = label
            let b = UIButton(configuration: cfg, primaryAction: nil)
            b.addTarget(self, action: action, for: .touchUpInside)
            b.accessibilityIdentifier = id
            toolbar.addArrangedSubview(b)
        }

        for l in [statusLabel, benchLabel] {
            l.font = .monospacedSystemFont(ofSize: 10, weight: .regular)
            l.numberOfLines = 2
            l.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.85)
            l.isAccessibilityElement = true
        }
        statusLabel.accessibilityIdentifier = "debugStatus"
        benchLabel.accessibilityIdentifier = "benchResult"
        benchLabel.text = "bench: -"

        for v in [toolbar, reader, divider, webView, statusLabel, benchLabel] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        let safe = view.safeAreaLayoutGuide
        panelWidth = webView.widthAnchor.constraint(equalToConstant: lastPanelWidth)
        NSLayoutConstraint.activate([
            toolbar.topAnchor.constraint(equalTo: safe.topAnchor),
            toolbar.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            toolbar.heightAnchor.constraint(equalToConstant: 48),
            reader.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            reader.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            reader.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            divider.leadingAnchor.constraint(equalTo: reader.trailingAnchor),
            divider.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            divider.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            divider.widthAnchor.constraint(equalToConstant: 12),
            grip.centerXAnchor.constraint(equalTo: divider.centerXAnchor),
            grip.centerYAnchor.constraint(equalTo: divider.centerYAnchor),
            grip.widthAnchor.constraint(equalToConstant: 4),
            grip.heightAnchor.constraint(equalToConstant: 44),
            webView.leadingAnchor.constraint(equalTo: divider.trailingAnchor),
            webView.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            webView.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            webView.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
            panelWidth,
            statusLabel.leadingAnchor.constraint(equalTo: reader.leadingAnchor, constant: 8),
            statusLabel.trailingAnchor.constraint(lessThanOrEqualTo: reader.trailingAnchor, constant: -8),
            statusLabel.bottomAnchor.constraint(equalTo: benchLabel.topAnchor, constant: -2),
            benchLabel.leadingAnchor.constraint(equalTo: reader.leadingAnchor, constant: 8),
            benchLabel.trailingAnchor.constraint(lessThanOrEqualTo: reader.trailingAnchor, constant: -8),
            benchLabel.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
        ])

        NotificationCenter.default.addObserver(self, selector: #selector(pageChanged), name: .PDFViewPageChanged, object: reader)
        NotificationCenter.default.addObserver(self, selector: #selector(selectionChanged), name: .PDFViewSelectionChanged, object: reader)
        registerBridgeHandlers()
        stalls.start()
        updateStatus()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        reader.becomeFirstResponder()
        updateStatus()
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc private func readerTapped() {
        if !reader.isFirstResponder { reader.becomeFirstResponder() }
        updateStatus()
    }

    @objc private func dragDivider(_ pan: UIPanGestureRecognizer) {
        let maxX = view.safeAreaLayoutGuide.layoutFrame.maxX
        let w = min(max(maxX - pan.location(in: view).x - 6, 0), view.bounds.width * 0.6)
        panelWidth.constant = w
        if pan.state == .ended || pan.state == .cancelled {
            if w < 200 { setPanel(width: 0) } else { lastPanelWidth = w }
        }
    }

    @objc func lhTogglePanel() {
        key("lhTogglePanel")
        setPanel(width: panelWidth.constant > 0 ? 0 : lastPanelWidth)
    }

    private func setPanel(width: CGFloat) {
        if width == 0, webInputFocused { focusReader() }
        UIView.animate(withDuration: 0.2) {
            self.panelWidth.constant = width
            self.view.layoutIfNeeded()
        }
        updateStatus()
    }

    // MARK: Keyboard
    /// Reader shortcuts. ⌘H is taken by iPadOS (Home), so highlight is ⌘⇧H.
    /// The list depends on focus so the native reader and the web panel never fight:
    /// - while the web chat input is focused, ⌘↑/⌘↓ are *not* offered (they stay caret
    ///   movement in the text field) and Esc is offered (blur the input, focus the reader);
    /// - otherwise ⌘↑/⌘↓ turn pages and Esc is left alone.
    /// `wantsPriorityOverSystemBehavior = true`: without it, ⌘↓/⌘↑/⌘[ never reached us in
    /// the simulator (run 47178861351 attempt 2) while letter shortcuts did.
    func activeKeyCommands() -> [UIKeyCommand] {
        func cmd(_ title: String, _ input: String, _ mods: UIKeyModifierFlags, _ action: Selector) -> UIKeyCommand {
            let c = UIKeyCommand(title: title, action: action, input: input, modifierFlags: mods)
            c.wantsPriorityOverSystemBehavior = true
            return c
        }
        var list = [
            cmd("Back", "[", .command, #selector(lhGoBack)),
            cmd("Highlight selection", "h", [.command, .shift], #selector(lhHighlightSelection)),
            cmd("Ask AI about selection", "j", .command, #selector(lhAskAI)),
            cmd(webInputFocused ? "Leave chat" : "Focus chat", "l", .command, #selector(lhFocusChat)),
            cmd("Toggle panel", "\\", .command, #selector(lhTogglePanel)),
        ]
        if webInputFocused {
            list.append(cmd("Leave chat", UIKeyCommand.inputEscape, [], #selector(lhLeaveChat)))
        } else {
            list.insert(cmd("Next page", UIKeyCommand.inputDownArrow, .command, #selector(lhNextPage)), at: 0)
            list.insert(cmd("Previous page", UIKeyCommand.inputUpArrow, .command, #selector(lhPreviousPage)), at: 1)
            list.append(cmd("Next page (Page Down)", UIKeyCommand.inputPageDown, [], #selector(lhNextPage)))
            list.append(cmd("Previous page (Page Up)", UIKeyCommand.inputPageUp, [], #selector(lhPreviousPage)))
            list.append(cmd("Next page (⌘⇧])", "]", [.command, .shift], #selector(lhNextPage)))
        }
        return list
    }

    override var keyCommands: [UIKeyCommand]? { activeKeyCommands() }
    override var canBecomeFirstResponder: Bool { true }

    private var lastKey = ""
    /// Raw key presses that reached the responder chain unhandled (diagnostics for test 4).
    var lastPresses: [String] = []
    func recordPresses(_ presses: Set<UIPress>, at where_: String) {
        for p in presses {
            guard let k = p.key else { continue }
            lastPresses.append("\(where_):\(k.modifierFlags.rawValue):\(k.keyCode.rawValue):\(k.charactersIgnoringModifiers.unicodeScalars.map { String($0.value, radix: 16) }.joined(separator: ","))")
        }
        if lastPresses.count > 12 { lastPresses.removeFirst(lastPresses.count - 12) }
        updateStatus()
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        recordPresses(presses, at: "vc")
        super.pressesBegan(presses, with: event)
    }
    private func key(_ name: String) { lastKey = name; updateStatus() }

    @objc func lhNextPage() { key("lhNextPage"); go(pageOffset: 1) }
    @objc func lhPreviousPage() { key("lhPreviousPage"); go(pageOffset: -1) }

    private func go(pageOffset: Int) {
        guard let doc = reader.document else { return }
        let target = currentPageNumber - 1 + pageOffset
        guard target >= 0, target < doc.pageCount, let page = doc.page(at: target) else { return }
        reader.go(to: page)
    }

    @objc func lhLeaveChat() {
        key("lhLeaveChat")
        Task { @MainActor in
            _ = try? await bridge.request("blurInput", [:])
            webInputFocused = false
            focusReader()
        }
    }

    @objc func lhGoBack() {
        key("back")
        guard let n = backStack.popLast(), let page = reader.document?.page(at: n - 1) else { return }
        reader.go(to: page)
        updateStatus()
    }

    @objc func lhFocusChat() {
        key("lhFocusChat")
        if webInputFocused { return lhLeaveChat() }  // ⌘L toggles between chat and reader
        if panelWidth.constant == 0 { setPanel(width: lastPanelWidth) }
        Task { @MainActor in
            webView.becomeFirstResponder()
            let r = try? await bridge.request("focusInput", [:])
            lastReply = ["type": "focusInput", "result": r ?? "error"]
            updateStatus()
        }
    }

    func focusReader() {
        reader.becomeFirstResponder()
        updateStatus()
    }

    // MARK: Reader events -> web
    @objc private func pageChanged() {
        pageEvents += 1
        bridge.emit("pageChanged", ["page": currentPageNumber, "pageCount": reader.document?.pageCount ?? 0])
        updateStatus()
    }

    @objc private func selectionChanged() {
        selectionWork?.cancel()
        selectionWork = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 150_000_000)
            guard let self, !Task.isCancelled else { return }
            self.bridge.emit("selectionChanged", self.selectionPayload() ?? ["text": ""])
            self.updateStatus()
        }
    }

    private var currentPageNumber: Int {
        guard let p = reader.currentPage, let d = reader.document else { return 0 }
        return d.index(for: p) + 1
    }

    private func selectionPayload() -> [String: Any]? {
        guard let sel = reader.currentSelection, let text = sel.string,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let page = sel.pages.first, let doc = reader.document else { return nil }
        return ["text": text, "page": doc.index(for: page) + 1]
    }

    @objc func lhAskAI() {
        key("askAI")
        guard let sel = selectionPayload() else { askAI = "no_selection"; updateStatus(); return }
        Task { @MainActor in
            do {
                let r = try await bridge.request("askAI", sel)
                askAI = "delivered:\(sel["text"] as? String ?? "")"
                lastReply = ["type": "askAI", "result": r ?? NSNull()]
            } catch {
                askAI = "error:\(error)"
            }
            updateStatus()
        }
    }

    @objc func lhHighlightSelection() {
        guard let sel = reader.currentSelection, let doc = reader.document else { return }
        var rects: [[Double]] = []
        var pageNo = 0
        for page in sel.pages {
            pageNo = doc.index(for: page) + 1
            for r in QuoteResolver.lineRects(sel, page: page) {
                addHighlight(r, on: page, color: .systemYellow, key: "user")
                rects.append(rectArray(QuoteResolver.toDisplay(r, on: page)))
            }
        }
        reader.clearSelection()
        bridge.emit("highlightAdded", ["page": pageNo, "text": sel.string ?? "", "rects": rects])
        lastReply = ["type": "lhHighlightSelection", "rects": rects.count]
        updateStatus()
    }

    // MARK: Bridge handlers (web -> reader)
    private func registerBridgeHandlers() {
        bridge.onRequest = { [weak self] _, _ in
            self?.requestCount += 1
            self?.updateStatus()
        }
        bridge.on("navigate") { [unowned self] p in
            let page = try self.page(p)
            if self.currentPageNumber > 0 { self.backStack.append(self.currentPageNumber) }
            if self.backStack.count > 100 { self.backStack.removeFirst() }
            var quoteStatus: Any = NSNull()
            if let q = p["quote"] {
                let (exact, prefix, suffix) = Self.quoteFields(q)
                switch QuoteResolver.resolve(page: page, exact: exact, prefix: prefix, suffix: suffix) {
                case .found(_, _, let rects, _):
                    let r = rects.reduce(rects[0]) { $0.union($1) }
                    self.reader.go(to: r.insetBy(dx: 0, dy: -120), on: page)
                    quoteStatus = "found"
                case .notFound:
                    self.reader.go(to: page); quoteStatus = "not_found"
                case .ambiguous:
                    self.reader.go(to: page); quoteStatus = "ambiguous"
                }
            } else {
                self.reader.go(to: page)
            }
            let res: [String: Any] = ["page": self.reader.document!.index(for: page) + 1, "quote": quoteStatus,
                                      "backDepth": self.backStack.count]
            self.record("navigate", res)
            return res
        }
        bridge.on("back") { [unowned self] _ in
            self.lhGoBack()
            return ["page": self.currentPageNumber, "backDepth": self.backStack.count]
        }
        bridge.on("highlight") { [unowned self] p in
            let page = try self.page(p)
            guard let exact = p["quote"] as? String else { throw Bridge.Failure(code: "bad_payload", message: "quote") }
            let color = Self.color(p["color"] as? String)
            let key = "\(p["page"] ?? 0):\(exact)"
            let res: [String: Any]
            switch QuoteResolver.resolve(page: page, exact: exact, prefix: p["prefix"] as? String, suffix: p["suffix"] as? String) {
            case .found(let range, let sel, let rects, let occ):
                self.removeHighlights(key: key, on: page)
                for r in rects { self.addHighlight(r, on: page, color: color, key: key) }
                let screen = rects.map { self.reader.convert(self.reader.convert($0, from: page), to: nil) }
                self.lastQuoteScreenRect = screen.dropFirst().reduce(screen[0]) { $0.union($1) }
                res = ["status": "ok", "page": p["page"] ?? 0, "text": sel.string ?? "",
                       "range": [range.location, range.length], "occurrences": occ,
                       "rects": rects.map { self.rectArray(QuoteResolver.toDisplay($0, on: page)) }]
            case .notFound:
                res = ["status": "not_found", "page": p["page"] ?? 0]
            case .ambiguous(let n):
                res = ["status": "ambiguous", "page": p["page"] ?? 0, "count": n]
            }
            self.record("highlight", res)
            return res
        }
        bridge.on("clear_highlights") { [unowned self] _ in
            guard let doc = self.reader.document else { return 0 }
            var n = 0
            for i in 0..<doc.pageCount {
                let page = doc.page(at: i)!
                for a in page.annotations where a.userName?.hasPrefix("lh:") == true { page.removeAnnotation(a); n += 1 }
            }
            return n
        }
        bridge.on("view_state") { [unowned self] _ in
            let res = self.viewState()
            self.record("view_state", res)
            return res
        }
        bridge.on("focus_changed") { [unowned self] p in
            self.webInputFocused = p["focused"] as? Bool ?? false
            self.updateStatus()
            return true
        }
        bridge.on("focus_reader") { [unowned self] _ in
            self.focusReader()
            return ["firstResponder": self.reader.isFirstResponder]
        }
        bridge.on("chat_sent") { [unowned self] p in
            self.lastChat = p["text"] as? String ?? ""
            self.updateStatus()
            return true
        }
        bridge.on("bench_native_to_js") { [unowned self] p in
            let n = p["n"] as? Int ?? 50
            var ms: [Double] = []
            for i in 0..<n {
                let t0 = CACurrentMediaTime()
                _ = try await self.bridge.request("ping", ["i": i])
                ms.append((CACurrentMediaTime() - t0) * 1000)
            }
            ms.sort()
            return ["n": n, "p50": ms[ms.count / 2], "p95": ms[Int(Double(ms.count - 1) * 0.95)], "max": ms.last!]
        }
        bridge.on("stalls_reset") { [unowned self] _ in self.stalls.reset(); return true }
        bridge.on("stalls") { [unowned self] _ in self.stalls.stats() }
        bridge.on("bench_result") { [unowned self] p in
            let data = (try? JSONSerialization.data(withJSONObject: p, options: [.sortedKeys])) ?? Data()
            let json = String(data: data, encoding: .utf8) ?? "{}"
            self.benchLabel.accessibilityValue = json
            self.benchLabel.text = p["summary"] as? String ?? json
            print("S4_BENCH \(json)")
            return true
        }
    }

    private func page(_ p: [String: Any]) throws -> PDFPage {
        guard let n = p["page"] as? Int, let doc = reader.document, n >= 1, n <= doc.pageCount,
              let page = doc.page(at: n - 1) else {
            throw Bridge.Failure(code: "bad_page", message: "\(p["page"] ?? "nil")")
        }
        return page
    }

    private static func quoteFields(_ q: Any) -> (String, String?, String?) {
        if let s = q as? String { return (s, nil, nil) }
        let d = q as? [String: Any] ?? [:]
        return (d["exact"] as? String ?? "", d["prefix"] as? String, d["suffix"] as? String)
    }

    private static func color(_ s: String?) -> UIColor {
        switch s {
        case "green": return .systemGreen
        case "blue": return .systemBlue
        case "pink": return .systemPink
        default: return .systemYellow
        }
    }

    private func addHighlight(_ r: CGRect, on page: PDFPage, color: UIColor, key: String) {
        let a = PDFAnnotation(bounds: r, forType: .highlight, withProperties: nil)
        a.color = color.withAlphaComponent(0.45)
        a.userName = "lh:\(key)"
        page.addAnnotation(a)
    }

    private func removeHighlights(key: String, on page: PDFPage) {
        for a in page.annotations where a.userName == "lh:\(key)" { page.removeAnnotation(a) }
    }

    private func rectArray(_ r: CGRect) -> [Double] {
        [r.minX, r.minY, r.width, r.height].map { (Double($0) * 100).rounded() / 100 }
    }

    private func viewState() -> [String: Any] {
        var s: [String: Any] = ["page": currentPageNumber, "pageCount": reader.document?.pageCount ?? 0,
                                "zoom": Double(reader.scaleFactor),
                                "visiblePages": reader.visiblePages.compactMap { p in reader.document.map { $0.index(for: p) + 1 } },
                                "backDepth": backStack.count]
        if let sel = selectionPayload() { s["selection"] = sel }
        return s
    }

    private func record(_ type: String, _ res: [String: Any]) {
        lastReply = res.merging(["type": type]) { a, _ in a }
        updateStatus()
    }

    // MARK: Debug status
    private var focusName: String {
        if webInputFocused { return "web" }
        if reader.isFirstResponder { return "reader" }
        return "other"
    }

    func updateStatus() {
        var s: [String: Any] = ["page": currentPageNumber, "pageCount": reader.document?.pageCount ?? 0,
                                "focus": focusName, "webFirstResponder": webView.scrollView.subviews.contains { $0.isFirstResponder },
                                "lastReply": lastReply, "lastChat": lastChat, "askAI": askAI,
                                "selection": selectionPayload()?["text"] ?? "", "backDepth": backStack.count,
                                "panelWidth": Double(panelWidth?.constant ?? 0), "requests": requestCount,
                                "pageEvents": pageEvents, "lastKey": lastKey, "presses": lastPresses,
                                "pdfViewKeyCommands": reader.inheritedKeyCommandNames]
        if let r = lastQuoteScreenRect { s["quoteScreenRect"] = [r.minX, r.minY, r.width, r.height].map(Double.init) }
        let data = (try? JSONSerialization.data(withJSONObject: s, options: [.sortedKeys])) ?? Data()
        statusLabel.accessibilityValue = String(data: data, encoding: .utf8)
        statusLabel.text = "page \(currentPageNumber)/\(reader.document?.pageCount ?? 0) · focus=\(focusName) · back=\(backStack.count) · last=\(lastReply["type"] ?? "-") \(lastReply["status"] ?? "")"
    }
}

/// PDFView that can be first responder (so reader shortcuts work with no web focus) and that
/// lets the shell's key commands win over any built-in PDFView command with the same keys.
final class ReaderPDFView: PDFView {
    weak var shell: ShellViewController?
    override var canBecomeFirstResponder: Bool { true }

    var inheritedKeyCommandNames: [String] {
        (super.keyCommands ?? []).map { "\($0.modifierFlags.rawValue):\($0.input ?? "")" }
    }

    override var keyCommands: [UIKeyCommand]? {
        let mine = shell?.activeKeyCommands() ?? []
        let inherited = (super.keyCommands ?? []).filter { c in
            !mine.contains { $0.input == c.input && $0.modifierFlags == c.modifierFlags }
        }
        return mine + inherited
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        shell?.recordPresses(presses, at: "reader")
        super.pressesBegan(presses, with: event)
    }

    override func becomeFirstResponder() -> Bool {
        let ok = super.becomeFirstResponder()
        shell?.updateStatus()
        return ok
    }
}

struct ShellView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> ShellViewController { ShellViewController() }
    func updateUIViewController(_ vc: ShellViewController, context: Context) {}
}

/// Measures how long the main thread is unavailable: a CADisplayLink callback that arrives late
/// means the main run loop was busy (layout, PDF drawing, our handlers). Diagnostics for test 1.
final class MainThreadStallMonitor: NSObject {
    private var link: CADisplayLink?
    private var last: CFTimeInterval = 0
    private var gaps: [Double] = []

    func start() {
        link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func tick(_ l: CADisplayLink) {
        if last > 0 { gaps.append((l.timestamp - last) * 1000) }
        last = l.timestamp
        if gaps.count > 20000 { gaps.removeFirst(10000) }
    }

    func reset() { gaps.removeAll(); last = 0 }

    func stats() -> [String: Any] {
        let s = gaps.sorted()
        guard !s.isEmpty else { return ["n": 0] }
        let total = s.reduce(0, +)
        let over50 = s.filter { $0 > 50 }
        return ["frames": s.count, "p50": s[s.count / 2], "p95": s[Int(Double(s.count - 1) * 0.95)], "max": s.last!,
                "stallsOver50ms": over50.count, "msInStallsOver50ms": over50.reduce(0, +), "totalMs": total]
    }
}
