import UIKit

/// One canvas page (spec 02 §Artifact): `NN.canvas.json` plus its ink layer, in
/// `Documents/artifacts/<slug>/`. Elements are kept as dictionaries so unknown keys (written by a newer
/// app or by the AI) survive a load/save round trip.
///
/// File layout written by `save()`: one element per line, keys sorted, so a move is a one-line diff.
final class CanvasDocument {
    struct Invalid: Error { let message: String }

    static let slug = "s6-demo"
    static let pageName = "02"
    static let types: Set<String> = ["text", "image", "svg", "snippet"]

    let dir: URL
    let page: String
    private(set) var root: [String: Any] = [:]
    private(set) var elements: [[String: Any]] = []
    private(set) var size = CGSize(width: 768, height: 1024)
    private(set) var saves = 0

    var jsonURL: URL { dir.appendingPathComponent("\(page).canvas.json") }

    /// Copies the bundled fixture (`fixture/<slug>/`) into Documents on first use or on reset.
    init(reset: Bool, slug: String = CanvasDocument.slug, page: String = CanvasDocument.pageName) throws {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        dir = docs.appendingPathComponent("artifacts", isDirectory: true).appendingPathComponent(slug, isDirectory: true)
        self.page = page
        let fm = FileManager.default
        if reset { try? fm.removeItem(at: dir) }
        if !fm.fileExists(atPath: dir.appendingPathComponent("\(page).canvas.json").path) {
            guard let src = Bundle.main.url(forResource: slug, withExtension: nil, subdirectory: "fixture") else {
                throw Invalid(message: "fixture/\(slug) not bundled")
            }
            try? fm.removeItem(at: dir)
            try fm.createDirectory(at: dir.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: src, to: dir)
        }
        try load()
    }

    func load() throws {
        let data = try Data(contentsOf: jsonURL)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Invalid(message: "not an object") }
        guard (obj["v"] as? Int) == 1 else { throw Invalid(message: "unsupported canvas version \(obj["v"] ?? "nil")") }
        let s = obj["size"] as? [String: Any] ?? [:]
        size = CGSize(width: num(s["w"]) ?? 768, height: num(s["h"]) ?? 1024)
        root = obj
        elements = obj["elements"] as? [[String: Any]] ?? []
    }

    var json: [String: Any] {
        var r = root
        r["elements"] = elements
        return r
    }

    // MARK: Geometry

    func index(of id: String) -> Int? { elements.firstIndex { $0["id"] as? String == id } }

    func rect(_ e: [String: Any]) -> CGRect {
        CGRect(x: num(e["x"]) ?? 0, y: num(e["y"]) ?? 0, width: num(e["w"]) ?? 0, height: num(e["h"]) ?? 0)
    }

    func rect(id: String) -> CGRect? { index(of: id).map { rect(elements[$0]) } }

    /// Topmost element (last in the array) whose box contains `p` (page pt).
    func element(at p: CGPoint) -> String? {
        elements.reversed().first { rect($0).contains(p) }?["id"] as? String
    }

    /// Positions are snapped to 1/4 pt: exact in binary, so the JSON never shows 123.4500000001.
    static func snap(_ v: CGFloat) -> Any {
        let q = (v * 4).rounded() / 4
        return q == q.rounded() ? Int(q) as Any : Double(q) as Any
    }

    func setRect(id: String, _ r: CGRect) {
        guard let i = index(of: id) else { return }
        elements[i]["x"] = Self.snap(r.minX)
        elements[i]["y"] = Self.snap(r.minY)
        elements[i]["w"] = Self.snap(r.width)
        elements[i]["h"] = Self.snap(r.height)
    }

    // MARK: AI adds an element (bridge `canvas_add`)

    /// Validates a new element, gives it an id if it has none, appends it on top (z = last) and returns it.
    func add(_ payload: [String: Any]) throws -> [String: Any] {
        var e = payload
        guard let type = e["type"] as? String, Self.types.contains(type) else { throw Invalid(message: "type must be one of \(Self.types.sorted())") }
        for k in ["x", "y", "w", "h"] {
            guard let v = num(e[k]), v.isFinite else { throw Invalid(message: "\(k) must be a number") }
            e[k] = Self.snap(v)
        }
        let r = rect(e)
        guard r.width >= 8, r.height >= 8 else { throw Invalid(message: "w and h must be >= 8") }
        guard r.intersects(CGRect(origin: .zero, size: size)) else { throw Invalid(message: "element is outside the page") }
        switch type {
        case "text":
            guard e["md"] is String else { throw Invalid(message: "text needs md") }
        case "image", "svg":
            guard let src = e["src"] as? String, !src.hasPrefix("/"), !src.contains(".."), !src.contains("://"),
                  FileManager.default.fileExists(atPath: dir.appendingPathComponent(src).path) else {
                throw Invalid(message: "src must be an existing file inside the artifact folder")
            }
        case "snippet":
            guard let a = e["anchor"] as? [String: Any], a["source"] is String, (a["page"] as? Int ?? 0) >= 1,
                  let rr = a["rect"] as? [Any], rr.count == 4, rr.allSatisfy({ num($0) != nil }) else {
                throw Invalid(message: "snippet needs anchor {source, page, rect: [x1,y1,x2,y2]}")
            }
        default: break
        }
        if let id = e["id"] as? String {
            guard index(of: id) == nil else { throw Invalid(message: "id \(id) exists") }
        } else {
            let used = Set(elements.compactMap { $0["id"] as? String })
            var n = elements.count + 1
            while used.contains("e\(n)") { n += 1 }
            e["id"] = "e\(n)"
        }
        e["by"] = e["by"] ?? "ai"
        elements.append(e)
        return e
    }

    // MARK: Saving

    /// One element per line (clean git diffs, like the JSONL rule in spec 02); written atomically.
    func save() throws {
        var head = root
        head.removeValue(forKey: "elements")
        let enc = { (o: Any) throws -> String in
            String(decoding: try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
        }
        var lines: [String] = []
        for k in head.keys.sorted() {
            let kv = try enc([k: head[k]!])
            lines.append("  " + String(kv.dropFirst().dropLast()) + ",")
        }
        let els = try elements.map { "    " + (try enc($0)) }
        let text = "{\n" + lines.joined(separator: "\n") + "\n  \"elements\": [\n" + els.joined(separator: ",\n") + "\n  ]\n}\n"
        try Data(text.utf8).write(to: jsonURL, options: .atomic)
        saves += 1
    }

    /// The file as stored (for tests: proves the move was persisted, not just shown).
    func readBack() -> [[String: Any]] {
        guard let d = try? Data(contentsOf: jsonURL),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [] }
        return o["elements"] as? [[String: Any]] ?? []
    }
}

/// Number from JSON (NSNumber, but not a Bool).
func num(_ v: Any?) -> CGFloat? {
    guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    return CGFloat(n.doubleValue)
}
