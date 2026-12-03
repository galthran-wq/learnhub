"""Quote normalization used by the spike (Python reference).

Mirrored exactly in pdfjs/norm.mjs and swift/Sources/S2Parity/Norm.swift.
Per-codepoint, so every normalized char maps back to one source index:
  1. NFKC per code point (ligatures ﬁ -> fi, ² -> 2, full-width forms);
  2. fold typographic quotes and dashes/minus to ASCII ' " -;
  3. drop soft hyphen U+00AD and zero-width chars;
  4. a '-' followed by whitespace containing a line break and then a
     lowercase letter is removed together with that whitespace (rejoin
     hyphenated line breaks);
  5. collapse whitespace runs to one space, trim.
Level "nospace" additionally drops all spaces (engines disagree on spaces).
"""
import unicodedata

FOLD = {
    "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'", "\u2032": "'",
    "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u2033": '"',
    "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-",
    "\u2212": "-",
}
DROP = {"\u00ad", "\u200b", "\u200c", "\u200d", "\ufeff"}
LINEBREAKS = {"\n", "\r", "\u2028", "\u2029"}


def normalize_with_map(s, nospace=False):
    """Return (normalized string, list mapping each output char -> source index)."""
    out, idx = [], []
    n = len(s)
    i = 0
    pending_space = -1
    while i < n:
        ch = s[i]
        if ch == "-" or FOLD.get(ch) == "-":
            # hyphenated line break?
            j = i + 1
            saw_break = False
            while j < n and (s[j].isspace() or s[j] in DROP):
                saw_break = saw_break or s[j] in LINEBREAKS
                j += 1
            if saw_break and j < n and s[j].islower() and i > 0 and s[i - 1].isalpha():
                i = j
                continue
        if ch in DROP:
            i += 1
            continue
        if ch.isspace():
            if out and pending_space < 0:
                pending_space = i
            i += 1
            continue
        piece = FOLD.get(ch) or unicodedata.normalize("NFKC", ch)
        piece = "".join(FOLD.get(c, c) for c in piece)
        if pending_space >= 0:
            if not nospace:
                out.append(" ")
                idx.append(pending_space)
            pending_space = -1
        for c in piece:
            if c.isspace():
                continue
            out.append(c)
            idx.append(i)
        i += 1
    return "".join(out), idx


def normalize(s, nospace=False):
    return normalize_with_map(s, nospace)[0]
