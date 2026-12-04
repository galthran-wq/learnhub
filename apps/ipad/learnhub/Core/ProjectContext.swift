import CryptoKit
import Foundation

/// Everything a screen of one project needs: the API, the shared outbox, the live channel and the PDF cache.
@MainActor
final class ProjectContext {
    let api: API
    let project: Project
    let outbox: Outbox
    let transport: APIOutboxTransport
    let live: LiveChannel
    var device: String { api.device }
    private(set) var sources: [Source] = []

    typealias FileListener = (_ path: String, _ sha: String?, _ by: String, _ device: String?) -> Void
    private var fileListeners: [UUID: FileListener] = [:]
    private var sentListeners: [UUID: (OutboxItem) -> Void] = [:]
    private var eventListeners: [UUID: (String, [String: Any]) -> Void] = [:]
    var onReconnect: [UUID: () -> Void] = [:]

    init(api: API, project: Project, outbox: Outbox, transport: APIOutboxTransport) {
        self.api = api
        self.project = project
        self.outbox = outbox
        self.transport = transport
        live = LiveChannel(api: api, project: project.id, device: api.device)
        live.onEvent = { [weak self] type, payload in self?.event(type, payload) }
        live.onConnected = { [weak self] in
            guard let self else { return }
            self.outbox.kick()
            for f in self.onReconnect.values { f() }
        }
        outbox.onSent = { [weak self] item in
            guard let self else { return }
            for f in self.sentListeners.values { f(item) }
        }
    }

    func start() { live.connect() }
    func stop() {
        live.disconnect()
        outbox.onSent = nil
    }

    var projectDir: URL {
        let d = AppConfig.dataDir.appendingPathComponent("projects", isDirectory: true).appendingPathComponent(project.id, isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    // MARK: listeners

    @discardableResult
    func onFileChanged(_ f: @escaping FileListener) -> UUID { let k = UUID(); fileListeners[k] = f; return k }
    @discardableResult
    func onSent(_ f: @escaping (OutboxItem) -> Void) -> UUID { let k = UUID(); sentListeners[k] = f; return k }
    @discardableResult
    func onEvent(_ f: @escaping (String, [String: Any]) -> Void) -> UUID { let k = UUID(); eventListeners[k] = f; return k }
    func removeListener(_ k: UUID) {
        fileListeners[k] = nil
        sentListeners[k] = nil
        eventListeners[k] = nil
        onReconnect[k] = nil
    }

    private func event(_ type: String, _ payload: [String: Any]) {
        if type == "file_changed", let path = payload["path"] as? String {
            let sha = payload["sha"] as? String
            let device = payload["device"] as? String
            // our own write: just remember the version
            if device == self.device, outbox.pending(project: project.id, path: path).isEmpty {
                transport.setVersion(project.id, path, sha)
            }
            for f in fileListeners.values { f(path, sha, payload["by"] as? String ?? "", device) }
        }
        if type == "source_status", let id = payload["id"] as? String, let i = sources.firstIndex(where: { $0.id == id }) {
            sources[i].status = payload["status"] as? String
            if let n = payload["pages"] as? Int { sources[i].pages = n }
        }
        for f in eventListeners.values { f(type, payload) }
    }

    // MARK: sources and PDFs

    func refreshSources() async throws -> [Source] {
        sources = try await api.sources(project.id)
        return sources
    }

    func source(_ id: String) -> Source? { sources.first { $0.id == id } }
    func setSources(_ s: [Source]) { sources = s }

    /// The PDF of a source, from the local cache by sha256 (downloaded once from /api/blobs/<sha>).
    func pdfURL(for source: Source) async throws -> URL {
        var s = source
        if s.sha256 == nil { s = try await api.source(project.id, source.id) }
        guard let sha = s.sha256 else { throw APIError(status: 0, message: "source has no PDF yet") }
        return try await BlobCache.shared.pdf(sha: sha, api: api)
    }
}

/// PDFs by content hash: Application Support/learnhub/blobs/<sha256>.pdf. Immutable, so never revalidated.
@MainActor
final class BlobCache {
    static let shared = BlobCache()
    private var inFlight: [String: Task<URL, Error>] = [:]

    var dir: URL {
        let d = AppConfig.dataDir.appendingPathComponent("blobs", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    func localURL(_ sha: String) -> URL { dir.appendingPathComponent("\(sha).pdf") }

    func pdf(sha: String, api: API) async throws -> URL {
        let dest = localURL(sha)
        if FileManager.default.fileExists(atPath: dest.path) { return dest }
        if let t = inFlight[sha] { return try await t.value }
        let t = Task<URL, Error> {
            let tmp = try await api.downloadBlob(sha)
            let got = try Self.sha256(of: tmp)
            guard got == sha.lowercased() else {
                try? FileManager.default.removeItem(at: tmp)
                throw APIError(status: 0, message: "PDF hash mismatch")
            }
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.moveItem(at: tmp, to: dest)
            return dest
        }
        inFlight[sha] = t
        defer { inFlight[sha] = nil }
        return try await t.value
    }

    nonisolated static func sha256(of url: URL) throws -> String {
        let h = FileHandle(forReadingAtPath: url.path)
        guard let h else { throw APIError(status: 0, message: "can't read download") }
        defer { try? h.close() }
        var hasher = SHA256()
        while true {
            let chunk = h.readData(ofLength: 1 << 20)
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}
