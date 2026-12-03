// Port of ../../../norm.py (keep in sync). Works on UTF-16 offsets so results
// map straight to NSRange for PDFPage.selection(for:).
import Foundation

private let FOLD: [UInt32: String] = [
    0x2018: "'", 0x2019: "'", 0x201A: "'", 0x201B: "'", 0x2032: "'",
    0x201C: "\"", 0x201D: "\"", 0x201E: "\"", 0x2033: "\"",
    0x2010: "-", 0x2011: "-", 0x2012: "-", 0x2013: "-", 0x2014: "-",
    0x2212: "-",
]
private let DROP: Set<UInt32> = [0x00AD, 0x200B, 0x200C, 0x200D, 0xFEFF]
private let LINEBREAKS: Set<UInt32> = [0x0A, 0x0D, 0x2028, 0x2029]

private struct Scalar {
    let s: Unicode.Scalar
    let u16: Int  // UTF-16 offset in the source
}

private func scalars(_ str: String) -> [Scalar] {
    var out: [Scalar] = []
    var off = 0
    for s in str.unicodeScalars {
        out.append(Scalar(s: s, u16: off))
        off += s.utf16.count
    }
    return out
}

private func isSpace(_ s: Unicode.Scalar) -> Bool { s.properties.isWhitespace }
private func isAlpha(_ s: Unicode.Scalar) -> Bool { s.properties.isAlphabetic }
private func isLower(_ s: Unicode.Scalar) -> Bool { s.properties.isLowercase }

/// Returns normalized UTF-16 units and, per unit, the source UTF-16 offset.
func normalizeWithMap(_ str: String, nospace: Bool = false) -> ([UInt16], [Int]) {
    let sc = scalars(str)
    var out: [UInt16] = []
    var idx: [Int] = []
    var pendingSpace = -1
    var i = 0
    let n = sc.count
    while i < n {
        let ch = sc[i].s
        if ch == "-" || FOLD[ch.value] == "-" {
            var j = i + 1
            var sawBreak = false
            while j < n && (isSpace(sc[j].s) || DROP.contains(sc[j].s.value)) {
                if LINEBREAKS.contains(sc[j].s.value) { sawBreak = true }
                j += 1
            }
            if sawBreak && j < n && isLower(sc[j].s) && i > 0 && isAlpha(sc[i - 1].s) {
                i = j
                continue
            }
        }
        if DROP.contains(ch.value) { i += 1; continue }
        if isSpace(ch) {
            if !out.isEmpty && pendingSpace < 0 { pendingSpace = sc[i].u16 }
            i += 1
            continue
        }
        var piece = FOLD[ch.value] ?? String(ch).precomposedStringWithCompatibilityMapping
        piece = String(piece.unicodeScalars.map { FOLD[$0.value] ?? String($0) }.joined())
        if pendingSpace >= 0 {
            if !nospace { out.append(0x20); idx.append(pendingSpace) }
            pendingSpace = -1
        }
        for c in piece.unicodeScalars where !isSpace(c) {
            for u in String(c).utf16 { out.append(u); idx.append(sc[i].u16) }
        }
        i += 1
    }
    return (out, idx)
}

func normalize(_ s: String, nospace: Bool = false) -> String {
    String(utf16CodeUnits: normalizeWithMap(s, nospace: nospace).0, count: normalizeWithMap(s, nospace: nospace).0.count)
}

private func indexOf(_ hay: [UInt16], _ needle: [UInt16]) -> Int? {
    if needle.isEmpty || needle.count > hay.count { return nil }
    let first = needle[0]
    var i = 0
    let last = hay.count - needle.count
    while i <= last {
        if hay[i] == first {
            var ok = true
            for k in 1..<needle.count where hay[i + k] != needle[k] { ok = false; break }
            if ok { return i }
        }
        i += 1
    }
    return nil
}

/// Finds a normalized quote in the raw page string.
/// Returns (level, NSRange in UTF-16 of the source) or nil.
func findQuote(_ pageText: String, _ exact: String) -> (String, NSRange)? {
    let ns = pageText as NSString
    for level in ["collapsed", "nospace"] {
        let nospace = level == "nospace"
        let (hay, map) = normalizeWithMap(pageText, nospace: nospace)
        let needle = normalizeWithMap(exact, nospace: nospace).0
        if let at = indexOf(hay, needle) {
            let start = map[at]
            let lastSrc = map[at + needle.count - 1]
            let r = ns.rangeOfComposedCharacterSequence(at: lastSrc)
            return (level, NSRange(location: start, length: r.location + r.length - start))
        }
    }
    return nil
}
