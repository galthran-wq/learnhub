import UIKit
import WebKit

/// A web panel: one route of the server's web app in a WKWebView with `?host=ipad` (11-mvp-contracts). The
/// device token is set as the `lh_session` cookie (0019), `window.lhHost` is injected before page scripts, and
/// `lh://` links are handed to the shell instead of navigating. Pane panels say `noteInk: true`: a note opened
/// in them is laid out for the native ink layer (NoteInkLayer, contract §iPad bridge "Native note ink").
@MainActor
final class WebPanelController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    let api: API
    let project: String
    private(set) var path: String
    /// The shell draws note ink over this panel (`lhHost.noteInk`).
    let noteInk: Bool
    /// The ink layer over the note on screen, if any (set on `note_view`). Replacing or clearing it flushes and
    /// detaches the old one.
    var inkLayer: NoteInkLayer? {
        didSet { if oldValue !== inkLayer { oldValue?.detach() } }
    }
    let bridge = Bridge()
    private(set) var webView: WKWebView!
    var onOpenLink: ((URL) -> Void)?
    var onTitle: ((String) -> Void)?
    var onLoaded: (() -> Void)?
    private(set) var isLoaded = false
    private var loadWaiters: [CheckedContinuation<Void, Never>] = []
    private let errorView = UIStackView()
    private let errorLabel = UILabel()
    private var observation: NSKeyValueObservation?

    init(api: API, project: String, path: String, noteInk: Bool = false) {
        self.api = api
        self.project = project
        self.path = path
        self.noteInk = noteInk
        super.init(nibName: nil, bundle: nil)
        // S9 voice: the panel asks for the call audio session before getUserMedia and releases it after hang-up
        bridge.on("voice_audio_session") { [weak bridge = self.bridge] p in
            guard let bridge else { throw BridgeFailure(code: "no_web", message: "panel gone") }
            return try await VoiceAudio.shared.handle(p, from: bridge)
        }
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let ucc = config.userContentController
        ucc.addScriptMessageHandler(bridge, contentWorld: .page, name: Bridge.name)
        var hostInfo: [String: Any] = ["host": "ipad", "device": api.device, "project": project]
        if noteInk {
            hostInfo["noteInk"] = true
            // iPad defaults to desktop-class browsing, which ignores a note's fixed-width (720 px) viewport (S8)
            config.defaultWebpagePreferences.preferredContentMode = .mobile
        }
        let host = jsonString(hostInfo)
        ucc.addUserScript(WKUserScript(source: "window.lhHost = \(host);", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // lh:// links the page doesn't handle itself go to the shell (`open`), which picks the pane
        ucc.addUserScript(WKUserScript(source: Self.linkScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []   // the agent's remote audio track plays without a tap
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isInspectable = true
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.keyboardDismissMode = .interactive
        webView.accessibilityIdentifier = "webPanel"
        webView.translatesAutoresizingMaskIntoConstraints = false
        bridge.webView = webView
        view.addSubview(webView)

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
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            errorView.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            errorView.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            errorView.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32),
        ])
        observation = webView.observe(\.title, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in if let t = wv.title, !t.isEmpty { self?.onTitle?(t) } }
        }
        reload()
    }

    static let linkScript = """
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href^="lh:"]') : null;
      if (!a) return;
      e.preventDefault();
      window.webkit.messageHandlers.lh.postMessage({ id: 'link' + Date.now(), type: 'open', payload: { url: a.href } });
    }, false);
    """

    /// The app URL for a route, with `host=ipad` added.
    func url(for path: String) -> URL {
        var c = URLComponents(url: api.base, resolvingAgainstBaseURL: false)!
        let parts = path.split(separator: "?", maxSplits: 1).map(String.init)
        let basePath = c.path.hasSuffix("/") ? String(c.path.dropLast()) : c.path
        c.percentEncodedPath = basePath + (parts[0].hasPrefix("/") ? parts[0] : "/" + parts[0])
        var items = (parts.count > 1 ? URLComponents(string: "?" + parts[1])?.queryItems : nil) ?? []
        items.removeAll { $0.name == "host" }
        items.append(URLQueryItem(name: "host", value: "ipad"))
        c.queryItems = items
        return c.url!
    }

    func navigate(to path: String) {
        self.path = path
        if isViewLoaded { reload() }
    }

    func reload() {
        inkLayer = nil   // a new page reports its note again (`note_view`)
        VoiceAudio.shared.release(ownedBy: bridge)
        errorView.isHidden = true
        isLoaded = false
        let target = url(for: path)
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

    static func clearCookies(done: @escaping () -> Void) {
        let store = WKWebsiteDataStore.default()
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) { done() }
    }

    func waitLoaded(timeout: TimeInterval = 15) async {
        if isLoaded { return }
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            loadWaiters.append(c)
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.releaseWaiters() }
        }
    }

    private func releaseWaiters() {
        let w = loadWaiters
        loadWaiters = []
        for c in w { c.resume() }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "lh" {
            decisionHandler(.cancel)
            onOpenLink?(url)
            return
        }
        if url.host == api.base.host || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated, ["http", "https", "mailto"].contains(url.scheme ?? "") {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isLoaded = true
        errorView.isHidden = true
        releaseWaiters()
        inkLayer?.webChanged()   // `note_view` can come before didFinish: send the ink extent now
        onLoaded?()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        errorLabel.text = "The panel couldn't load.\n\(error.localizedDescription)"
        errorView.isHidden = false
        releaseWaiters()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reload() }

    // MARK: WKUIDelegate: window.open → link handling
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            if url.scheme == "lh" || url.host == api.base.host { onOpenLink?(url) } else { UIApplication.shared.open(url) }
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

    // MARK: WKUIDelegate: getUserMedia (S9 voice)

    /// Microphone capture for pages of our server is granted (iOS still shows its own one-time permission
    /// prompt); everything else, and the camera, is denied. The handler must always be called, or getUserMedia
    /// hangs.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let allowed = type == .microphone && Self.isServerOrigin(scheme: origin.protocol, host: origin.host, port: origin.port, base: api.base)
        decisionHandler(allowed ? .grant : .deny)
    }

    /// Whether a security origin (`port` 0 = the scheme's default) is the server the panels load from.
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
