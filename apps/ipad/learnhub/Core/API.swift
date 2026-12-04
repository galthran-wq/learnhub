import Foundation

struct Project: Codable, Identifiable, Hashable {
    let id: String
    var title: String
}

struct TocEntry: Codable, Hashable {
    var title: String
    var page: Int?
    var level: Int?
}

struct Source: Codable, Identifiable, Hashable {
    let id: String
    var title: String?
    var filename: String?
    var sha256: String?
    var status: String?
    var pages: Int?
    var blob: String?
    var toc: [TocEntry]?
    var error: String?

    var displayTitle: String { title ?? filename ?? id }
    var isReady: Bool { status == "ready" }
}

struct TreeEntry: Codable, Hashable {
    let path: String
    let sha: String
    let size: Int?
}

struct APIError: Error, LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { status == 0 ? message : "\(status): \(message)" }
    var isUnauthorized: Bool { status == 401 }
}

enum PutResult {
    case ok(sha: String)
    /// 412: the server has another version. `sha` is nil when the file doesn't exist.
    case conflict(sha: String?, body: Data)
}

/// Thin async client for the server API (apps/server/README.md). Native calls use `Authorization: Bearer`.
final class API {
    let base: URL
    var token: String?
    let device: String
    let session: URLSession

    init(base: URL, token: String?, device: String) {
        self.base = base
        self.token = token
        self.device = device
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 600
        cfg.httpCookieAcceptPolicy = .never
        cfg.httpShouldSetCookies = false
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: cfg)
    }

    // MARK: plumbing

    func url(_ path: String, query: [URLQueryItem] = []) -> URL {
        var c = URLComponents(url: base, resolvingAgainstBaseURL: false)!
        let basePath = c.path.hasSuffix("/") ? String(c.path.dropLast()) : c.path
        c.percentEncodedPath = basePath + "/" + path.split(separator: "/", omittingEmptySubsequences: false)
            .map { String($0).addingPercentEncoding(withAllowedCharacters: .lhPathAllowed) ?? String($0) }
            .joined(separator: "/")
        if !query.isEmpty { c.queryItems = query }
        return c.url!
    }

    func makeRequest(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil,
                     headers: [String: String] = [:]) -> URLRequest {
        var r = URLRequest(url: url(path, query: query))
        r.httpMethod = method
        r.httpBody = body
        if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if method != "GET" { r.setValue(device, forHTTPHeaderField: "X-Device") }
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        return r
    }

    /// Any status comes back; transport errors throw.
    func send(_ r: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, resp) = try await session.data(for: r)
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "no HTTP response") }
        return (data, http)
    }

    func call(_ method: String, _ path: String, query: [URLQueryItem] = [], json: Any? = nil,
              headers: [String: String] = [:]) async throws -> Data {
        var h = headers
        var body: Data?
        if let json {
            body = try JSONSerialization.data(withJSONObject: json)
            h["Content-Type"] = "application/json"
        }
        let (data, http) = try await send(makeRequest(method, path, query: query, body: body, headers: h))
        guard (200..<300).contains(http.statusCode) else {
            throw APIError(status: http.statusCode, message: Self.detail(data) ?? HTTPURLResponse.localizedString(forStatusCode: http.statusCode))
        }
        return data
    }

    static func detail(_ data: Data) -> String? {
        if let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let d = o["detail"] as? String { return d }
            if let d = o["detail"] { return "\(d)" }
        }
        return String(data: data.prefix(200), encoding: .utf8)
    }

    static func etag(_ http: HTTPURLResponse) -> String? {
        guard let e = http.value(forHTTPHeaderField: "ETag") else { return nil }
        return e.replacingOccurrences(of: "W/", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "\" "))
    }

    func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        try JSONDecoder().decode(T.self, from: data)
    }

    // MARK: auth

    /// `POST /api/auth/device` → device token (not stored here).
    func deviceLogin(password: String, totp: String, name: String) async throws -> String {
        var body: [String: Any] = ["password": password, "name": name]
        if !totp.isEmpty { body["totp"] = totp }
        let saved = token
        token = nil
        defer { if token == nil { token = saved } }
        let data = try await call("POST", "api/auth/device", json: body)
        guard let o = try JSONSerialization.jsonObject(with: data) as? [String: Any], let t = o["token"] as? String else {
            throw APIError(status: 0, message: "no token in the reply")
        }
        token = t
        return t
    }

    func me() async throws -> Bool {
        do { _ = try await call("GET", "api/auth/me"); return true } catch let e as APIError where e.isUnauthorized { return false }
    }

    func logout() async {
        _ = try? await call("POST", "api/auth/logout")
    }

    // MARK: projects and sources

    func projects() async throws -> [Project] { try await decode([Project].self, call("GET", "api/projects")) }

    func createProject(title: String) async throws -> Project {
        try await decode(Project.self, call("POST", "api/projects", json: ["title": title]))
    }

    func sources(_ p: String) async throws -> [Source] { try await decode([Source].self, call("GET", "api/p/\(p)/sources")) }

    func source(_ p: String, _ id: String) async throws -> Source {
        try await decode(Source.self, call("GET", "api/p/\(p)/sources/\(id)"))
    }

    /// Multipart upload of a PDF (`POST /api/p/{p}/sources`).
    func uploadSource(_ p: String, fileURL: URL, title: String? = nil, id: String? = nil) async throws -> Source {
        let boundary = "lh-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".data(using: .utf8)!)
        }
        if let title { field("title", title) }
        if let id { field("id", id) }
        let name = fileURL.lastPathComponent.replacingOccurrences(of: "\"", with: "")
        body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: application/pdf\r\n\r\n".data(using: .utf8)!)
        let scoped = fileURL.startAccessingSecurityScopedResource()
        defer { if scoped { fileURL.stopAccessingSecurityScopedResource() } }
        body.append(try Data(contentsOf: fileURL))
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)
        var r = makeRequest("POST", "api/p/\(p)/sources", body: body,
                            headers: ["Content-Type": "multipart/form-data; boundary=\(boundary)"])
        r.timeoutInterval = 600
        let (data, http) = try await send(r)
        guard (200..<300).contains(http.statusCode) else {
            throw APIError(status: http.statusCode, message: Self.detail(data) ?? "upload failed")
        }
        return try decode(Source.self, data)
    }

    /// Downloads `/api/blobs/<sha>` to a temporary file.
    func downloadBlob(_ sha: String) async throws -> URL {
        let (tmp, resp) = try await session.download(for: makeRequest("GET", "api/blobs/\(sha)"))
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            throw APIError(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, message: "blob download failed")
        }
        return tmp
    }

    // MARK: files and records

    func tree(_ p: String, prefix: String = "") async throws -> [TreeEntry] {
        try await decode([TreeEntry].self, call("GET", "api/p/\(p)/tree", query: [URLQueryItem(name: "prefix", value: prefix)]))
    }

    /// nil when the file doesn't exist.
    func getFile(_ p: String, _ path: String) async throws -> (data: Data, sha: String)? {
        let (data, http) = try await send(makeRequest("GET", "api/p/\(p)/file/\(path)"))
        if http.statusCode == 404 { return nil }
        guard http.statusCode == 200 else { throw APIError(status: http.statusCode, message: Self.detail(data) ?? "read failed") }
        return (data, Self.etag(http) ?? "")
    }

    /// Versioned write: `ifMatch` replaces that version; nil creates (`If-None-Match: *`).
    func putFile(_ p: String, _ path: String, data: Data, ifMatch: String?) async throws -> PutResult {
        var h = ["Content-Type": "application/octet-stream"]
        if let ifMatch { h["If-Match"] = "\"\(ifMatch)\"" } else { h["If-None-Match"] = "*" }
        let (body, http) = try await send(makeRequest("PUT", "api/p/\(p)/file/\(path)", body: data, headers: h))
        switch http.statusCode {
        case 200, 201:
            let o = try JSONSerialization.jsonObject(with: body) as? [String: Any]
            return .ok(sha: o?["sha"] as? String ?? Self.etag(http) ?? "")
        case 412:
            let exists = http.value(forHTTPHeaderField: "X-Exists") == "1"
            return .conflict(sha: exists ? Self.etag(http) : nil, body: body)
        default:
            throw APIError(status: http.statusCode, message: Self.detail(body) ?? "write failed")
        }
    }

    /// true = deleted or already gone; a 412 returns the current sha via `conflict`.
    func deleteFile(_ p: String, _ path: String, ifMatch: String) async throws -> PutResult? {
        let (body, http) = try await send(makeRequest("DELETE", "api/p/\(p)/file/\(path)", headers: ["If-Match": "\"\(ifMatch)\""]))
        switch http.statusCode {
        case 204, 404: return nil
        case 412: return .conflict(sha: Self.etag(http), body: body)
        default: throw APIError(status: http.statusCode, message: Self.detail(body) ?? "delete failed")
        }
    }

    /// Record ops on a JSONL file. Returns the new sha.
    @discardableResult
    func records(_ p: String, _ file: String, ops: [[String: Any]]) async throws -> String {
        let data = try await call("POST", "api/p/\(p)/records/\(file)", json: ["ops": ops])
        let o = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        return o?["sha"] as? String ?? ""
    }
}

extension CharacterSet {
    static let lhPathAllowed: CharacterSet = {
        var s = CharacterSet.urlPathAllowed
        s.remove(charactersIn: "/?#;%")
        return s
    }()
}

/// Parses a JSONL file into records (bad lines are skipped).
func parseJSONL(_ data: Data) -> [[String: Any]] {
    guard let text = String(data: data, encoding: .utf8) else { return [] }
    return text.split(whereSeparator: \.isNewline).compactMap { line in
        guard let d = line.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }
}

func isoNow() -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f.string(from: Date())
}

/// Replaces values JSONSerialization can't write (NaN, infinity, CGFloat, other objects), recursively.
func jsonSafe(_ v: Any) -> Any {
    switch v {
    case let d as [String: Any]: return d.mapValues(jsonSafe)
    case let a as [Any]: return a.map(jsonSafe)
    case is String, is NSNull, is Bool, is Int: return v
    case let x as CGFloat: return x.isFinite ? Double(x) : -1
    case let x as Double: return x.isFinite ? x : -1
    case let x as Float: return x.isFinite ? Double(x) : -1
    case let n as NSNumber: return n.doubleValue.isFinite ? n : -1
    default: return "\(v)"
    }
}

func jsonString(_ o: Any) -> String {
    guard JSONSerialization.isValidJSONObject(o), let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return "{}" }
    return String(data: d, encoding: .utf8) ?? "{}"
}
