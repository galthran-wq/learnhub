import Foundation

/// One queued write. Bodies of file writes are kept as files next to the queue, so a queued ink upload
/// survives the app being killed (decision 0020: ink and record ops go through a local outbox, are sent in
/// order and retried until the server acknowledges them).
struct OutboxItem: Codable, Identifiable, Equatable {
    enum Kind: String, Codable { case put, delete, records }
    var id: String
    var project: String
    var kind: Kind
    var path: String
    /// put: file name of the body in the outbox directory
    var bodyFile: String?
    /// records: JSON array of ops
    var ops: Data?
    var attempts: Int = 0
    var created: Date = Date()
    var lastError: String?
}

enum OutboxResult: Equatable {
    case done
    case retry(String)        // transient (network, 5xx, version moved): try again later
    case drop(String)         // the server refused it for good (400, 404 …): drop and log
    case unauthorized         // stop until the user logs in again
}

protocol OutboxTransport: AnyObject {
    func send(_ item: OutboxItem, body: Data?) async -> OutboxResult
}

/// Sends queued writes one at a time, in order. A transient failure blocks the queue (order matters: the
/// .pkdrawing goes before its PNG, a record add before its update) and is retried with backoff.
@MainActor
final class Outbox {
    static let changed = Notification.Name("lhOutboxChanged")

    let dir: URL
    weak var transport: OutboxTransport?
    private(set) var items: [OutboxItem] = []
    private(set) var inFlight: String?
    private(set) var dropped: [OutboxItem] = []
    private(set) var blocked = false          // unauthorized: waits for `resume()`
    private(set) var sentCount = 0
    var lastError: String? { items.first?.lastError }
    var maxBackoff: TimeInterval = 30
    var baseBackoff: TimeInterval = 1
    private var running = false
    private var wake: CheckedContinuation<Void, Never>?
    /// Called after an item is acknowledged (used to learn new file versions).
    var onSent: ((OutboxItem) -> Void)?

    init(dir: URL) {
        self.dir = dir
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        load()
    }

    private var queueURL: URL { dir.appendingPathComponent("queue.json") }

    private func load() {
        guard let d = try? Data(contentsOf: queueURL), let q = try? JSONDecoder().decode([OutboxItem].self, from: d) else { return }
        items = q
    }

    private func save() {
        if let d = try? JSONEncoder().encode(items) { try? d.write(to: queueURL, options: .atomic) }
        NotificationCenter.default.post(name: Outbox.changed, object: self)
    }

    var pendingCount: Int { items.count }

    func pending(project: String, path: String) -> [OutboxItem] {
        items.filter { $0.project == project && $0.path == path }
    }

    /// Record ops still waiting for this file, in order (re-applied over a fresh copy from the server).
    func pendingOps(project: String, path: String) -> [[String: Any]] {
        pending(project: project, path: path).filter { $0.kind == .records }.flatMap { item -> [[String: Any]] in
            guard let d = item.ops, let a = try? JSONSerialization.jsonObject(with: d) as? [[String: Any]] else { return [] }
            return a
        }
    }

    // MARK: enqueue

    /// Queues a whole-file write. A queued (not yet sending) write or delete of the same file is replaced in
    /// place, so only the newest bytes are sent and the order relative to other files is kept.
    func enqueuePut(project: String, path: String, data: Data) {
        let file = UUID().uuidString + ".bin"
        do { try data.write(to: dir.appendingPathComponent(file), options: .atomic) } catch { return }
        if let i = replaceableIndex(project: project, path: path) {
            removeBody(items[i])
            items[i].kind = .put
            items[i].bodyFile = file
            items[i].attempts = 0
        } else {
            items.append(OutboxItem(id: UUID().uuidString, project: project, kind: .put, path: path, bodyFile: file))
        }
        save()
        kick()
    }

    func enqueueDelete(project: String, path: String) {
        if let i = replaceableIndex(project: project, path: path) {
            removeBody(items[i])
            items[i].kind = .delete
            items[i].bodyFile = nil
            items[i].attempts = 0
        } else {
            items.append(OutboxItem(id: UUID().uuidString, project: project, kind: .delete, path: path))
        }
        save()
        kick()
    }

    func enqueueRecords(project: String, path: String, ops: [[String: Any]]) {
        guard let d = try? JSONSerialization.data(withJSONObject: ops) else { return }
        items.append(OutboxItem(id: UUID().uuidString, project: project, kind: .records, path: path, ops: d))
        save()
        kick()
    }

    private func replaceableIndex(project: String, path: String) -> Int? {
        // Only the last item for this path, and only if nothing for the same path is behind it.
        guard let i = items.lastIndex(where: { $0.project == project && $0.path == path }) else { return nil }
        let it = items[i]
        guard it.id != inFlight, it.kind != .records else { return nil }
        return i
    }

    private func removeBody(_ item: OutboxItem) {
        if let f = item.bodyFile { try? FileManager.default.removeItem(at: dir.appendingPathComponent(f)) }
    }

    func body(of item: OutboxItem) -> Data? {
        item.bodyFile.flatMap { try? Data(contentsOf: dir.appendingPathComponent($0)) }
    }

    // MARK: sending

    /// Starts sending, or wakes a sleeping retry now (e.g. the network came back).
    func kick() {
        if let w = wake { wake = nil; w.resume() }
        guard !running, !blocked, transport != nil else { return }
        running = true
        Task { await run() }
    }

    func resume() {
        blocked = false
        kick()
    }

    func clear() {
        for it in items { removeBody(it) }
        items = []
        save()
    }

    private func run() async {
        defer { running = false }
        while let item = items.first, !blocked {
            guard let transport else { return }
            inFlight = item.id
            let result = await transport.send(item, body: item.kind == .put ? body(of: item) : nil)
            inFlight = nil
            // The item may have been replaced in place while sending only if it wasn't in flight, so
            // items.first is still `item` (same id) here.
            guard let i = items.firstIndex(where: { $0.id == item.id }) else { continue }
            switch result {
            case .done:
                let sent = items.remove(at: i)
                removeBody(sent)
                sentCount += 1
                save()
                onSent?(sent)
            case .drop(let why):
                var d = items.remove(at: i)
                d.lastError = why
                removeBody(d)
                dropped.append(d)
                if dropped.count > 50 { dropped.removeFirst() }
                save()
            case .unauthorized:
                items[i].lastError = "login required"
                blocked = true
                save()
                return
            case .retry(let why):
                items[i].attempts += 1
                items[i].lastError = why
                save()
                if why == "version moved" && items[i].attempts <= 3 { continue }   // retry at once with the new version
                let delay = min(maxBackoff, baseBackoff * pow(2, Double(min(items[i].attempts - 1, 10))))
                await sleep(delay)
            }
        }
    }

    private func sleep(_ seconds: TimeInterval) async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            wake = c
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
                guard let self, let w = self.wake else { return }
                self.wake = nil
                w.resume()
            }
        }
    }
}

/// Sends outbox items with the API. Knows the last server version of each file so whole-file writes can use
/// `If-Match`. Ink is only written by the iPad (0020), so on a 412 it takes the server's version and retries:
/// the local file wins.
@MainActor
final class APIOutboxTransport: OutboxTransport {
    let api: API
    /// "project\u{0}path" -> sha
    var versions: [String: String] = [:]

    init(api: API) { self.api = api }

    static func key(_ p: String, _ path: String) -> String { p + "\u{0}" + path }
    func version(_ p: String, _ path: String) -> String? { versions[Self.key(p, path)] }
    func setVersion(_ p: String, _ path: String, _ sha: String?) { versions[Self.key(p, path)] = sha }

    func send(_ item: OutboxItem, body: Data?) async -> OutboxResult {
        do {
            switch item.kind {
            case .put:
                guard let body else { return .drop("body missing") }
                switch try await api.putFile(item.project, item.path, data: body, ifMatch: version(item.project, item.path)) {
                case .ok(let sha):
                    setVersion(item.project, item.path, sha)
                    return .done
                case .conflict(let sha, _):
                    setVersion(item.project, item.path, sha)
                    return .retry("version moved")
                }
            case .delete:
                var sha = version(item.project, item.path)
                if sha == nil {
                    guard let cur = try await api.getFile(item.project, item.path) else { return .done }
                    sha = cur.sha
                }
                if case .conflict(let s, _)? = try await api.deleteFile(item.project, item.path, ifMatch: sha!) {
                    setVersion(item.project, item.path, s)
                    return .retry("version moved")
                }
                setVersion(item.project, item.path, nil)
                return .done
            case .records:
                guard let d = item.ops, let ops = try JSONSerialization.jsonObject(with: d) as? [[String: Any]] else {
                    return .drop("bad ops")
                }
                let sha = try await api.records(item.project, item.path, ops: ops)
                setVersion(item.project, item.path, sha)
                return .done
            }
        } catch let e as APIError {
            if e.status == 401 { return .unauthorized }
            if e.status == 404 && item.kind == .records { return .drop(e.message) }   // e.g. update of a deleted record
            if (400..<500).contains(e.status) && e.status != 408 && e.status != 429 { return .drop(e.localizedDescription) }
            return .retry(e.localizedDescription)
        } catch {
            return .retry(error.localizedDescription)
        }
    }
}
