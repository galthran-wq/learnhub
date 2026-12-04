import Foundation
import PDFKit

/// The matching key from spike S3 / decision 0005 ("skeleton"): every scalar goes through NFKC + lowercase and
/// only letters and digits are kept, each mapped back to its UTF-16 range in the source text. Whitespace,
/// punctuation, dashes, quotes, soft hyphens and hyphenated line breaks vanish; ligatures expand (U+FB01 → "fi").
/// The same normaliser runs on the server and in the web reader; prefix/suffix only break ties.
struct Skeleton {
    var units: [Unicode.Scalar] = []
    var srcStart: [Int] = []   // UTF-16 offset in the source of the scalar that produced unit i
    var srcEnd: [Int] = []
    var wordStart: [Bool] = []

    init(_ text: String) {
        var off = 0
        var boundary = true
        for s in text.unicodeScalars {
            let len = s.utf16.count
            defer { off += len }
            if s.value == 0x00AD { continue }               // soft hyphen: invisible, not a boundary
            if s.value < 0x20 && s.value != 0x0A && s.value != 0x0D && s.value != 0x09 { continue }   // C0 controls
            var emitted = false
            for c in String(s).precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars
            where Skeleton.isWordChar(c) {
                units.append(c); srcStart.append(off); srcEnd.append(off + len)
                wordStart.append(boundary && !emitted)
                emitted = true
            }
            boundary = !emitted
        }
    }

    static func isWordChar(_ c: Unicode.Scalar) -> Bool {
        c.properties.isAlphabetic || c.properties.numericType != nil
    }

    var key: String { String(String.UnicodeScalarView(units)) }

    func wordEnd(_ i: Int) -> Bool { i == units.count - 1 || wordStart[i + 1] }

    /// Start indices of `q` in self. `aligned`: the match must start at a word start and end at a word end.
    func matches(_ q: Skeleton, aligned: Bool = true, from: Int = 0) -> [Int] {
        let n = units.count, m = q.units.count
        guard m > 0, m <= n, from <= n - m else { return [] }
        var out: [Int] = []
        var i = from
        while i <= n - m {
            if units[i] == q.units[0], !aligned || (wordStart[i] && wordEnd(i + m - 1)) {
                var ok = true
                for k in 1..<m where units[i + k] != q.units[k] { ok = false; break }
                if ok { out.append(i) }
            }
            i += 1
        }
        return out
    }
}

enum QuoteResult {
    case found(range: NSRange, selection: PDFSelection, rects: [CGRect], occurrences: Int)
    case notFound
    case ambiguous(count: Int)
}

/// Resolves a quote on one PDFKit page: `page.string` + skeleton + `page.selection(for: NSRange)`, per-line
/// segments merged (spike S2: never `findString` or `characterBounds`). Relocating to other pages is the
/// server's job (0005); readers fall back to the stored `rects`.
enum QuoteResolver {
    static func resolve(page: PDFPage, exact: String, prefix: String? = nil, suffix: String? = nil,
                        occurrence: Int? = nil) -> QuoteResult {
        guard let text = page.string, !text.isEmpty else { return .notFound }
        guard let loc = locate(text: text, exact: exact, prefix: prefix, suffix: suffix, occurrence: occurrence) else {
            return .notFound
        }
        let (start, end, count) = loc
        if count < 0 { return .ambiguous(count: -count) }
        let range = NSRange(location: start, length: end - start)
        guard let sel = page.selection(for: range) else { return .notFound }
        let rects = lineRects(sel, page: page)
        if rects.isEmpty { return .notFound }
        return .found(range: range, selection: sel, rects: rects, occurrences: count)
    }

    /// UTF-16 [start, end) of the quote in `text`; count = occurrences, or -count when ambiguous.
    /// Quotes with "…" match head then tail, in order; the range covers the whole passage.
    static func locate(text: String, exact: String, prefix: String?, suffix: String?, occurrence: Int? = nil) -> (Int, Int, Int)? {
        let sk = Skeleton(text)
        let parts = exact.replacingOccurrences(of: "...", with: "…").components(separatedBy: "…")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !Skeleton($0).units.isEmpty }
        guard let headText = parts.first else { return nil }
        let head = Skeleton(headText)
        let tail = parts.count > 1 ? Skeleton(parts.last!) : nil

        // Strict (word-aligned) first, then the space-insensitive fallback (PDFKit drops spaces on some books).
        for aligned in [true, false] {
            var spans: [(Int, Int)] = []   // unit index [start, end]
            for i in sk.matches(head, aligned: aligned) {
                if let tail {
                    guard let j = sk.matches(tail, aligned: aligned, from: i + head.units.count).first else { continue }
                    spans.append((i, j + tail.units.count - 1))
                } else {
                    spans.append((i, i + head.units.count - 1))
                }
            }
            if spans.isEmpty { continue }
            let total = spans.count
            var pick = spans
            if pick.count > 1, let occ = occurrence, occ >= 1, occ <= pick.count {
                pick = [pick[occ - 1]]
            } else if pick.count > 1 {
                let pre = prefix.map { Skeleton($0).units } ?? []
                let suf = suffix.map { Skeleton($0).units } ?? []
                // Compare the nearest units of prefix/suffix (they may be cut mid-word at 32 chars).
                let preTail = Array(pre.suffix(24)), sufHead = Array(suf.prefix(24))
                pick = pick.filter { (s, e) in
                    let preOK = preTail.isEmpty || (s >= preTail.count && Array(sk.units[(s - preTail.count)..<s]) == preTail)
                    let sufOK = sufHead.isEmpty || (e + 1 + sufHead.count <= sk.units.count
                                                    && Array(sk.units[(e + 1)..<(e + 1 + sufHead.count)]) == sufHead)
                    return preOK && sufOK
                }
                if pick.count != 1 { return (0, 0, -max(pick.count, 2)) }
            }
            let (s, e) = pick[0]
            return (sk.srcStart[s], sk.srcEnd[e], total)
        }
        return nil
    }

    /// One page-space rect per visual line (PDFKit can split a line into segments; merge them, S2 #3).
    static func lineRects(_ sel: PDFSelection, page: PDFPage) -> [CGRect] {
        var out: [CGRect] = []
        for line in sel.selectionsByLine() {
            let r = line.bounds(for: page)
            if r.isEmpty || r.width < 0.5 { continue }
            if let k = out.firstIndex(where: { abs($0.midY - r.midY) < min($0.height, r.height) / 2 }) {
                out[k] = out[k].union(r)
            } else {
                out.append(r)
            }
        }
        return out.sorted { $0.maxY > $1.maxY }  // top line first (page space is y-up)
    }

    /// Page space -> display page space (S2): CropBox-relative, rotation applied, top-left origin, pt.
    static func toDisplay(_ r: CGRect, on page: PDFPage) -> CGRect {
        let crop = page.bounds(for: .cropBox)
        let h = page.rotation % 180 == 0 ? crop.height : crop.width
        let t = page.transform(for: .cropBox)
        let pts = [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.minY),
                   CGPoint(x: r.minX, y: r.maxY), CGPoint(x: r.maxX, y: r.maxY)]
            .map { $0.applying(t) }
            .map { CGPoint(x: $0.x, y: h - $0.y) }
        let xs = pts.map(\.x), ys = pts.map(\.y)
        return CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
    }

    /// Display page space -> page space (inverse of `toDisplay`).
    static func fromDisplay(_ r: CGRect, on page: PDFPage) -> CGRect {
        let pts = [CGPoint(x: r.minX, y: r.minY), CGPoint(x: r.maxX, y: r.maxY)].map { pdfPoint(fromDisplay: $0, on: page) }
        return CGRect(x: min(pts[0].x, pts[1].x), y: min(pts[0].y, pts[1].y),
                      width: abs(pts[0].x - pts[1].x), height: abs(pts[0].y - pts[1].y))
    }

    /// `[[x0, y0, x1, y1]]` in display space (the `rects` field of an anchor, 0005).
    static func rectsJSON(_ rects: [CGRect], on page: PDFPage) -> [[Double]] {
        rects.map { toDisplay($0, on: page) }.map { r in
            [r.minX, r.minY, r.maxX, r.maxY].map { (Double($0) * 100).rounded() / 100 }
        }
    }

    static func rects(fromJSON a: Any?, on page: PDFPage) -> [CGRect] {
        guard let arr = a as? [[Any]] else { return [] }
        return arr.compactMap { v -> CGRect? in
            let d = v.compactMap { ($0 as? NSNumber)?.doubleValue }
            guard d.count == 4 else { return nil }
            return fromDisplay(CGRect(x: d[0], y: d[1], width: d[2] - d[0], height: d[3] - d[1]), on: page)
        }
    }
}

/// A quote anchor (0005) built from a reader selection: `{page, quote, prefix, suffix, rects}`.
struct QuoteAnchor {
    var source: String
    var page: Int              // 1-based physical page
    var quote: String
    var prefix: String
    var suffix: String
    var rects: [[Double]]

    static let contextLength = 32

    /// Builds the anchor for the part of `sel` on `page`. The quote is the page text of the selection with
    /// whitespace collapsed; prefix/suffix are up to 32 characters around it.
    static func from(selection sel: PDFSelection, page: PDFPage, pageIndex: Int, source: String) -> QuoteAnchor? {
        guard let text = page.string else { return nil }
        let ns = text as NSString
        var range = NSRange(location: NSNotFound, length: 0)
        let n = sel.numberOfTextRanges(on: page)
        if n > 0 {
            let first = sel.range(at: 0, on: page)
            let last = sel.range(at: n - 1, on: page)
            if first.location != NSNotFound && last.location != NSNotFound {
                range = NSRange(location: first.location, length: NSMaxRange(last) - first.location)
            }
        }
        if range.location == NSNotFound || NSMaxRange(range) > ns.length {
            guard let s = sel.string, !s.isEmpty else { return nil }
            range = ns.range(of: s)
            if range.location == NSNotFound { return nil }
        }
        let quote = collapse(ns.substring(with: range))
        guard !quote.isEmpty else { return nil }
        let preStart = max(0, range.location - contextLength)
        let prefix = collapse(ns.substring(with: NSRange(location: preStart, length: range.location - preStart)), trim: false)
        let sufEnd = min(ns.length, NSMaxRange(range) + contextLength)
        let suffix = collapse(ns.substring(with: NSRange(location: NSMaxRange(range), length: sufEnd - NSMaxRange(range))), trim: false)
        let pageSel = page.selection(for: range) ?? sel
        let rects = QuoteResolver.rectsJSON(QuoteResolver.lineRects(pageSel, page: page), on: page)
        return QuoteAnchor(source: source, page: pageIndex + 1, quote: quote, prefix: prefix, suffix: suffix, rects: rects)
    }

    static func collapse(_ s: String, trim: Bool = true) -> String {
        let c = s.replacingOccurrences(of: "\u{00AD}", with: "")
            .replacingOccurrences(of: "-\n", with: "")
            .components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
        if trim { return c }
        // keep one leading/trailing space as a word boundary hint
        let lead = s.first.map { $0.isWhitespace } == true ? " " : ""
        let trail = s.last.map { $0.isWhitespace } == true ? " " : ""
        return lead + c + trail
    }

    /// The `anchor` object of an annotation record (11-mvp-contracts §Annotations).
    var json: [String: Any] {
        ["page": page, "quote": quote, "prefix": prefix, "suffix": suffix, "rects": rects]
    }

    /// The quote card sent to the chat (`ask_tutor`, `chat_send.quotes`).
    var quoteJSON: [String: Any] {
        ["source": source, "page": page, "quote": quote, "prefix": prefix, "suffix": suffix]
    }
}

/// Display space (top-left origin) -> PDF page space, for PDFView APIs.
func pdfPoint(fromDisplay p: CGPoint, on page: PDFPage) -> CGPoint {
    let crop = page.bounds(for: .cropBox)
    let h = page.rotation % 180 == 0 ? crop.height : crop.width
    let t = page.transform(for: .cropBox).inverted()
    return CGPoint(x: p.x, y: h - p.y).applying(t)
}

/// Display size of a page in points: effective CropBox, rotation applied (spikes/s2-pdf-parity).
func displaySize(of page: PDFPage) -> CGSize {
    let crop = page.bounds(for: .cropBox)
    return page.rotation % 180 == 0 ? crop.size : CGSize(width: crop.height, height: crop.width)
}
