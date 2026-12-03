"""Per-page canonical text with a char -> bbox map (PyMuPDF rawdict).

For every page we keep:
  raw      : the page text in PyMuPDF reading order (blocks -> lines -> chars),
             lines joined with "\n", blocks separated by "\n\n". This is what an
             LLM would be shown (`pages/NNNN.txt` in the spec).
  boxes    : for each char of `raw`, its bbox (x0, y0, x1, y1) in PDF points,
             origin top-left, or None for the synthetic newlines.
  line_of  : for each char of `raw`, a line id (used to merge rects per line).
  skel     : the matching key: NFKC + casefold, ONLY alphanumeric characters.
             Whitespace, punctuation, quotes, dashes, soft hyphens and
             hyphenated line breaks all disappear, so engine drift in those
             does not matter.
  skel_map : skel index -> raw index.
  wstart / wend : per skel char, True if a word starts / ends there (a non
             alphanumeric raw char, or a page edge, separates it from its
             neighbour). Matches must start at a word start and end at a word
             end, so "the set" never matches inside "the settings".

Stray page numbers: a line consisting only of digits / roman numerals among the
first or last two lines of a page is dropped from `skel` (running page numbers).

Usage: python -I extract.py book.pdf PAGE   (prints raw + skeleton for one page)
"""
import re
import sys
import unicodedata

import pymupdf

_ROMAN_OR_DIGITS = re.compile(r"^\s*(\d{1,4}|[ivxlcdm]{1,7})\s*$", re.I)

# Private-use-area glyphs. Some fonts map ligatures / small caps / old-style
# figures to PUA code points in the ToUnicode CMap, so every engine (PyMuPDF,
# pdftotext, pdf.js, PDFKit) extracts garbage for them. Linux Libertine (used by
# the SICP LaTeX edition) does this for "Th", "tt", "ft", ... -- e.g. "The" comes
# out as "\ue049e". Table established by inspecting SICP (gcd(206, 40), years,
# "IBM 704"); a production version should read glyph names from the embedded
# font (e.g. "T_h", "t_t") instead of hard-coding.
_LIBERTINE_PUA = {0xE049: "Th", 0xE03C: "tt", 0xE039: "ft", 0xE03A: "ck", 0xE03B: "ch",
                  0xE048: "Qu"}
_LIBERTINE_PUA.update({0xE051 + i: chr(ord("a") + i) for i in range(26)})  # small caps
_LIBERTINE_PUA.update({0xE118 + i: str(i) for i in range(10)})             # old-style figures
PUA_TABLES = {"LinLibertine": _LIBERTINE_PUA, "LinBiolinum": _LIBERTINE_PUA}
HOLE = "\ufdd0"  # undecodable glyph (a Unicode noncharacter): a word char that matches nothing


def _decode_pua(c, font):
    o = ord(c)
    if not (0xE000 <= o <= 0xF8FF or c == "\ufffd"):
        return c
    for prefix, table in PUA_TABLES.items():
        if prefix in font and o in table:
            return table[o]
    return HOLE


def norm_chars(c):
    """NFKC + casefold of one source char (may expand: U+FB01 -> 'fi')."""
    if c == "\u00ad":  # soft hyphen
        return ""
    if c == HOLE:
        return HOLE
    return unicodedata.normalize("NFKC", c).casefold()


class PageText:
    __slots__ = ("pno", "raw", "boxes", "line_of", "horiz", "skel", "skel_map", "wstart", "wend")

    def __init__(self, pno):
        self.pno = pno


def extract_page(page):
    d = page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
    raw, boxes, line_of = [], [], []
    lines = []  # (start, end) raw index of each line
    horiz = []  # per line id: is the line horizontal?
    span_breaks = set()  # raw indices where a sub/superscript span starts or ends
    line_id = 0
    for block in d["blocks"]:
        if block.get("type", 0) != 0:
            continue
        if raw:
            raw.append("\n"); boxes.append(None); line_of.append(-1)
        for line in block["lines"]:
            # rotated text (figure labels, arXiv stamp): rects use the plain union
            horiz.append(abs(line.get("dir", (1, 0))[1]) < 0.1)
            start = len(raw)
            prev = None
            for span in line["spans"]:
                if prev is not None and span["chars"] and (
                        abs(span["size"] - prev["size"]) > 0.15 * max(prev["size"], 1)
                        or abs(span["origin"][1] - prev["origin"][1]) > 0.2 * max(prev["size"], 1)):
                    # footnote marker / exponent / subscript glued to a word ("identity11",
                    # "h_{t-1}"): allow a word boundary here. Boundaries only permit a match
                    # to start/end; they never block one.
                    span_breaks.add(len(raw))
                if span["chars"]:
                    prev = span
                for ch in span["chars"]:
                    for c in _decode_pua(ch["c"], span["font"]):
                        raw.append(c); boxes.append(tuple(ch["bbox"])); line_of.append(line_id)
            lines.append((start, len(raw)))
            raw.append("\n"); boxes.append(None); line_of.append(-1)
            line_id += 1
    raw_s = "".join(raw)

    # stray page numbers: digit/roman-only lines among the first/last two lines
    drop = set()
    for (a, b) in lines[:2] + lines[-2:]:
        if _ROMAN_OR_DIGITS.match(raw_s[a:b]):
            drop.update(range(a, b))

    skel, smap, wstart = [], [], []
    prev_sep = True
    for i, c in enumerate(raw_s):
        if i in span_breaks:
            prev_sep = True
        if i in drop:
            prev_sep = True
            continue
        n = norm_chars(c)
        if not n:  # soft hyphen: invisible, not a separator
            continue
        alnum = [x for x in n if x.isalnum() or x == HOLE]
        if not alnum or len(alnum) != len(n):
            # punctuation / whitespace / mixed expansion -> separator
            for x in alnum:
                skel.append(x); smap.append(i); wstart.append(prev_sep); prev_sep = False
            prev_sep = True
            continue
        for x in alnum:
            skel.append(x); smap.append(i); wstart.append(prev_sep); prev_sep = False
    wend = [wstart[k + 1] for k in range(len(wstart) - 1)] + ([True] if wstart else [])

    pt = PageText(page.number)
    pt.raw, pt.boxes, pt.line_of, pt.horiz = raw_s, boxes, line_of, horiz
    pt.skel, pt.skel_map, pt.wstart, pt.wend = "".join(skel), smap, wstart, wend
    return pt


class DocText:
    """All pages of a document, plus one concatenated skeleton for whole-document search."""

    def __init__(self, path):
        self.path = path
        self.doc = pymupdf.open(path)
        self.pages = [extract_page(p) for p in self.doc]
        parts, self.page_off = [], []
        off = 0
        for pt in self.pages:
            self.page_off.append(off)
            parts.append(pt.skel)
            parts.append("\x00")  # sentinel: a whole-doc match can never cross pages
            off += len(pt.skel) + 1
        self.skel = "".join(parts)

    def __len__(self):
        return len(self.pages)

    def locate(self, doc_off):
        """whole-doc skeleton offset -> (page index, page skeleton offset)"""
        import bisect
        p = bisect.bisect_right(self.page_off, doc_off) - 1
        return p, doc_off - self.page_off[p]


def rects_for(pt, raw_start, raw_end):
    """Merge char boxes of raw[raw_start:raw_end] into one rect per line.
    x: full extent; y: median top/bottom of the line's chars, so one tall glyph
    (radical sign, integral, big operator) does not make the highlight bleed
    into the neighbouring lines."""
    import statistics
    by_line = {}
    for i in range(raw_start, raw_end):
        b = pt.boxes[i]
        if b is None or pt.raw[i].isspace():
            continue
        by_line.setdefault(pt.line_of[i], []).append(b)
    out = []
    for lid, bs in by_line.items():
        if not pt.horiz[lid]:
            out.append([round(f(b[k] for b in bs), 2) for k, f in ((0, min), (1, min), (2, max), (3, max))])
            continue
        out.append([round(min(b[0] for b in bs), 2), round(statistics.median(b[1] for b in bs), 2),
                    round(max(b[2] for b in bs), 2), round(statistics.median(b[3] for b in bs), 2)])
    return out


if __name__ == "__main__":
    doc = pymupdf.open(sys.argv[1])
    pt = extract_page(doc[int(sys.argv[2]) - 1])
    print(pt.raw)
    print("----- skeleton -----")
    print(pt.skel)
