import Foundation
import XCTest

/// The UI tests' own client for the CI test server: checks what the app wrote, and plays the server/AI side of
/// client tools by routing requests to the app's device over the project WebSocket.
final class TestServer {
    static let base = URL(string: "http://localhost:8000")!
    static let password = "ci-password"
    static let project = "ci"
    static let device = "ipad-ci"
    private(set) var token = ""
    private let session = URLSession(configuration: .ephemeral)
    private var ws: URLSessionWebSocketTask?
    private var seq = 0

    func login() throws {
        let r = try call("POST", "api/auth/device", json: ["password": Self.password, "name": "ui tests"])
        token = (r.json as? [String: Any])?["token"] as? String ?? ""
        XCTAssertFalse(token.isEmpty, "test server login")
    }

    struct Reply { let status: Int; let data: Data; var json: Any? { try? JSONSerialization.jsonObject(with: data) } }

    @discardableResult
    func call(_ method: String, _ path: String, json: Any? = nil, query: String = "", headers: [String: String] = [:]) throws -> Reply {
        var r = URLRequest(url: URL(string: Self.base.absoluteString + "/" + path + query)!)
        r.httpMethod = method
        if !token.isEmpty { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        if let json {
            r.httpBody = try JSONSerialization.data(withJSONObject: json)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let sem = DispatchSemaphore(value: 0)
        var out = Reply(status: 0, data: Data())
        session.dataTask(with: r) { d, resp, _ in
            out = Reply(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, data: d ?? Data())
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 30)
        return out
    }

    func file(_ path: String) -> Data? {
        guard let r = try? call("GET", "api/p/\(Self.project)/file/\(path)"), r.status == 200 else { return nil }
        return r.data
    }

    func records(_ path: String) -> [[String: Any]] {
        guard let d = file(path), let s = String(data: d, encoding: .utf8) else { return [] }
        return s.split(separator: "\n").compactMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    }

    /// The server's version of a file (nil: not there).
    func sha(_ path: String) -> String? {
        guard let r = try? call("GET", "api/p/\(Self.project)/tree", query: "?prefix=\(path)"),
              let a = r.json as? [[String: Any]] else { return nil }
        return a.first { $0["path"] as? String == path }?["sha"] as? String
    }

    /// Writes a file whatever is there (as another device would).
    func putOrReplace(_ path: String, _ data: Data) {
        var h = ["Content-Type": "application/octet-stream"]
        if let s = sha(path) { h["If-Match"] = "\"\(s)\"" } else { h["If-None-Match"] = "*" }
        var r = URLRequest(url: URL(string: Self.base.absoluteString + "/api/p/\(Self.project)/file/\(path)")!)
        r.httpMethod = "PUT"
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        for (k, v) in h { r.setValue(v, forHTTPHeaderField: k) }
        r.httpBody = data
        let sem = DispatchSemaphore(value: 0)
        session.dataTask(with: r) { _, _, _ in sem.signal() }.resume()
        _ = sem.wait(timeout: .now() + 30)
    }

    func delete(_ path: String) {
        guard let s = sha(path) else { return }
        _ = try? call("DELETE", "api/p/\(Self.project)/file/\(path)", headers: ["If-Match": "\"\(s)\""])
    }

    func tree(_ prefix: String) -> [String] {
        guard let r = try? call("GET", "api/p/\(Self.project)/tree", query: "?prefix=\(prefix)"),
              let a = r.json as? [[String: Any]] else { return [] }
        return a.compactMap { $0["path"] as? String }
    }

    /// Polls until `cond` is true (or the timeout passes) and returns the last value.
    @discardableResult
    func wait<T>(_ timeout: TimeInterval = 20, _ what: () -> T?, until cond: (T) -> Bool = { _ in true }) -> T? {
        let end = Date().addingTimeInterval(timeout)
        var last: T?
        while Date() < end {
            last = what()
            if let v = last, cond(v) { return v }
            Thread.sleep(forTimeInterval: 0.4)
        }
        return last
    }

    // MARK: WebSocket

    func connect() throws {
        var c = URLComponents(url: Self.base, resolvingAgainstBaseURL: false)!
        c.scheme = "ws"
        c.path = "/api/p/\(Self.project)/ws"
        var r = URLRequest(url: c.url!)
        r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        ws = session.webSocketTask(with: r)
        ws?.resume()
        _ = try request("hello", ["device": "ui-test-runner", "kind": "test"])
    }

    func disconnect() { ws?.cancel(with: .goingAway, reason: nil) }

    /// A request over the WebSocket; returns the reply envelope.
    func request(_ type: String, _ payload: [String: Any], timeout: TimeInterval = 30) throws -> [String: Any] {
        seq += 1
        let id = "t\(seq)"
        let env: [String: Any] = ["id": id, "type": type, "payload": payload]
        let text = String(data: try JSONSerialization.data(withJSONObject: env), encoding: .utf8)!
        let sem = DispatchSemaphore(value: 0)
        ws?.send(.string(text)) { _ in sem.signal() }
        _ = sem.wait(timeout: .now() + 10)
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            let s2 = DispatchSemaphore(value: 0)
            var got: [String: Any]?
            ws?.receive { result in
                if case .success(.string(let s)) = result {
                    got = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [String: Any]
                }
                s2.signal()
            }
            if s2.wait(timeout: .now() + max(0.1, end.timeIntervalSinceNow)) == .timedOut { break }
            if let g = got, g["id"] as? String == id { return g }
        }
        throw NSError(domain: "TestServer", code: 1, userInfo: [NSLocalizedDescriptionKey: "no reply to \(type)"])
    }

    /// Routes a client tool to a device (or a connection id), like the server does for the tutor.
    func tool(_ type: String, _ payload: [String: Any], to: String = TestServer.device) throws -> [String: Any] {
        try request("route", ["to": to, "type": type, "payload": payload, "timeout": 25])
    }

    func devices() throws -> [[String: Any]] {
        (try request("devices", [:])["result"] as? [[String: Any]]) ?? []
    }
}

extension XCTestCase {
    func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    func attach(_ name: String, _ text: String) {
        let a = XCTAttachment(string: text)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
