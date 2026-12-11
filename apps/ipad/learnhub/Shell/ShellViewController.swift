import UIKit
import WebKit

/// The web view of the app: its hit test tells the ink controller where a touch is about to land, before UIKit hands
/// the touch to gesture recognizers, so the Pencil can be routed to the right pane (InkController.prepare).
final class ShellWebView: WKWebView {
    weak var router: InkController?

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let v = super.hitTest(point, with: event)
        if v != nil { router?.prepare(at: point, event: event) }
        return v
    }
}

/// The iPad app (decision 0023): the server's web app, full screen, exactly as on the PC (home, workspace, panes,
/// the pdf.js reader, chat and voice, notes, maps). The shell adds only what the web can't do:
/// - the login (native, the device token in the Keychain, set as the `lh_session` cookie);
/// - Pencil ink: PencilKit over the pages and notes (InkController);
/// - the voice call's audio session (VoiceAudio).
/// `window.lhHost = {host: "ipad", device, ink: true, version: 2}` is injected before any page script.
@MainActor
final class ShellViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    let api: API
    let outbox: Outbox
    let bridge = Bridge()
    let layers: InkLayers
    private(set) var ink: InkController!
    private(set) var webView: ShellWebView!
    var onAuthLost: (() -> Void)?
    /// The web app's full screen (spec 12): the status bar hides while on.
    var onFullscreen: ((Bool) -> Void)?
    private(set) var isLoaded = false
    private let errorView = UIStackView()
    private let errorLabel = UILabel()
    private var kvo: [NSKeyValueObservation] = []
    private var keyboardObservers: [NSObjectProtocol] = []
    /// The web view's bottom strip the keyboard covers (pt): the full keyboard or iPadOS's compact shortcut bar.
    private(set) var keyboardBottom: CGFloat = 0
    private static var resetDone = false
    // UI tests (-uiTest): status, a command field and the result of the last `ink` command
    let debugLabel = UILabel()
    let inkStatus = UILabel()
    let dbgField = UITextField()
    var tracker: FrameTracker?
    var pixelWatch: PixelWatch?
    var kbStatus: [String: Any] = [:]

    init(api: API, outbox: Outbox, transport: APIOutboxTransport) {
        self.api = api
        self.outbox = outbox
        layers = InkLayers(api: api, outbox: outbox, transport: transport)
        super.init(nibName: nil, bundle: nil)
        ink = InkController(bridge: bridge, layers: layers)
        bridge.on("voice_audio_session") { [weak bridge = self.bridge] p in
            guard let bridge else { throw BridgeFailure(code: "no_web", message: "gone") }
            return try await VoiceAudio.shared.handle(p, from: bridge)
        }
        bridge.on("ink_layout") { [weak self] p in self?.ink.applyLayout(p); return ["ok": true] }
        bridge.on("ink_tool") { [weak self] p in self?.ink.setTool(p); return ["ok": true] }
        bridge.on("ink_undo") { [weak self] p in self?.ink.undo(p["action"] as? String ?? "undo"); return ["ok": true] }
        bridge.on("fullscreen") { [weak self] p in
            self?.onFullscreen?((p["active"] as? Bool) ?? false)
            return ["ok": true]
        }
        bridge.on("auth_required") { [weak self] _ in
            DispatchQueue.main.async { self?.onAuthLost?() }
            return ["ok": true]
        }
        // back from the background (spec 11 §Reconnecting): WebKit may not fire visibilitychange after a long
        // suspension, so the web app is told to reconnect its live channel and resync the chat
        NotificationCenter.default.addObserver(self, selector: #selector(lhAppBecameActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.98, green: 0.98, blue: 0.976, alpha: 1)   // stone-50, the app's background
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let ucc = config.userContentController
        ucc.addScriptMessageHandler(bridge, contentWorld: .page, name: Bridge.name)
        let host = jsonString(["host": "ipad", "device": api.device, "ink": true, "version": 2] as [String: Any])
        ucc.addUserScript(WKUserScript(source: "window.lhHost = \(host);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // the app's own pinch zooms the reader; WebKit's page zoom stays at 1 (ink geometry is in CSS px = pt)
        ucc.addUserScript(WKUserScript(source: Self.viewportScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []   // the agent's voice plays without a tap
        let wv = ShellWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.isInspectable = true
        wv.allowsBackForwardNavigationGestures = false
        wv.allowsLinkPreview = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.bounces = false
        // the page never scrolls as a whole (the web app scrolls its own panes): no drag, no scroll bar, and WebKit's
        // reveal-the-field shift is undone at once (pinMainScroll); the web makes room for a full keyboard itself
        wv.scrollView.isScrollEnabled = false
        wv.scrollView.showsVerticalScrollIndicator = false
        wv.scrollView.showsHorizontalScrollIndicator = false
        wv.scrollView.keyboardDismissMode = .interactive
        wv.accessibilityIdentifier = "webApp"
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.isOpaque = false
        wv.backgroundColor = view.backgroundColor
        webView = wv
        bridge.webView = wv
        view.addSubview(wv)

        errorLabel.numberOfLines = 0
        errorLabel.textAlignment = .center
        errorLabel.textColor = .secondaryLabel
        var cfg = UIButton.Configuration.bordered()
        cfg.title = "Retry"
        let retry = UIButton(configuration: cfg, primaryAction: UIAction { [weak self] _ in self?.reload() })
        errorView.axis = .vertical
        errorView.spacing = 12
        errorView.alignment = .center
        errorView.addArrangedSubview(errorLabel)
        errorView.addArrangedSubview(retry)
        errorView.isHidden = true
        errorView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(errorView)
        NSLayoutConstraint.activate([
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            errorView.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            errorView.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            errorView.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32),
        ])
        ink.attach(host: view, webView: wv)
        // the keyboard's footprint, for the web's bottom-anchored overlays (contract 11 `keyboard`): WebKit doesn't
        // resize the page for the compact shortcut bar (hardware keyboard, Pencil), so the pills ended up under it
        let nc = NotificationCenter.default
        for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
            keyboardObservers.append(nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] n in
                let end = n.name == UIResponder.keyboardWillHideNotification ? nil : (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
                MainActor.assumeIsolated { self?.keyboardChanged(end) }
            })
        }
        kvo = [
            wv.scrollView.observe(\.contentOffset, options: []) { [weak self] sv, _ in
                MainActor.assumeIsolated {
                    // WebKit's own pinch is off; keep the page at zoom 1 whatever it tries
                    if abs(sv.zoomScale - 1) > 0.001 { sv.setZoomScale(1, animated: false) }
                    self?.pinMainScroll()
                    if AppConfig.isUITest, sv.contentOffset != .zero { self?.keyboardMoved() }
                    self?.ink.mainScrolled()
                }
            },
        ]
        if AppConfig.isUITest { setUpDebug() }
        if AppConfig.resetState && !Self.resetDone {
            Self.resetDone = true
            Self.clearWebData { [weak self] in self?.reload() }
        } else {
            reload()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        ink?.mainScrolled()
    }

    func shutdown() {
        ink?.detach()
        VoiceAudio.shared.release(ownedBy: bridge)
    }

    // MARK: tab shortcuts (spec 12): WKWebView never gets ⌘-digits, Ctrl+Tab or ⌘W, so the shell forwards them

    override var keyCommands: [UIKeyCommand]? {
        var cmds: [UIKeyCommand] = (1...9).map { i in
            let c = UIKeyCommand(title: i == 9 ? "Last tab" : "Tab \(i)", action: #selector(lhTabSelect(_:)), input: "\(i)", modifierFlags: .command)
            return c
        }
        cmds.append(UIKeyCommand(title: "Next tab", action: #selector(lhTabNext), input: "\t", modifierFlags: .control))
        cmds.append(UIKeyCommand(title: "Previous tab", action: #selector(lhTabPrev), input: "\t", modifierFlags: [.control, .shift]))
        cmds.append(UIKeyCommand(title: "Next tab", action: #selector(lhTabNext), input: "]", modifierFlags: [.command, .shift]))
        cmds.append(UIKeyCommand(title: "Previous tab", action: #selector(lhTabPrev), input: "[", modifierFlags: [.command, .shift]))
        cmds.append(UIKeyCommand(title: "Close tab", action: #selector(lhTabClose), input: "w", modifierFlags: .command))
        for c in cmds { c.wantsPriorityOverSystemBehavior = true }
        return cmds
    }

    @objc func lhTabSelect(_ c: UIKeyCommand) { bridge.emit("tab_select", ["index": Int(c.input ?? "1") ?? 1]) }
    @objc func lhTabNext() { bridge.emit("tab_step", ["dir": 1]) }
    @objc func lhTabPrev() { bridge.emit("tab_step", ["dir": -1]) }
    @objc func lhTabClose() { bridge.emit("tab_close", [String: Any]()) }
    @objc func lhAppBecameActive() { bridge.emit("app_active", [String: Any]()) }

    static let viewportScript = """
    (function () {
      var m = document.querySelector('meta[name="viewport"]');
      if (!m) { m = document.createElement('meta'); m.name = 'viewport'; document.head.appendChild(m); }
      m.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
    })();
    """

    /// The app URL for a path.
    func url(for path: String) -> URL {
        var c = URLComponents(url: api.base, resolvingAgainstBaseURL: false)!
        let parts = path.split(separator: "?", maxSplits: 1).map(String.init)
        let basePath = c.path.hasSuffix("/") ? String(c.path.dropLast()) : c.path
        c.percentEncodedPath = basePath + (parts[0].hasPrefix("/") ? parts[0] : "/" + parts[0])
        if parts.count > 1 { c.percentEncodedQuery = parts[1] }
        return c.url!
    }

    func reload(path: String? = nil) {
        errorView.isHidden = true
        isLoaded = false
        let target = path.map { url(for: $0) } ?? webView.url ?? url(for: "/")
        Self.setSessionCookie(api: api) { [weak self] in
            self?.webView.load(URLRequest(url: target))
        }
    }

    /// Sets the device token as the `lh_session` cookie for the server's host in the shared web data store.
    static func setSessionCookie(api: API, done: @escaping () -> Void) {
        guard let token = api.token, let host = api.base.host else { done(); return }
        var props: [HTTPCookiePropertyKey: Any] = [
            .name: "lh_session", .value: token, .domain: host, .path: "/",
            .expires: Date().addingTimeInterval(180 * 86400),
        ]
        if api.base.scheme == "https" { props[.secure] = "TRUE" }
        guard let cookie = HTTPCookie(properties: props) else { done(); return }
        WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie) { done() }
    }

    static func clearWebData(done: @escaping () -> Void) {
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) { done() }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "lh" { decisionHandler(.cancel); return }   // the web app opens its own links
        if url.host == api.base.host || ["about", "blob", "data"].contains(url.scheme ?? "") {
            decisionHandler(.allow)
            return
        }
        if ["http", "https", "mailto"].contains(url.scheme ?? ""), navigationAction.targetFrame?.isMainFrame ?? true {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoaded = true
        errorView.isHidden = true
        ink.keepPencilOutOfWebKit()
        if keyboardBottom > 0 { bridge.emit("keyboard", ["bottom": Double(keyboardBottom)]) }
        ink.resendPencilState()
    }

    /// A keyboard frame (screen coordinates; nil = hidden) → the strip of the web view's bottom it covers, sent to the
    /// web when it changes. A floating keyboard, away from the bottom edge, covers no strip.
    func keyboardChanged(_ end: CGRect?) {
        guard let wv = webView else { return }
        var bottom: CGFloat = 0
        if let end, end.width > 0, end.height > 0, let screen = view.window?.screen {
            let f = screen.coordinateSpace.convert(end, to: wv)
            let b = wv.bounds
            if f.intersects(b), f.maxY >= b.maxY - 80 { bottom = max(0, b.maxY - f.minY).rounded() }
        }
        if AppConfig.isUITest { keyboardMoved() }
        guard bottom != keyboardBottom else { return }
        keyboardBottom = bottom
        pinMainScroll()
        bridge.emit("keyboard", ["bottom": Double(bottom)])
    }

    /// The whole page always sits at the top. WebKit's reveal-the-field scroll would push the app up (the tab row off
    /// the top, empty space at the bottom): while a field in the page has the keyboard, the web app ends above its
    /// strip by itself, the full keyboard or the compact shortcut bar (`keyboard` → --kb-full), so the caret is never
    /// under it and WebKit has nothing to reveal; otherwise it only lifts its bottom overlays above the bar.
    func pinMainScroll() {
        guard let sv = webView?.scrollView else { return }
        if sv.contentOffset != .zero { sv.contentOffset = .zero }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        errorLabel.text = "learnhub couldn't load.\n\(error.localizedDescription)"
        errorView.isHidden = false
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reload() }

    // MARK: WKUIDelegate

    /// window.open: other sites go to Safari; our own pages load here.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if url.host == api.base.host { webView.load(URLRequest(url: url)) } else if url.scheme != "lh" { UIApplication.shared.open(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        present(a, animated: true)
    }

    /// Microphone capture for pages of our server is granted (iOS still shows its own one-time prompt); everything
    /// else, and the camera, is denied. The handler must always be called, or getUserMedia hangs.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let allowed = type == .microphone && Self.isServerOrigin(scheme: origin.protocol, host: origin.host, port: origin.port, base: api.base)
        decisionHandler(allowed ? .grant : .deny)
    }

    /// Whether a security origin (`port` 0 = the scheme's default) is the server the app loads from.
    nonisolated static func isServerOrigin(scheme: String, host: String, port: Int, base: URL) -> Bool {
        guard let baseHost = base.host, let baseScheme = base.scheme else { return false }
        func normalized(_ scheme: String, _ port: Int?) -> Int {
            if let port, port != 0 { return port }
            return scheme.lowercased() == "https" ? 443 : 80
        }
        return scheme.lowercased() == baseScheme.lowercased()
            && host.lowercased() == baseHost.lowercased()
            && normalized(scheme, port) == normalized(baseScheme, base.port)
    }
}
