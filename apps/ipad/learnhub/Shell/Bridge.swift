import Foundation
import QuartzCore
import WebKit

/// Typed message bridge between the native shell and the web panel.
///
/// Envelope (both directions): `{id: String, type: String, payload: Object}`.
/// - JS -> native requests: `window.webkit.messageHandlers.bridge.postMessage(env)` returns a
///   Promise (WKScriptMessageHandlerWithReply). The reply is always an envelope
///   `{id, ok: true, result, nativeMs}` or `{id, ok: false, error: {code, message}, nativeMs}`;
///   the JS side adds its own timeout.
/// - native -> JS requests: `callAsyncJavaScript("return await window.lhBridge.receive(env)")`;
///   the returned value is the result. Timeout on the native side.
/// - native -> JS events: same call, `id` is empty and the result is ignored.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    struct Failure: Error { let code: String; let message: String }
    typealias Handler = @MainActor (_ payload: [String: Any]) async throws -> Any

    static let name = "bridge"
    weak var webView: WKWebView?
    private var handlers: [String: Handler] = [:]
    private var seq = 0
    /// Called on the main thread after each JS -> native request (type, native handling ms).
    var onRequest: (@MainActor (String, Double) -> Void)?

    func on(_ type: String, _ handler: @escaping Handler) { handlers[type] = handler }

    // MARK: JS -> native
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let t0 = CACurrentMediaTime()
        let receivedAt = Date().timeIntervalSince1970 * 1000
        guard let env = message.body as? [String: Any], let type = env["type"] as? String else {
            replyHandler(nil, "bad envelope"); return
        }
        let id = env["id"] as? String ?? ""
        let payload = env["payload"] as? [String: Any] ?? [:]
        guard let handler = handlers[type] else {
            replyHandler(["id": id, "ok": false, "error": ["code": "unknown_type", "message": type], "nativeMs": 0], nil)
            return
        }
        Task { @MainActor in
            var reply: [String: Any] = ["id": id]
            do {
                reply["result"] = try await handler(payload)
                reply["ok"] = true
            } catch let f as Failure {
                reply["ok"] = false; reply["error"] = ["code": f.code, "message": f.message]
            } catch {
                reply["ok"] = false; reply["error"] = ["code": "native_error", "message": "\(error)"]
            }
            let ms = (CACurrentMediaTime() - t0) * 1000
            reply["nativeMs"] = ms
            if let sent = env["sentAt"] as? Double { reply["inMs"] = receivedAt - sent }  // JS -> native leg (incl. main-thread wait)
            reply["repliedAt"] = Date().timeIntervalSince1970 * 1000
            replyHandler(reply, nil)
            self.onRequest?(type, ms)
        }
    }

    // MARK: native -> JS
    /// Request with a reply. Uses the completion-handler API (the async overload has crashed
    /// on `undefined` results in some SDKs).
    @MainActor
    func request(_ type: String, _ payload: [String: Any], timeout: TimeInterval = 2) async throws -> Any? {
        guard let webView else { throw Failure(code: "no_web", message: "web panel not loaded") }
        seq += 1
        let env: [String: Any] = ["id": "n\(seq)", "type": type, "payload": payload]
        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Any?, Error>) in
            let once = Once()
            let timer = DispatchWorkItem {
                if !once.done { once.done = true; cont.resume(throwing: Failure(code: "timeout", message: type)) }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: timer)
            webView.callAsyncJavaScript("return await window.lhBridge.receive(env)", arguments: ["env": env],
                                        in: nil, in: .page) { result in
                guard !once.done else { return }
                once.done = true; timer.cancel()
                switch result {
                case .success(let v): cont.resume(returning: v)
                case .failure(let e): cont.resume(throwing: e)
                }
            }
        }
    }

    /// Fire-and-forget event.
    @MainActor
    func emit(_ type: String, _ payload: [String: Any]) {
        var p = payload
        p["sentAt"] = Date().timeIntervalSince1970 * 1000
        let env: [String: Any] = ["id": "", "type": type, "payload": p]
        webView?.callAsyncJavaScript("window.lhBridge && window.lhBridge.receive(env); return true",
                                     arguments: ["env": env], in: nil, in: .page, completionHandler: nil)
    }
}

private final class Once { var done = false }
