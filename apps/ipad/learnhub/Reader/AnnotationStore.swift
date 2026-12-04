import Foundation

/// One annotation record (11-mvp-contracts §Annotations). Unknown keys are kept.
struct Annotation: Identifiable {
    var raw: [String: Any]
    var id: String { raw["id"] as? String ?? "" }
    var kind: String { raw["kind"] as? String ?? "highlight" }
    var color: String { raw["color"] as? String ?? "yellow" }
    var author: String { raw["author"] as? String ?? (kind == "ai" ? "ai" : "you") }
    var anchor: [String: Any] { raw["anchor"] as? [String: Any] ?? [:] }
    var page: Int { (anchor["page"] as? NSNumber)?.intValue ?? 0 }
    var quote: String {
        if let q = anchor["quote"] as? String { return q }
        if let q = anchor["quote"] as? [String: Any], let e = q["exact"] as? String { return e }
        return ""
    }
    var prefix: String? { anchor["prefix"] as? String ?? (anchor["quote"] as? [String: Any])?["prefix"] as? String }
    var suffix: String? { anchor["suffix"] as? String ?? (anchor["quote"] as? [String: Any])?["suffix"] as? String }
    var comment: String? { (raw["comment"] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    var note: String? { raw["note"] as? String }
    var created: String { raw["created"] as? String ?? "" }
    var isAI: Bool { kind == "ai" || author == "ai" }
}

/// Annotations of one source: `annotations/<source>.jsonl`, changed by record ops through the outbox. Local
/// changes show at once; a fresh copy from the server is merged with the ops still waiting in the outbox.
@MainActor
final class AnnotationStore {
    let ctx: ProjectContext
    let source: String
    var path: String { "annotations/\(source).jsonl" }
    private(set) var items: [Annotation] = []
    var onChange: (() -> Void)?
    private var loading = false
    private var reloadAgain = false

    init(ctx: ProjectContext, source: String) {
        self.ctx = ctx
        self.source = source
    }

    func annotation(_ id: String) -> Annotation? { items.first { $0.id == id } }

    /// Fetches the file and re-applies pending local ops on top.
    func reload() async {
        if loading { reloadAgain = true; return }
        loading = true
        defer { loading = false }
        repeat {
            reloadAgain = false
            do {
                let got = try await ctx.api.getFile(ctx.project.id, path)
                var recs = got.map { parseJSONL($0.data) } ?? []
                if let sha = got?.sha { ctx.transport.setVersion(ctx.project.id, path, sha) }
                Self.apply(ctx.outbox.pendingOps(project: ctx.project.id, path: path), to: &recs)
                items = recs.map { Annotation(raw: $0) }
                onChange?()
            } catch {
                // offline: keep what we have; the next file_changed or reconnect reloads
            }
        } while reloadAgain
    }

    static func apply(_ ops: [[String: Any]], to recs: inout [[String: Any]]) {
        for op in ops {
            guard let id = op["id"] as? String else { continue }
            switch op["op"] as? String {
            case "add":
                guard var r = op["record"] as? [String: Any] else { continue }
                r["id"] = id
                if let i = recs.firstIndex(where: { $0["id"] as? String == id }) { recs[i] = r } else { recs.append(r) }
            case "update":
                guard let patch = op["record"] as? [String: Any], let i = recs.firstIndex(where: { $0["id"] as? String == id }) else { continue }
                for (k, v) in patch { recs[i][k] = v }
            case "delete":
                recs.removeAll { $0["id"] as? String == id }
            default:
                break
            }
        }
    }

    private func commit(_ ops: [[String: Any]]) {
        var recs = items.map(\.raw)
        Self.apply(ops, to: &recs)
        items = recs.map { Annotation(raw: $0) }
        ctx.outbox.enqueueRecords(project: ctx.project.id, path: path, ops: ops)
        onChange?()
    }

    static func newID() -> String {
        "ann_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(16).lowercased()
    }

    @discardableResult
    func add(anchor: QuoteAnchor, kind: String = "highlight", color: String = "yellow", comment: String? = nil,
             note: String? = nil, author: String = "you") -> String {
        let id = Self.newID()
        var rec: [String: Any] = ["id": id, "kind": kind, "color": color, "anchor": anchor.json,
                                  "created": isoNow(), "author": author]
        if let comment, !comment.isEmpty { rec["comment"] = comment }
        if let note { rec["note"] = note }
        commit([["op": "add", "id": id, "record": rec]])
        return id
    }

    func update(_ id: String, _ patch: [String: Any]) {
        commit([["op": "update", "id": id, "record": patch]])
    }

    func delete(_ id: String) {
        commit([["op": "delete", "id": id]])
    }
}
