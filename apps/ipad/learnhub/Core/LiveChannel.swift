import Foundation

/// The project WebSocket (`wss://…/api/p/{p}/ws`, decision 0020). `{id, type, payload}` envelope; requests get
/// one reply. Reconnects with backoff and says `hello {device, kind: "ipad"}` on every connect.
@MainActor
final class LiveChannel: NSObject, URLSessionWebSocketDelegate {
    typealias RequestHandler = @MainActor (_ type: String, _ payload: [String: Any]) async throws -> Any

    let api: API
    let project: String
    let device: String
    var onEvent: ((String, [String: Any]) -> Void)?
    var onRequest: RequestHandler?
    var onConnected: (() -> Void)?
    private(set) var connected = false
    private(set) var connection: String?

    private var session: URLSession!
    private var task: URLSessionWebSocketTask?
    private var pending: [String: CheckedContinuation<Any, Error>] = [:]
    private var seq = 0
    private var stopped = false
    private var attempt = 0
    private var pingTimer: Timer?

    init(api: API, project: String, device: String) {
        self.api = api
        self.project = project
        self.device = device
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
    }

    var wsURL: URL {
        var c = URLComponents(url: api.url("api/p/\(project)/ws"), resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        return c.url!
    }

    func connect() {
        stopped = false
        guard task == nil else { return }
        var r = URLRequest(url: wsURL)
        if let t = api.token { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        let t = session.webSocketTask(with: r)
        task = t
        t.resume()
        receive(t)
    }

    func disconnect() {
        stopped = true
        pingTimer?.invalidate()
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        connected = false
        failPending("disconnected")
        session.finishTasksAndInvalidate()   // the session retains its delegate
    }

    // MARK: delegate

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        Task { @MainActor in self.opened(webSocketTask) }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        Task { @MainActor in self.closed(webSocketTask, code: closeCode.rawValue) }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        Task { @MainActor in
            if let ws = task as? URLSessionWebSocketTask { self.closed(ws, code: -1) }
        }
    }

    private func opened(_ t: URLSessionWebSocketTask) {
        guard t === task else { return }
        attempt = 0
        connected = true
        pingTimer?.invalidate()
        pingTimer = Timer.scheduledTimer(withTimeInterval: 25, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.task?.sendPing { _ in } }
        }
        Task {
            if let r = try? await request("hello", ["device": device, "kind": "ipad"]) as? [String: Any] {
                connection = r["connection"] as? String
            }
            onConnected?()
        }
    }

    private func closed(_ t: URLSessionWebSocketTask, code: Int) {
        guard t === task else { return }
        task = nil
        connected = false
        pingTimer?.invalidate()
        failPending("connection closed")
        guard !stopped else { return }
        if code == 4401 || code == 4404 {   // no session / no project: retrying won't help soon
            attempt = max(attempt, 5)
        }
        attempt += 1
        let delay = min(30, pow(2, Double(min(attempt, 5))) * 0.5)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, !self.stopped, self.task == nil else { return }
            self.connect()
        }
    }

    private func failPending(_ why: String) {
        let p = pending
        pending = [:]
        for (_, c) in p { c.resume(throwing: APIError(status: 0, message: why)) }
    }

    // MARK: messages

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            Task { @MainActor in
                guard let self, t === self.task else { return }
                switch result {
                case .success(let msg):
                    var data: Data?
                    switch msg {
                    case .string(let s): data = s.data(using: .utf8)
                    case .data(let d): data = d
                    @unknown default: break
                    }
                    if let data, let env = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                        self.handle(env)
                    }
                    self.receive(t)
                case .failure:
                    self.closed(t, code: -1)
                }
            }
        }
    }

    private func handle(_ env: [String: Any]) {
        let id = env["id"] as? String ?? ""
        if env["ok"] != nil && env["type"] == nil {
            guard let c = pending.removeValue(forKey: id) else { return }
            if env["ok"] as? Bool == true {
                c.resume(returning: env["result"] ?? [String: Any]())
            } else {
                let e = env["error"] as? [String: Any]
                c.resume(throwing: APIError(status: 0, message: "\(e?["code"] ?? "error"): \(e?["message"] ?? "")"))
            }
            return
        }
        guard let type = env["type"] as? String else { return }
        let payload = env["payload"] as? [String: Any] ?? [:]
        if id.isEmpty {
            onEvent?(type, payload)
            return
        }
        Task {
            var reply: [String: Any] = ["id": id]
            do {
                guard let h = onRequest else { throw BridgeFailure(code: "unknown_type", message: type) }
                reply["result"] = try await h(type, payload)
                reply["ok"] = true
            } catch let f as BridgeFailure {
                reply["ok"] = false
                reply["error"] = ["code": f.code, "message": f.message]
            } catch {
                reply["ok"] = false
                reply["error"] = ["code": "client_error", "message": error.localizedDescription]
            }
            sendRaw(reply)
        }
    }

    private func sendRaw(_ env: [String: Any]) {
        guard let task, JSONSerialization.isValidJSONObject(env),
              let d = try? JSONSerialization.data(withJSONObject: env), let s = String(data: d, encoding: .utf8) else { return }
        task.send(.string(s)) { _ in }
    }

    func request(_ type: String, _ payload: [String: Any], timeout: TimeInterval = 15) async throws -> Any {
        guard task != nil else { throw APIError(status: 0, message: "not connected") }
        seq += 1
        let id = "ipad_\(seq)"
        return try await withCheckedThrowingContinuation { (c: CheckedContinuation<Any, Error>) in
            pending[id] = c
            sendRaw(["id": id, "type": type, "payload": payload])
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
                guard let c = self?.pending.removeValue(forKey: id) else { return }
                c.resume(throwing: APIError(status: 0, message: "timeout"))
            }
        }
    }

    func emit(_ type: String, _ payload: [String: Any]) {
        sendRaw(["id": "", "type": type, "payload": payload])
    }
}

/// An error with a code, used for bridge and client-tool replies.
struct BridgeFailure: Error, LocalizedError {
    let code: String
    let message: String
    var errorDescription: String? { "\(code): \(message)" }
}
