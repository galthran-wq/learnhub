import UIKit

/// What a pane shows: the native reader on a source, or a web panel route.
enum PaneContent: Codable, Equatable {
    case reader(source: String, page: Int)
    case web(path: String, title: String)

    var isReader: Bool { if case .reader = self { return true } else { return false } }
    var sourceID: String? { if case .reader(let s, _) = self { return s } else { return nil } }
    var webPath: String? { if case .web(let p, _) = self { return p } else { return nil } }
}

/// The split layout of one project, remembered per project.
struct WorkspaceLayout: Codable, Equatable {
    var primary: PaneContent?
    var secondary: PaneContent?
    var ratio: Double = 0.55        // share of the pane area taken by the left pane
    var swapped = false             // secondary on the left
    var chatOpen = true
    var chatWidth: Double = 380

    static func load(project: String) -> WorkspaceLayout? {
        guard let all = UserDefaults.standard.dictionary(forKey: "layouts"), let d = all[project] as? Data else { return nil }
        return try? JSONDecoder().decode(WorkspaceLayout.self, from: d)
    }

    func save(project: String) {
        var all = UserDefaults.standard.dictionary(forKey: "layouts") ?? [:]
        all[project] = try? JSONEncoder().encode(self)
        UserDefaults.standard.set(all, forKey: "layouts")
    }
}

/// One pane: a small header with a picker (what to show, swap, close) above a reader or a web panel.
@MainActor
final class PaneController: UIViewController {
    enum Slot: String { case primary, secondary }
    let slot: Slot
    private(set) var content: PaneContent
    private(set) var child: UIViewController?
    let header = UIView()
    let titleButton = UIButton(type: .system)
    let closeButton = UIButton(type: .system)
    let swapButton = UIButton(type: .system)
    var menuProvider: ((PaneController) -> UIMenu)?
    var onClose: ((PaneController) -> Void)?
    var onSwap: (() -> Void)?
    static let headerHeight: CGFloat = 34

    var reader: ReaderViewController? { child as? ReaderViewController }
    var web: WebPanelController? { child as? WebPanelController }

    init(slot: Slot, content: PaneContent) {
        self.slot = slot
        self.content = content
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.clipsToBounds = true
        header.backgroundColor = .secondarySystemBackground
        header.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(header)

        var cfg = UIButton.Configuration.plain()
        cfg.image = UIImage(systemName: "chevron.down", withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .semibold))
        cfg.imagePlacement = .trailing
        cfg.imagePadding = 4
        cfg.contentInsets = .init(top: 2, leading: 8, bottom: 2, trailing: 8)
        cfg.titleLineBreakMode = .byTruncatingTail
        titleButton.configuration = cfg
        titleButton.showsMenuAsPrimaryAction = true
        titleButton.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
            guard let self, let m = self.menuProvider?(self) else { done([]); return }
            done(m.children)
        }])
        titleButton.accessibilityIdentifier = "panePicker-\(slot.rawValue)"
        titleButton.contentHorizontalAlignment = .leading

        closeButton.setImage(UIImage(systemName: "xmark"), for: .normal)
        closeButton.accessibilityIdentifier = "paneClose-\(slot.rawValue)"
        closeButton.accessibilityLabel = "Close pane"
        closeButton.addAction(UIAction { [weak self] _ in guard let self else { return }; self.onClose?(self) }, for: .touchUpInside)
        swapButton.setImage(UIImage(systemName: "arrow.left.arrow.right"), for: .normal)
        swapButton.accessibilityIdentifier = "paneSwap-\(slot.rawValue)"
        swapButton.accessibilityLabel = "Swap panes"
        swapButton.addAction(UIAction { [weak self] _ in self?.onSwap?() }, for: .touchUpInside)

        let stack = UIStackView(arrangedSubviews: [titleButton, UIView(), swapButton, closeButton])
        stack.axis = .horizontal
        stack.spacing = 10
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        header.addSubview(stack)
        let line = UIView()
        line.backgroundColor = .separator
        line.translatesAutoresizingMaskIntoConstraints = false
        header.addSubview(line)
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.topAnchor),
            header.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            header.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            header.heightAnchor.constraint(equalToConstant: Self.headerHeight),
            stack.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 4),
            stack.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -10),
            stack.topAnchor.constraint(equalTo: header.topAnchor),
            stack.bottomAnchor.constraint(equalTo: header.bottomAnchor),
            titleButton.widthAnchor.constraint(lessThanOrEqualTo: header.widthAnchor, multiplier: 0.75),
            line.leadingAnchor.constraint(equalTo: header.leadingAnchor),
            line.trailingAnchor.constraint(equalTo: header.trailingAnchor),
            line.bottomAnchor.constraint(equalTo: header.bottomAnchor),
            line.heightAnchor.constraint(equalToConstant: 0.5),
        ])
        setTitle(title ?? "")
    }

    func setTitle(_ t: String) {
        title = t
        guard isViewLoaded else { return }
        var cfg = titleButton.configuration
        var attr = AttributedString(t.isEmpty ? "Choose…" : t)
        attr.font = .systemFont(ofSize: 13, weight: .semibold)
        cfg?.attributedTitle = attr
        titleButton.configuration = cfg
    }

    func setChrome(closable: Bool, swappable: Bool) {
        loadViewIfNeeded()
        closeButton.isHidden = !closable
        swapButton.isHidden = !swappable
    }

    /// Replaces the pane's content view controller.
    func show(_ content: PaneContent, controller: UIViewController) {
        loadViewIfNeeded()
        self.content = content
        if let old = child {
            if let r = old as? ReaderViewController { r.saveAll() }
            if let w = old as? WebPanelController { w.inkLayer = nil }   // flushes the note's ink
            old.willMove(toParent: nil)
            old.view.removeFromSuperview()
            old.removeFromParent()
        }
        addChild(controller)
        controller.view.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(controller.view, belowSubview: header)
        NSLayoutConstraint.activate([
            controller.view.topAnchor.constraint(equalTo: header.bottomAnchor),
            controller.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            controller.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            controller.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        controller.didMove(toParent: self)
        child = controller
    }

    /// Keeps the stored page of a reader pane current (for the saved layout).
    func updateContent(_ c: PaneContent) { content = c }
}
