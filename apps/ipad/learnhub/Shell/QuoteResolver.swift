import Foundation
import PDFKit

/// Small Swift port of the S3 matching key ("skeleton"): every source scalar goes through
/// NFKC + lowercase and only letters/digits are kept, each mapped back to its UTF-16 range
/// in `page.string`. A match must start at a word start and end at a word end. Whitespace,
/// punctuation, dashes, quotes, soft hyphens and hyphenated line breaks all vanish, ligatures
/// expand (U+FB01 -> "fi"). Prefix/suffix (W3C TextQuoteSelector) only break ties.
/// Not ported from S3: the strict key for short quotes, nearby-page / whole-document search,
/// ellipsis and page-break quotes; those stay on the server (decision 0005).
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
            if s.value == 0x00AD { continue }  // soft hyphen: invisible, not a boundary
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

    func wordEnd(_ i: Int) -> Bool { i == units.count - 1 || wordStart[i + 1] }

    func matches(_ q: Skeleton) -> [Int] {
        let n = units.count, m = q.units.count
        guard m > 0, m <= n else { return [] }
        var out: [Int] = []
        var i = 0
        while i <= n - m {
            if units[i] == q.units[0], wordStart[i], wordEnd(i + m - 1) {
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

enum QuoteResolver {
    static func resolve(page: PDFPage, exact: String, prefix: String? = nil, suffix: String? = nil) -> QuoteResult {
        guard let text = page.string else { return .notFound }
        let sk = Skeleton(text)
        let q = Skeleton(exact)
        var hits = sk.matches(q)
        if hits.isEmpty { return .notFound }
        if hits.count > 1 {
            let pre = prefix.map { Skeleton($0).units } ?? []
            let suf = suffix.map { Skeleton($0).units } ?? []
            hits = hits.filter { i in
                let preOK = pre.isEmpty || (i >= pre.count && Array(sk.units[(i - pre.count)..<i]) == pre)
                let j = i + q.units.count
                let sufOK = suf.isEmpty || (j + suf.count <= sk.units.count && Array(sk.units[j..<(j + suf.count)]) == suf)
                return preOK && sufOK
            }
            if hits.count != 1 { return .ambiguous(count: max(hits.count, 2)) }
        }
        let i = hits[0]
        let start = sk.srcStart[i]
        let end = sk.srcEnd[i + q.units.count - 1]
        let range = NSRange(location: start, length: end - start)
        guard let sel = page.selection(for: range) else { return .notFound }
        return .found(range: range, selection: sel, rects: lineRects(sel, page: page), occurrences: sk.matches(q).count)
    }

    /// One page-space rect per visual line (PDFKit can split a line into segments; merge them, S2 #3).
    static func lineRects(_ sel: PDFSelection, page: PDFPage) -> [CGRect] {
        var out: [CGRect] = []
        for line in sel.selectionsByLine() {
            let r = line.bounds(for: page)
            if r.isEmpty { continue }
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
}
