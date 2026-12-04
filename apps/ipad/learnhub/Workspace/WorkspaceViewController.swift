import PDFKit
import SwiftUI
import UIKit

/// The project workspace (style of prototypes/ui-v3): one bar on top, two panes side by side (a native reader
/// and a second pane: a web panel or another reader), and the chat as a side panel. Joins the native readers,
/// the web panels (bridge, 0003) and the live channel (client tools, 0020).
@MainActor
final class WorkspaceViewController: UIViewController, ReaderHost, UIGestureRecognizerDelegate {
    let ctx: ProjectContext
    var onExit: (() -> Void)?
    var onLogout: (() -> Void)?
    private var layout: WorkspaceLayout
    private let startSource: String?

    // bar
    private let bar = UIView()
    private let homeButton = UIButton(type: .system)
    private let backPill = UIButton(type: .system)
    private let titleLabel = UILabel()
    private let syncButton = UIButton(type: .system)
    private let modeButton = UIButton(type: .system)
    private let highlightButton = UIButton(type: .system)
    private let listButton = UIButton(type: .system)
    private let bookmarkButton = UIButton(type: .system)
    private let splitButton = UIButton(type: .system)
    private let chatButton = UIButton(type: .system)
    private let moreButton = UIButton(type: .system)
    private static let barHeight: CGFloat = 50

    // panes
    private let area = UIView()
    private var primary: PaneController!
    private var secondary: PaneController?
    private let divider = UIView()
    private let chatDivider = UIView()
    private var chat: WebPanelController?
    private let chatContainer = UIView()
    private let walkthroughView = WalkthroughControl()
    private let toast = UILabel()
    private(set) weak var activeReader: ReaderViewController?

    private(set) var inputMode: InputMode = InputMode(rawValue: UserDefaults.standard.string(forKey: "inputMode") ?? "") ?? .draw
    private var webInputFocused = false
    private var walkthrough: [String: Any]?
    private var lastToolResult: [String: Any] = [:]
    private var lastBridgeEvent = ""
    private var listeners: [UUID] = []

    // UI-test diagnostics
    private let debugLabel = UILabel()
    private let debugField = UITextField()
    private let inkStatus = UILabel()

    init(ctx: ProjectContext, source: String?) {
        self.ctx = ctx
        startSource = source
        layout = WorkspaceLayout.load(project: ctx.project.id) ?? WorkspaceLayout()
        if AppConfig.isUITest && WorkspaceLayout.load(project: ctx.project.id) == nil { layout.chatOpen = false }
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    // MARK: setup

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        buildBar()
        area.backgroundColor = .systemGray5
        view.addSubview(area)
        chatContainer.backgroundColor = .systemBackground
        view.addSubview(chatContainer)
        for (d, id) in [(divider, "paneDivider"), (chatDivider, "chatDivider")] {
            d.backgroundColor = .separator
            d.accessibilityIdentifier = id
            d.isAccessibilityElement = true
            let grip = UIView(frame: CGRect(x: 0, y: 0, width: 4, height: 40))
            grip.backgroundColor = .tertiaryLabel
            grip.layer.cornerRadius = 2
            grip.tag = 7
            d.addSubview(grip)
            view.addSubview(d)
        }
        divider.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragDivider(_:))))
        chatDivider.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragChatDivider(_:))))

        walkthroughView.isHidden = true
        walkthroughView.onAction = { [weak self] a in self?.walkthroughStep(a) }
        view.addSubview(walkthroughView)

        toast.backgroundColor = UIColor.label.withAlphaComponent(0.85)
        toast.textColor = .systemBackground
        toast.font = .systemFont(ofSize: 14, weight: .medium)
        toast.textAlignment = .center
        toast.layer.cornerRadius = 10
        toast.clipsToBounds = true
        toast.alpha = 0
        toast.numberOfLines = 0
        toast.accessibilityIdentifier = "toast"
        view.addSubview(toast)

        if AppConfig.isUITest { buildDebug() }

        // panes from the saved layout (or the source picked in the project list)
        var first = layout.primary
        if let s = startSource { first = .reader(source: s, page: pageFor(source: s)) }
        if first == nil, let s = ctx.sources.first(where: { $0.isReady }) { first = .reader(source: s.id, page: 1) }
        primary = makePane(.primary, first ?? .web(path: "/p/\(ctx.project.id)", title: "Project"))
        if let sec = layout.secondary, sec != first { secondary = makePane(.secondary, sec) }
        if layout.chatOpen { openChat() }

        ctx.live.onRequest = { [weak self] type, payload in
            guard let self else { throw BridgeFailure(code: "no_reader", message: "no reader") }
            return try await self.handleTool(type, payload, from: "ws")
        }
        listeners.append(ctx.onEvent { [weak self] type, payload in
            if type == "source_status" { self?.updateBar() }
        })
        NotificationCenter.default.addObserver(self, selector: #selector(outboxChanged), name: Outbox.changed, object: nil)
        ctx.start()
        updateBar()
        updateChrome()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        activeReader?.updateToolPicker()
        _ = activeReader?.pdfView.becomeFirstResponder()
    }

    func shutdown() {
        primary?.reader?.saveAll()
        secondary?.reader?.saveAll()
        primary?.web?.inkLayer = nil
        secondary?.web?.inkLayer = nil
        saveLayout()
        for l in listeners { ctx.removeListener(l) }
        ctx.live.onRequest = nil
        ctx.stop()
    }

    private func pageFor(source: String) -> Int {
        if case .reader(let s, let p)? = layout.primary, s == source { return p }
        if case .reader(let s, let p)? = layout.secondary, s == source { return p }
        return 1
    }

    private func barButton(_ b: UIButton, _ symbol: String, _ label: String, _ id: String, _ action: Selector) {
        var cfg = UIButton.Configuration.plain()
        cfg.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .regular))
        cfg.contentInsets = .init(top: 6, leading: 8, bottom: 6, trailing: 8)
        b.configuration = cfg
        b.accessibilityIdentifier = id
        b.accessibilityLabel = label
        b.addTarget(self, action: action, for: .touchUpInside)
        b.isPointerInteractionEnabled = true
    }

    private func buildBar() {
        bar.backgroundColor = .systemBackground
        view.addSubview(bar)
        barButton(homeButton, "square.grid.2x2", "Projects", "homeButton", #selector(lhExit))
        var pill = UIButton.Configuration.tinted()
        pill.cornerStyle = .capsule
        pill.image = UIImage(systemName: "arrow.uturn.backward", withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .semibold))
        pill.imagePadding = 4
        pill.contentInsets = .init(top: 4, leading: 10, bottom: 4, trailing: 10)
        backPill.configuration = pill
        backPill.accessibilityIdentifier = "backPill"
        backPill.addTarget(self, action: #selector(lhGoBack), for: .touchUpInside)
        backPill.isHidden = true
        titleLabel.font = .systemFont(ofSize: 15, weight: .semibold)
        titleLabel.lineBreakMode = .byTruncatingMiddle
        titleLabel.accessibilityIdentifier = "workspaceTitle"
        titleLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        barButton(syncButton, "checkmark.icloud", "Sync", "syncStatus", #selector(syncTapped))
        barButton(modeButton, "pencil.tip", "Pencil draws", "modeToggle", #selector(lhToggleMode))
        barButton(highlightButton, "highlighter", "Highlight selection", "highlightButton", #selector(lhHighlightSelection))
        barButton(listButton, "list.bullet.rectangle", "Annotations, bookmarks, contents", "annotationsButton", #selector(showList))
        barButton(bookmarkButton, "bookmark", "Bookmark page", "bookmarkButton", #selector(lhToggleBookmark))
        barButton(splitButton, "rectangle.split.2x1", "Second pane", "splitButton", #selector(toggleSplit))
        barButton(chatButton, "bubble.left.and.text.bubble.right", "Chat", "chatButton", #selector(lhToggleChat))
        barButton(moreButton, "ellipsis.circle", "More", "moreButton", #selector(noop))
        moreButton.showsMenuAsPrimaryAction = true
        moreButton.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in done(self?.moreMenu() ?? []) }])

        titleLabel.setContentHuggingPriority(.defaultLow - 10, for: .horizontal)
        for b in [homeButton, backPill, syncButton, modeButton, highlightButton, listButton, bookmarkButton, splitButton, chatButton, moreButton] {
            b.setContentHuggingPriority(.required, for: .horizontal)
            b.setContentCompressionResistancePriority(.required, for: .horizontal)
        }
        let left = UIStackView(arrangedSubviews: [homeButton, backPill, titleLabel])
        left.spacing = 6
        left.alignment = .center
        let right = UIStackView(arrangedSubviews: [syncButton, modeButton, highlightButton, listButton, bookmarkButton, splitButton, chatButton, moreButton])
        right.spacing = 0
        right.alignment = .center
        let row = UIStackView(arrangedSubviews: [left, right])
        row.spacing = 8
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        bar.addSubview(row)
        let line = UIView()
        line.backgroundColor = .separator
        line.translatesAutoresizingMaskIntoConstraints = false
        bar.addSubview(line)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            row.trailingAnchor.constraint(equalTo: bar.safeAreaLayoutGuide.trailingAnchor, constant: -8),
            row.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
            row.heightAnchor.constraint(equalToConstant: Self.barHeight),
            line.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
            line.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
            line.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
            line.heightAnchor.constraint(equalToConstant: 0.5),
        ])
    }

    @objc private func noop() {}

    private func moreMenu() -> [UIMenuElement] {
        [
            UIAction(title: "Sharp zoom ink", image: UIImage(systemName: "plus.magnifyingglass"),
                     state: AppConfig.sharpZoomInk ? .on : .off) { [weak self] _ in
                AppConfig.sharpZoomInk.toggle()
                self?.primary.reader?.sharpZoomChanged()
                self?.secondary?.reader?.sharpZoomChanged()
            },
            UIAction(title: "Clear tutor marks", image: UIImage(systemName: "eraser")) { [weak self] _ in
                _ = self?.primary.reader?.toolClearAnnotations()
                _ = self?.secondary?.reader?.toolClearAnnotations()
            },
            UIAction(title: "Upload PDF…", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in self?.lhExit() },
            UIMenu(title: "", options: .displayInline, children: [
                UIAction(title: "Server: \(ctx.api.base.hostKey)", attributes: .disabled) { _ in },
                UIAction(title: "Device: \(ctx.device)", attributes: .disabled) { _ in },
                UIAction(title: "Log out", image: UIImage(systemName: "rectangle.portrait.and.arrow.right"), attributes: .destructive) { [weak self] _ in
                    self?.onLogout?()
                },
            ]),
        ]
    }

    // MARK: layout

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutPanes()
    }

    private func layoutPanes() {
        let safe = view.safeAreaInsets
        bar.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: safe.top + Self.barHeight)
        let top = bar.frame.maxY
        let full = CGRect(x: safe.left, y: top, width: view.bounds.width - safe.left - safe.right, height: view.bounds.height - top)
        var chatW: CGFloat = 0
        if chat != nil && layout.chatOpen {
            chatW = min(max(300, CGFloat(layout.chatWidth)), full.width * 0.6)
        }
        let dividerW: CGFloat = 10
        chatContainer.isHidden = chatW == 0
        chatDivider.isHidden = chatW == 0
        chatContainer.frame = CGRect(x: full.maxX - chatW, y: top, width: chatW, height: full.height)
        chatDivider.frame = CGRect(x: chatContainer.frame.minX - (chatW > 0 ? dividerW : 0), y: top, width: chatW > 0 ? dividerW : 0, height: full.height)
        let paneArea = CGRect(x: full.minX, y: top, width: max(0, chatDivider.frame.minX - full.minX), height: full.height)
        area.frame = paneArea
        if let secondary {
            let leftW = (paneArea.width - dividerW) * CGFloat(layout.ratio)
            let l = CGRect(x: paneArea.minX, y: top, width: leftW, height: paneArea.height)
            let r = CGRect(x: l.maxX + dividerW, y: top, width: paneArea.maxX - l.maxX - dividerW, height: paneArea.height)
            divider.isHidden = false
            divider.frame = CGRect(x: l.maxX, y: top, width: dividerW, height: paneArea.height)
            (layout.swapped ? secondary : primary).view.frame = l
            (layout.swapped ? primary : secondary).view.frame = r
        } else {
            divider.isHidden = true
            primary.view.frame = paneArea
        }
        for d in [divider, chatDivider] {
            d.viewWithTag(7)?.center = CGPoint(x: d.bounds.midX, y: d.bounds.midY)
        }
        if let ar = activeReader, let pane = paneOf(ar) {
            let f = pane.view.frame
            let size = walkthroughView.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
            walkthroughView.frame = CGRect(x: f.midX - size.width / 2, y: f.minY + PaneController.headerHeight + 10, width: size.width, height: size.height)
        } else {
            let size = walkthroughView.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
            walkthroughView.frame = CGRect(x: paneArea.midX - size.width / 2, y: top + PaneController.headerHeight + 10, width: size.width, height: size.height)
        }
        let tw = min(view.bounds.width - 80, 520)
        let th = toast.sizeThatFits(CGSize(width: tw - 24, height: 200)).height + 20
        toast.frame = CGRect(x: view.bounds.midX - tw / 2, y: view.bounds.height - safe.bottom - th - 24, width: tw, height: th)
        if AppConfig.isUITest {
            debugField.frame = CGRect(x: paneArea.minX + 8, y: view.bounds.height - safe.bottom - 70, width: 260, height: 28)
            inkStatus.frame = CGRect(x: paneArea.minX + 276, y: view.bounds.height - safe.bottom - 70, width: 200, height: 28)
            debugLabel.frame = CGRect(x: paneArea.minX + 8, y: view.bounds.height - safe.bottom - 38, width: min(paneArea.width - 16, 700), height: 30)
        }
    }

    @objc private func dragDivider(_ g: UIPanGestureRecognizer) {
        let x = g.location(in: view).x - area.frame.minX
        layout.ratio = Double(min(max(x / max(area.frame.width, 1), 0.2), 0.8))
        view.setNeedsLayout()
        if g.state == .ended { saveLayout() }
    }

    @objc private func dragChatDivider(_ g: UIPanGestureRecognizer) {
        let w = view.bounds.width - view.safeAreaInsets.right - g.location(in: view).x - 5
        if g.state == .ended && w < 220 {
            setChat(open: false)
            return
        }
        layout.chatWidth = Double(max(300, w))
        view.setNeedsLayout()
        if g.state == .ended { saveLayout() }
    }

    private func saveLayout() {
        layout.primary = currentContent(primary)
        layout.secondary = secondary.map { currentContent($0) }
        layout.save(project: ctx.project.id)
    }

    private func currentContent(_ p: PaneController) -> PaneContent {
        if let r = p.reader { return .reader(source: r.source.id, page: max(1, r.currentPageNumber)) }
        return p.content
    }

    // MARK: panes

    private func makePane(_ slot: PaneController.Slot, _ content: PaneContent) -> PaneController {
        let p = PaneController(slot: slot, content: content)
        addChild(p)
        view.insertSubview(p.view, aboveSubview: area)
        p.didMove(toParent: self)
        p.menuProvider = { [weak self] pane in self?.paneMenu(pane) ?? UIMenu() }
        p.onClose = { [weak self] pane in self?.closePane(pane) }
        p.onSwap = { [weak self] in self?.swapPanes() }
        show(content, in: p)
        return p
    }

    private func show(_ content: PaneContent, in pane: PaneController) {
        switch content {
        case .reader(let sid, let page):
            let src = ctx.source(sid) ?? Source(id: sid, title: sid)
            let r = ReaderViewController(ctx: ctx, source: src, page: page)
            r.host = self
            pane.show(content, controller: r)
            pane.setTitle(src.displayTitle)
            // a new second pane doesn't take over the bar; replacing the active reader's pane does
            if activeReader == nil || pane === primary || activeReader?.parent == nil { activeReader = r }
        case .web(let path, let title):
            let w = makeWeb(path: path, role: pane.slot.rawValue)
            w.onTitle = { [weak pane] t in if t.lowercased() != "learnhub" { pane?.setTitle(t) } }
            pane.show(content, controller: w)
            pane.setTitle(title)
            if activeReader.map({ paneOf($0) === pane }) == true { activeReader = otherPane(pane)?.reader }
        }
        updateChrome()
        updateBar()
        saveLayoutSoon()
    }

    private var layoutWork: DispatchWorkItem?
    private func saveLayoutSoon() {
        layoutWork?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.saveLayout() }
        layoutWork = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: w)
    }

    private func paneOf(_ r: ReaderViewController) -> PaneController? {
        if primary?.reader === r { return primary }
        if secondary?.reader === r { return secondary }
        return nil
    }

    private func otherPane(_ p: PaneController) -> PaneController? { p === primary ? secondary : primary }

    private var readers: [ReaderViewController] { [primary?.reader, secondary?.reader].compactMap { $0 } }

    private func updateChrome() {
        guard primary != nil else { return }
        primary.setChrome(closable: false, swappable: secondary != nil)
        secondary?.setChrome(closable: true, swappable: true)
        var cfg = splitButton.configuration
        cfg?.image = UIImage(systemName: secondary == nil ? "rectangle.split.2x1" : "rectangle.split.2x1.fill")
        splitButton.configuration = cfg
        updateDebug()
        view.setNeedsLayout()
    }

    /// The pane picker: sources, notes, maps, collections and the project home, plus swap/close.
    private func paneMenu(_ pane: PaneController) -> UIMenu {
        let p = ctx.project.id
        let sources = ctx.sources.filter { $0.isReady }.map { s in
            UIAction(title: s.displayTitle, image: UIImage(systemName: "book"),
                     state: pane.reader?.source.id == s.id ? .on : .off) { [weak self] _ in
                self?.show(.reader(source: s.id, page: self?.pageFor(source: s.id) ?? 1), in: pane)
            }
        }
        let lists = UIDeferredMenuElement { [weak self] done in
            guard let self else { done([]); return }
            Task { @MainActor in
                let tree = (try? await self.ctx.api.tree(p)) ?? []
                func items(_ prefix: String, _ ext: String, _ route: String, _ icon: String) -> [UIMenuElement] {
                    tree.filter { $0.path.hasPrefix(prefix) && $0.path.hasSuffix(ext) }.prefix(60).map { e -> UIMenuElement in
                        let rel = String(e.path.dropFirst(prefix.count))
                        let name = ext == ".jsonl" ? String(rel.dropLast(ext.count)) : rel
                        let title = (name as NSString).lastPathComponent.replacingOccurrences(of: ext, with: "")
                        return UIAction(title: title, subtitle: name.contains("/") ? (name as NSString).deletingLastPathComponent : nil,
                                        image: UIImage(systemName: icon)) { [weak self] _ in
                            self?.show(.web(path: "/p/\(p)/\(route)/\(name)", title: title), in: pane)
                        }
                    }
                }
                done([
                    UIMenu(title: "Notes", image: UIImage(systemName: "note.text"), children: items("notes/", ".md", "notes", "note.text")),
                    UIMenu(title: "Maps", image: UIImage(systemName: "map"), children: items("maps/", ".excalidraw", "maps", "map")),
                    UIMenu(title: "Collections", image: UIImage(systemName: "rectangle.stack"),
                           children: items("collections/", ".jsonl", "collections", "rectangle.stack")),
                ])
            }
        }
        var tail: [UIMenuElement] = [
            UIAction(title: "Project home", image: UIImage(systemName: "house")) { [weak self] _ in
                self?.show(.web(path: "/p/\(p)", title: "Project"), in: pane)
            },
        ]
        if secondary != nil {
            tail.append(UIAction(title: "Swap sides", image: UIImage(systemName: "arrow.left.arrow.right")) { [weak self] _ in self?.swapPanes() })
        }
        if pane === secondary {
            tail.append(UIAction(title: "Close pane", image: UIImage(systemName: "xmark"), attributes: .destructive) { [weak self] _ in
                self?.closePane(pane)
            })
        }
        return UIMenu(children: [
            UIMenu(title: "Sources", options: .displayInline, children: sources),
            UIMenu(title: "", options: .displayInline, children: [lists]),
            UIMenu(title: "", options: .displayInline, children: tail),
        ])
    }

    @objc func toggleSplit() {
        if let s = secondary { closePane(s); return }
        openSecondary(defaultSecondaryContent())
    }

    private func defaultSecondaryContent() -> PaneContent {
        if let other = ctx.sources.first(where: { $0.isReady && $0.id != primary.reader?.source.id }) {
            return .reader(source: other.id, page: pageFor(source: other.id))
        }
        return .web(path: "/p/\(ctx.project.id)", title: "Project")
    }

    @discardableResult
    private func openSecondary(_ content: PaneContent) -> PaneController {
        if let s = secondary {
            show(content, in: s)
            return s
        }
        let p = makePane(.secondary, content)
        secondary = p
        updateChrome()
        view.layoutIfNeeded()
        return p
    }

    private func closePane(_ pane: PaneController) {
        guard pane === secondary else { return }
        pane.reader?.saveAll()
        pane.web?.inkLayer = nil
        if activeReader.map({ paneOf($0) === pane }) == true { activeReader = primary.reader }
        pane.willMove(toParent: nil)
        pane.view.removeFromSuperview()
        pane.removeFromParent()
        secondary = nil
        layout.swapped = false
        updateChrome()
        updateBar()
        saveLayout()
    }

    @objc func swapPanes() {
        guard secondary != nil else { return }
        layout.swapped.toggle()
        layout.ratio = 1 - layout.ratio
        UIView.animate(withDuration: 0.2) { self.layoutPanes() }
        saveLayout()
        updateDebug()
    }

    // MARK: chat panel

    private func makeWeb(path: String, role: String) -> WebPanelController {
        // pane panels get native note ink; the chat panel never shows a note
        let w = WebPanelController(api: ctx.api, project: ctx.project.id, path: path, noteInk: role != "chat")
        w.onOpenLink = { [weak self, weak w] url in self?.openLink(url, from: w) }
        registerBridge(w, role: role)
        return w
    }

    private func openChat() {
        if chat == nil {
            let w = makeWeb(path: "/p/\(ctx.project.id)/chat", role: "chat")
            w.view.accessibilityIdentifier = "chatPanel"
            addChild(w)
            w.view.frame = chatContainer.bounds
            w.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            chatContainer.addSubview(w.view)
            w.didMove(toParent: self)
            chat = w
        }
        layout.chatOpen = true
        view.setNeedsLayout()
    }

    private func setChat(open: Bool) {
        if open { openChat() } else {
            layout.chatOpen = false
            if webInputFocused { focusReader() }
        }
        UIView.animate(withDuration: 0.2) { self.layoutPanes() }
        updateBar()
        saveLayout()
    }

    // MARK: bridge (11-mvp-contracts §iPad bridge)

    private func registerBridge(_ w: WebPanelController, role: String) {
        let b = w.bridge
        for t in ["get_view_state", "navigate", "highlight", "annotate", "clear_annotations"] {
            b.on(t) { [weak self, weak w] p in
                guard let self else { throw BridgeFailure(code: "no_reader", message: "no reader") }
                return try await self.handleTool(t, p, from: w === self.chat ? "chat" : role)
            }
        }
        b.on("open") { [weak self, weak w] p in
            guard let self, let s = p["url"] as? String, let url = URL(string: s) else { throw BridgeFailure(code: "bad_request", message: "url") }
            self.openLink(url, from: w)
            return ["ok": true]
        }
        b.on("walkthrough") { [weak self] p in
            self?.setWalkthrough(p)
            return ["ok": true]
        }
        b.on("focus_changed") { [weak self, weak w] p in
            self?.webInputFocused = p["focused"] as? Bool ?? false
            // WebKit adds some recognizers when the editor gains focus: keep the Pencil out of them
            if self?.webInputFocused == true { w?.inkLayer?.webChanged() }
            self?.updateDebug()
            return ["ok": true]
        }
        b.on("note_view") { [weak self, weak w] p in
            guard let self, let w else { throw BridgeFailure(code: "no_panel", message: "panel closed") }
            self.noteView(p["path"] as? String, in: w)
            return ["ok": true]
        }
        b.on("focus_reader") { [weak self] _ in
            self?.focusReader()
            return ["ok": true]
        }
        b.fallback = { [weak self] type, _ in
            self?.lastBridgeEvent = type
            throw BridgeFailure(code: "unknown_type", message: type)
        }
    }

    private var webPanels: [WebPanelController] { [chat, primary?.web, secondary?.web].compactMap { $0 } }

    // MARK: note ink (contract §iPad bridge "Native note ink")

    private var inkLayers: [NoteInkLayer] { [primary?.web, secondary?.web].compactMap { $0?.inkLayer } }

    /// `note_view {path}` from a pane panel: put the ink layer over that note (or take it off for `null`).
    private func noteView(_ path: String?, in w: WebPanelController) {
        guard w.noteInk else { return }
        defer { updateBar(); updateDebug() }
        guard let path else { w.inkLayer = nil; return }
        if let l = w.inkLayer, l.notePath == path { l.webChanged(); return }
        guard let l = NoteInkLayer(ctx: ctx, panel: w, notePath: path) else { w.inkLayer = nil; return }
        w.inkLayer = l
        l.onChange = { [weak self] in self?.updateDebug() }
        l.attach(mode: inputMode)
        if readers.isEmpty { l.takeFocus() }
    }

    private func emitToPanels(_ type: String, _ payload: Any) {
        for w in webPanels where w.isLoaded { w.bridge.emit(type, payload) }
    }

    // MARK: client tools

    /// Runs a client tool (`get_view_state`, `navigate`, `highlight`, `annotate`, `clear_annotations`) on the
    /// reader for its source, opening the source in the active reader pane if no pane shows it.
    func handleTool(_ type: String, _ p: [String: Any], from: String) async throws -> Any {
        var result: [String: Any]
        do {
            switch type {
            case "get_view_state":
                guard let r = activeReader ?? readers.first else { throw BridgeFailure(code: "no_reader", message: "no reader open") }
                result = r.viewState()
            case "navigate", "highlight", "annotate", "clear_annotations":
                let r = try await reader(for: p["source"] as? String)
                switch type {
                case "navigate": result = try await r.toolNavigate(p)
                case "highlight": result = try await r.toolHighlight(p)
                case "annotate": result = try await r.toolAnnotate(p)
                default: result = r.toolClearAnnotations()
                }
            default:
                throw BridgeFailure(code: "unknown_type", message: type)
            }
        } catch let f as BridgeFailure {
            lastToolResult = ["type": type, "from": from, "error": f.code]
            updateDebug()
            throw f
        }
        lastToolResult = result.merging(["type": type, "from": from]) { a, _ in a }
        updateDebug()
        updateBar()
        return result
    }

    private func reader(for source: String?) async throws -> ReaderViewController {
        if let source, let r = readers.first(where: { $0.source.id == source }) {
            activeReader = r
            return r
        }
        guard let source else {
            if let r = activeReader ?? readers.first { return r }
            throw BridgeFailure(code: "no_reader", message: "no reader open")
        }
        if ctx.source(source) == nil { _ = try? await ctx.refreshSources() }
        guard ctx.source(source) != nil else { throw BridgeFailure(code: "no_source", message: "no source \(source)") }
        let pane = activeReader.flatMap { paneOf($0) } ?? (primary.reader != nil || secondary?.reader == nil ? primary! : secondary!)
        show(.reader(source: source, page: pageFor(source: source)), in: pane)
        guard let r = pane.reader else { throw BridgeFailure(code: "no_reader", message: "reader didn't open") }
        try await r.waitReady()
        return r
    }

    // MARK: links

    /// Opens an `lh://` link (or app path) in the pane other than the one it came from (chat: sources in the
    /// reader, notes and maps in the second pane).
    func openLink(_ url: URL, from sender: WebPanelController?) {
        let p = ctx.project.id
        let senderPane: PaneController? = [primary, secondary].compactMap { $0 }.first { $0.web === sender && sender != nil }
        var kind = url.host ?? ""
        var rest = url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path
        if url.scheme != "lh" {
            // an app path: /p/<project>/notes/…, /p/<project>/maps/…
            let parts = url.path.split(separator: "/").map(String.init)
            if parts.count >= 3, parts[0] == "p" {
                kind = parts[2] == "read" ? "source" : String(parts[2].dropLast(parts[2].hasSuffix("s") ? 1 : 0))
                rest = parts.dropFirst(3).joined(separator: "/")
            } else {
                kind = "path"
            }
        }
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func qv(_ n: String) -> String? { q.first { $0.name == n }?.value }
        switch kind {
        case "source":
            let page = Int(qv("page") ?? "") ?? 1
            let quote = qv("q")
            if let r = readers.first(where: { $0.source.id == rest && paneOf($0) !== senderPane }) {
                activeReader = r
                r.go(page: page, quote: quote)
                return
            }
            let target: PaneController
            if let s = senderPane { target = otherPane(s) ?? openSecondary(.reader(source: rest, page: page)) } else {
                target = activeReader.flatMap { paneOf($0) } ?? primary
            }
            if target.reader?.source.id != rest { show(.reader(source: rest, page: page), in: target) }
            if let r = target.reader {
                activeReader = r
                Task { try? await r.waitReady(); r.go(page: page, quote: quote, pushing: false) }
            }
        case "note", "map", "collection":
            let route = kind + "s"
            let path = "/p/\(p)/\(route)/\(rest)"
            let content = PaneContent.web(path: path, title: (rest as NSString).lastPathComponent)
            if let s = senderPane, s === secondary {
                show(content, in: primary)
            } else {
                openSecondary(content)
            }
        case "path":
            openSecondary(.web(path: url.path, title: url.lastPathComponent))
        default:
            showToast("Can't open \(url.absoluteString)")
        }
    }

    // MARK: walkthrough control

    private func setWalkthrough(_ p: [String: Any]) {
        let active = p["active"] as? Bool ?? false
        walkthrough = active ? p : nil
        if active {
            let step = (p["step"] as? NSNumber)?.intValue ?? 1
            let total = (p["total"] as? NSNumber)?.intValue ?? 1
            walkthroughView.set(step: step, total: total, title: p["title"] as? String)
        }
        walkthroughView.isHidden = !active
        view.bringSubviewToFront(walkthroughView)
        view.setNeedsLayout()
        updateDebug()
    }

    private func walkthroughStep(_ action: String) {
        guard let chat else { return }
        Task {
            do {
                _ = try await chat.bridge.request("walkthrough_step", ["action": action])
            } catch {
                showToast("The chat didn't take the step: \(error.localizedDescription)")
            }
            if action == "exit" { setWalkthrough(["active": false]) }
        }
    }

    // MARK: ReaderHost

    var canQuoteToNote: Bool { [primary, secondary].contains { $0?.content.webPath?.contains("/notes/") == true } }

    func readerViewChanged(_ r: ReaderViewController) {
        if r.pdfView.window != nil, readers.contains(where: { $0 === r }), r === activeReader || activeReader == nil {
            activeReader = r
        }
        if let pane = paneOf(r) { pane.updateContent(.reader(source: r.source.id, page: max(1, r.currentPageNumber))) }
        updateBar()
        let vs = r.viewState()
        emitToPanels("view_changed", vs)
        if ctx.live.connected { ctx.live.emit("view_state", vs) }
        saveLayoutSoon()
    }

    func readerTouched(_ r: ReaderViewController) {
        guard activeReader !== r else { return }
        activeReader = r
        updateBar()
        view.setNeedsLayout()
    }

    func readerSelectionChanged(_ r: ReaderViewController, anchor: QuoteAnchor?) {
        activeReader = r
        emitToPanels("selection_changed", anchor?.quoteJSON ?? NSNull())
        updateDebug()
    }

    func reader(_ r: ReaderViewController, perform action: ReaderAction, anchors: [QuoteAnchor]) {
        switch action {
        case .askTutor: askTutor(anchors)
        case .newNote: Task { await newNote(from: anchors, reader: r) }
        case .quoteToNote:
            guard let note = [primary, secondary].compactMap({ $0 }).first(where: { $0.content.webPath?.contains("/notes/") == true })?.web,
                  let a = anchors.first else { return }
            Task {
                do { _ = try await note.bridge.request("insert_quote", a.quoteJSON) } catch { showToast("The note didn't take the quote") }
            }
        }
    }

    func readerOpenNote(_ r: ReaderViewController, path: String) {
        let rel = path.hasPrefix("notes/") ? String(path.dropFirst(6)) : path
        let pane = paneOf(r)
        let content = PaneContent.web(path: "/p/\(ctx.project.id)/notes/\(rel)", title: (rel as NSString).lastPathComponent)
        if let pane, pane === secondary { show(content, in: primary) } else { openSecondary(content) }
    }

    private func askTutor(_ anchors: [QuoteAnchor]) {
        if !layout.chatOpen || chat == nil { setChat(open: true) }
        guard let chat else { return }
        Task {
            await chat.waitLoaded()
            do {
                _ = try await chat.bridge.request("ask_tutor", ["quotes": anchors.map(\.quoteJSON)])
                lastBridgeEvent = "ask_tutor:ok"
            } catch {
                lastBridgeEvent = "ask_tutor:\(error.localizedDescription)"
                showToast("The chat panel isn't ready for quotes yet")
            }
            updateDebug()
        }
    }

    /// Creates a note pinned to the passage (11-mvp-contracts §Notes) and opens it in the other pane.
    func newNote(from anchors: [QuoteAnchor], reader r: ReaderViewController) async {
        guard let a = anchors.first else { return }
        let slug = Self.slug(a.quote) + "-" + String(UUID().uuidString.prefix(4)).lowercased()
        let path = "notes/\(slug).md"
        let now = isoNow()
        let anchor: [String: Any] = ["source": a.source, "page": a.page, "quote": a.quote, "prefix": a.prefix, "suffix": a.suffix]
        let link = "lh://source/\(a.source)?page=\(a.page)&q=" + (a.quote.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&=?#+"))) ?? "")
        let title = "Note on p. \(a.page)"
        let body = """
        ---
        title: \(jsonString(title))
        created: \(now)
        updated: \(now)
        author: you
        anchor: \(jsonString(anchor))
        ---

        > \(a.quote) [p. \(a.page)](\(link))


        """
        let data = Data(body.utf8)
        do {
            if case .conflict = try await ctx.api.putFile(ctx.project.id, path, data: data, ifMatch: nil) {
                showToast("A note with that name exists")
                return
            }
        } catch {
            ctx.outbox.enqueuePut(project: ctx.project.id, path: path, data: data)
        }
        // link the passage to the note: a highlight carrying `note` shows a note marker in the margin
        let existing = r.annotations.items.first { $0.page == a.page && $0.quote == a.quote }
        if let e = existing { r.annotations.update(e.id, ["note": path]) } else { r.annotations.add(anchor: a, note: path) }
        readerOpenNote(r, path: path)
        lastBridgeEvent = "new_note:\(path)"
        updateDebug()
    }

    nonisolated static func slug(_ s: String) -> String {
        let words = s.lowercased().folding(options: .diacriticInsensitive, locale: nil)
            .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.prefix(6)
        let j = words.joined(separator: "-")
        return j.isEmpty ? "note" : String(j.prefix(48))
    }

    // MARK: bar state

    @objc private func outboxChanged() { updateBar() }

    private func updateBar() {
        let r = activeReader
        if let r {
            let n = r.currentPageNumber
            titleLabel.text = "\(r.source.displayTitle) · p. \(n) of \(r.pageCount)"
            if let back = r.backStack.last {
                var cfg = backPill.configuration
                cfg?.title = "p. \(back)"
                backPill.configuration = cfg
                backPill.isHidden = false
                backPill.accessibilityLabel = "Back to page \(back)"
            } else {
                backPill.isHidden = true
            }
            var bc = bookmarkButton.configuration
            bc?.image = UIImage(systemName: r.isBookmarked ? "bookmark.fill" : "bookmark")
            bookmarkButton.configuration = bc
            bookmarkButton.accessibilityValue = r.isBookmarked ? "on" : "off"
        } else {
            titleLabel.text = ctx.project.title
            backPill.isHidden = true
        }
        for b in [highlightButton, listButton, bookmarkButton] { b.isEnabled = r != nil }
        modeButton.isEnabled = r != nil || !inkLayers.isEmpty   // the Pencil mode applies to notes too
        var mc = modeButton.configuration
        mc?.image = UIImage(systemName: inputMode == .draw ? "pencil.tip" : "character.cursor.ibeam")
        modeButton.configuration = mc
        modeButton.accessibilityLabel = inputMode == .draw ? "Pencil draws" : "Pencil selects"
        modeButton.accessibilityValue = inputMode.rawValue
        let pending = ctx.outbox.pendingCount
        var sc = syncButton.configuration
        sc?.image = UIImage(systemName: pending == 0 ? "checkmark.icloud" : (ctx.outbox.blocked ? "exclamationmark.icloud" : "arrow.triangle.2.circlepath.icloud"))
        sc?.title = pending == 0 ? nil : "\(pending)"
        syncButton.configuration = sc
        syncButton.accessibilityValue = "pending:\(pending)"
        var cc = chatButton.configuration
        cc?.baseForegroundColor = layout.chatOpen ? .tintColor : .secondaryLabel
        chatButton.configuration = cc
        updateDebug()
    }

    @objc private func syncTapped() {
        let o = ctx.outbox
        if o.blocked { onLogout?(); return }
        o.kick()
        let msg = o.pendingCount == 0 ? "Everything is saved on the server." :
            "\(o.pendingCount) change(s) waiting to upload." + (o.lastError.map { " Last error: \($0)" } ?? "")
        showToast(msg)
    }

    func showToast(_ s: String) {
        toast.text = s
        view.bringSubviewToFront(toast)
        view.setNeedsLayout()
        view.layoutIfNeeded()
        UIView.animate(withDuration: 0.2) { self.toast.alpha = 1 }
        let text = s
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { [weak self] in
            guard let self, self.toast.text == text else { return }
            UIView.animate(withDuration: 0.3) { self.toast.alpha = 0 }
        }
    }

    // MARK: actions and keyboard (S4: unique lh… selectors)

    func readerKeyCommands() -> [UIKeyCommand] {
        func cmd(_ title: String, _ input: String, _ mods: UIKeyModifierFlags, _ action: Selector) -> UIKeyCommand {
            let c = UIKeyCommand(title: title, action: action, input: input, modifierFlags: mods)
            c.wantsPriorityOverSystemBehavior = true
            return c
        }
        var list = [
            cmd("Back", "[", .command, #selector(lhGoBack)),
            cmd("Highlight selection", "h", [.command, .shift], #selector(lhHighlightSelection)),
            cmd("Ask tutor about selection", "j", .command, #selector(lhAskTutor)),
            cmd(webInputFocused ? "Back to the reader" : "Chat input", "l", .command, #selector(lhFocusChat)),
            cmd("Show or hide the chat", "\\", .command, #selector(lhToggleChat)),
            cmd("Pencil draws / selects", "d", [.command, .shift], #selector(lhToggleMode)),
            cmd("Bookmark page", "b", [.command, .shift], #selector(lhToggleBookmark)),
        ]
        if webInputFocused {
            list.append(cmd("Back to the reader", UIKeyCommand.inputEscape, [], #selector(lhLeaveChat)))
        } else {
            list.insert(cmd("Next page", UIKeyCommand.inputDownArrow, .command, #selector(lhNextPage)), at: 0)
            list.insert(cmd("Previous page", UIKeyCommand.inputUpArrow, .command, #selector(lhPreviousPage)), at: 1)
            list.append(cmd("Next page", UIKeyCommand.inputPageDown, [], #selector(lhNextPage)))
            list.append(cmd("Previous page", UIKeyCommand.inputPageUp, [], #selector(lhPreviousPage)))
        }
        return list
    }

    override var keyCommands: [UIKeyCommand]? { readerKeyCommands() }
    override var canBecomeFirstResponder: Bool { true }

    @objc func lhNextPage() { activeReader?.turnPage(1) }
    @objc func lhPreviousPage() { activeReader?.turnPage(-1) }
    @objc func lhGoBack() { activeReader?.goBack(); updateBar() }
    @objc func lhToggleBookmark() { activeReader?.toggleBookmark(); updateBar() }
    @objc func lhExit() { shutdown(); onExit?() }

    @objc func lhHighlightSelection() {
        guard let r = activeReader else { return }
        if r.highlightSelection().isEmpty { showToast("Select text first: long-press and drag with a finger.") }
    }

    @objc func lhAskTutor() {
        guard let r = activeReader else { return }
        let a = r.selectionAnchors()
        if a.isEmpty { showToast("Select text first."); return }
        askTutor(a)
    }

    @objc func lhToggleChat() { setChat(open: !layout.chatOpen) }

    @objc func lhToggleMode() {
        inputMode = inputMode == .draw ? .select : .draw
        UserDefaults.standard.set(inputMode.rawValue, forKey: "inputMode")
        for r in readers { r.applyInputPolicy() }
        for l in inkLayers { l.applyInputPolicy(inputMode) }
        showToast(inputMode == .draw ? "Pencil draws. Long-press with a finger to select text." : "Pencil selects text. Ink is paused.")
        updateBar()
    }

    @objc func lhFocusChat() {
        if webInputFocused { return lhLeaveChat() }
        if !layout.chatOpen { setChat(open: true) }
        guard let chat else { return }
        Task {
            chat.webView.becomeFirstResponder()
            _ = try? await chat.bridge.request("focus_input", [:])
        }
    }

    @objc func lhLeaveChat() {
        Task {
            _ = try? await chat?.bridge.request("blur_input", [:])
            webInputFocused = false
            focusReader()
        }
    }

    func focusReader() {
        _ = activeReader?.pdfView.becomeFirstResponder()
        updateDebug()
    }

    @objc private func showList() {
        guard let r = activeReader else { return }
        let vc = UIHostingController(rootView: ReaderListView(model: ReaderListModel(reader: r)) { [weak self, weak r] page, quote in
            self?.dismiss(animated: true)
            r?.go(page: page, quote: quote)
            self?.updateBar()
        })
        vc.modalPresentationStyle = .popover
        vc.preferredContentSize = CGSize(width: 420, height: 560)
        vc.popoverPresentationController?.sourceView = listButton
        present(vc, animated: true)
    }

    // MARK: UI-test diagnostics

    private func buildDebug() {
        debugLabel.font = .monospacedSystemFont(ofSize: 9, weight: .regular)
        debugLabel.numberOfLines = 2
        debugLabel.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.85)
        debugLabel.accessibilityIdentifier = "debugStatus"
        debugLabel.isAccessibilityElement = true
        debugField.borderStyle = .roundedRect
        debugField.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        debugField.placeholder = "debug command"
        debugField.accessibilityIdentifier = "dbgCmd"
        debugField.autocorrectionType = .no
        debugField.autocapitalizationType = .none
        debugField.addTarget(self, action: #selector(debugCommand), for: .editingDidEndOnExit)
        inkStatus.font = .monospacedSystemFont(ofSize: 8, weight: .regular)
        inkStatus.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.85)
        inkStatus.accessibilityIdentifier = "inkStatus"
        inkStatus.isAccessibilityElement = true
        inkStatus.text = "-"
        view.addSubview(debugLabel)
        view.addSubview(debugField)
        view.addSubview(inkStatus)
    }

    /// Commands typed by UI tests: `select <page> <quote>`, `goto <page>`, `asktutor`, `newnote`, `highlight`, `menu`,
    /// `opennote <path under notes/> [primary|secondary]`, and `ink <seq> <command…>` (NoteInkDebug, result on
    /// `inkStatus`).
    @objc private func debugCommand() {
        let text = debugField.text ?? ""
        debugField.text = ""
        let parts = text.split(separator: " ", maxSplits: 2).map(String.init)
        if parts.first == "ink" { return inkDebug(text) }
        if parts.first == "opennote", parts.count >= 2 {
            let content = PaneContent.web(path: "/p/\(ctx.project.id)/notes/\(parts[1])", title: parts[1])
            if parts.count > 2 && parts[2] == "primary" { show(content, in: primary) } else { openSecondary(content) }
            updateDebug()
            return
        }
        guard let cmd = parts.first, let r = activeReader else { return }
        switch cmd {
        case "select":
            if parts.count == 3, let n = Int(parts[1]) { lastBridgeEvent = "select:\(r.select(page: n, quote: parts[2]))" }
        case "goto":
            if parts.count >= 2, let n = Int(parts[1]) { r.go(page: n) }
        case "asktutor": lhAskTutor()
        case "newnote": reader(r, perform: .newNote, anchors: r.selectionAnchors())
        case "highlight": lhHighlightSelection()
        default: break
        }
        updateDebug()
    }

    private func inkDebug(_ text: String) {
        var p = Array(text.split(separator: " ").map(String.init).dropFirst())
        let seq = p.first ?? "0"
        p = Array(p.dropFirst())
        guard let l = inkLayers.first else { return publishInk(seq, ["error": "no note ink layer"]) }
        l.debug(p) { [weak self] res in self?.publishInk(seq, res) }
    }

    private func publishInk(_ seq: String, _ obj: [String: Any]) {
        let s = "\(seq)|" + jsonString(jsonSafe(obj))
        inkStatus.accessibilityValue = s
        inkStatus.text = s
    }

    private func updateDebug() {
        guard AppConfig.isUITest else { return }
        let r = activeReader
        var s: [String: Any] = [
            "device": ctx.device, "connected": ctx.live.connected, "mode": inputMode.rawValue,
            "pending": ctx.outbox.pendingCount, "sent": ctx.outbox.sentCount, "dropped": ctx.outbox.dropped.count,
            "split": secondary != nil, "swapped": layout.swapped, "chatOpen": layout.chatOpen, "chatLoaded": chat?.isLoaded ?? false,
            "walkthrough": walkthrough.map { "\($0["step"] ?? 0)/\($0["total"] ?? 0)" } ?? "",
            "webFocus": webInputFocused, "lastTool": lastToolResult, "lastBridge": lastBridgeEvent,
            "panes": [primary?.content, secondary?.content].map { c -> String in
                switch c {
                case .reader(let s, _)?: return "reader:\(s)"
                case .web(let p, _)?: return "web:\(p)"
                case nil: return "-"
                }
            },
            "bridgeIn": webPanels.flatMap { $0.bridge.received }.suffix(8).map { $0 },
        ]
        if let l = inkLayers.first { s["noteInk"] = l.status }
        if let r {
            s["source"] = r.source.id
            s["page"] = r.currentPageNumber
            s["backDepth"] = r.backStack.count
            s["annotations"] = r.annotations.items.count
            s["aiMarks"] = r.aiMarkCount
            s["bookmarks"] = r.bookmarks
            s["selection"] = r.lastSelectionAnchors.first?.quote ?? ""
            s["ready"] = r.isReady
        }
        let json = jsonString(s)
        debugLabel.accessibilityValue = json
        debugLabel.text = json
    }
}

/// "Step 2 of 6  ‹ ›  ×" over the reader while a walkthrough runs (driven by the chat panel).
final class WalkthroughControl: UIView {
    private let label = UILabel()
    var onAction: ((String) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor.systemBackground.withAlphaComponent(0.96)
        layer.cornerRadius = 18
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.15
        layer.shadowRadius = 8
        layer.shadowOffset = CGSize(width: 0, height: 2)
        layer.borderColor = AIMarkAnnotation.ink.withAlphaComponent(0.4).cgColor
        layer.borderWidth = 1
        accessibilityIdentifier = "walkthroughControl"
        label.font = .systemFont(ofSize: 14, weight: .semibold)
        label.textColor = AIMarkAnnotation.ink
        label.accessibilityIdentifier = "walkthroughLabel"
        func button(_ symbol: String, _ id: String, _ action: String, _ name: String) -> UIButton {
            let b = UIButton(type: .system)
            b.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold)), for: .normal)
            b.tintColor = AIMarkAnnotation.ink
            b.accessibilityIdentifier = id
            b.accessibilityLabel = name
            b.addAction(UIAction { [weak self] _ in self?.onAction?(action) }, for: .touchUpInside)
            b.widthAnchor.constraint(equalToConstant: 32).isActive = true
            return b
        }
        let stack = UIStackView(arrangedSubviews: [label, button("chevron.left", "walkthroughPrev", "prev", "Previous step"),
                                                   button("chevron.right", "walkthroughNext", "next", "Next step"),
                                                   button("xmark", "walkthroughExit", "exit", "End walkthrough")])
        stack.spacing = 4
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 4),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -4),
            heightAnchor.constraint(equalToConstant: 36),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func set(step: Int, total: Int, title: String?) {
        label.text = "Step \(step) of \(total)" + (title.map { " · \($0)" } ?? "")
    }
}
