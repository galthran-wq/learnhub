import Foundation
import WebKit

/// Typed message bridge between the native shell and a web panel (decision 0003, 11-mvp-contracts §iPad bridge).
///
/// Envelope (both directions): `{id, type, payload}`; replies `{id, ok: true, result}` or
/// `{id, ok: false, error: {code, message}}`.
/// - web → native: `await window.webkit.messageHandlers.lh.postMessage(env)` resolves to the reply envelope
///   (WKScriptMessageHandlerWithReply).
/// - native → web: `callAsyncJavaScript("return await window.lhBridge.receive(env)")`; the value is the result.
///   Events have an empty id; the caller times out.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    typealias Handler = @MainActor (_ payload: [String: Any]) async throws -> Any

    static let name = "lh"
    weak var webView: WKWebView?
    private var handlers: [String: Handler] = [:]
    /// Fallback for types without their own handler (type, payload).
    var fallback: (@MainActor (String, [String: Any]) async throws -> Any)?
    private var seq = 0
    private(set) var received: [String] = []   // types of web → native requests, newest last (diagnostics)

    func on(_ type: String, _ handler: @escaping Handler) { handlers[type] = handler }

    // MARK: web → native
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let env = message.body as? [String: Any], let type = env["type"] as? String else {
            replyHandler(["id": "", "ok": false, "error": ["code": "bad_envelope", "message": "expected {id, type, payload}"]], nil)
            return
        }
        let id = env["id"] as? String ?? ""
        let payload = env["payload"] as? [String: Any] ?? [:]
        Task { @MainActor in
            self.received.append(type)
            if self.received.count > 50 { self.received.removeFirst() }
            var reply: [String: Any] = ["id": id]
            do {
                let result: Any
                if let h = self.handlers[type] {
                    result = try await h(payload)
                } else if let f = self.fallback {
                    result = try await f(type, payload)
                } else {
                    throw BridgeFailure(code: "unknown_type", message: type)
                }
                reply["ok"] = true
                reply["result"] = Self.sanitize(result)
            } catch let f as BridgeFailure {
                reply["ok"] = false
                reply["error"] = ["code": f.code, "message": f.message]
            } catch {
                reply["ok"] = false
                reply["error"] = ["code": "native_error", "message": error.localizedDescription]
            }
            replyHandler(reply, nil)
        }
    }

    /// WebKit can only pass plist-like values back.
    static func sanitize(_ v: Any) -> Any {
        if JSONSerialization.isValidJSONObject(["v": v]) { return v }
        return "\(v)"
    }

    // MARK: native → web
    @MainActor
    func request(_ type: String, _ payload: [String: Any], timeout: TimeInterval = 5) async throws -> Any? {
        guard let webView else { throw BridgeFailure(code: "no_web", message: "panel not loaded") }
        seq += 1
        let env: [String: Any] = ["id": "n\(seq)", "type": type, "payload": payload]
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Any?, Error>) in
            let once = Once()
            let timer = DispatchWorkItem {
                if !once.done { once.done = true; cont.resume(throwing: BridgeFailure(code: "timeout", message: type)) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: timer)
            webView.callAsyncJavaScript(
                "if (!window.lhBridge || !window.lhBridge.receive) { throw new Error('no lhBridge'); } return await window.lhBridge.receive(env);",
                arguments: ["env": env], in: nil, in: .page) { result in
                guard !once.done else { return }
                once.done = true
                timer.cancel()
                switch result {
                case .success(let v): cont.resume(returning: v)
                case .failure(let e): cont.resume(throwing: BridgeFailure(code: "web_error", message: e.localizedDescription))
                }
            }
        }
    }

    /// Fire-and-forget event (`id: ""`).
    @MainActor
    func emit(_ type: String, _ payload: [String: Any]) { emit(type, payload as Any) }

    @MainActor
    func emit(_ type: String, _ payload: Any) {
        let env: [String: Any] = ["id": "", "type": type, "payload": payload]
        webView?.callAsyncJavaScript("if (window.lhBridge && window.lhBridge.receive) { window.lhBridge.receive(env); } return true;",
                                     arguments: ["env": env], in: nil, in: .page, completionHandler: nil)
    }
}

final class Once: @unchecked Sendable { var done = false }

/// An error with a code, used for bridge replies.
struct BridgeFailure: Error, LocalizedError {
    let code: String
    let message: String
    var errorDescription: String? { "\(code): \(message)" }
}
