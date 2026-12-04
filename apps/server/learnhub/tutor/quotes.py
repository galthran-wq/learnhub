"""Quote verification for AI anchors (decision 0005, spike S3), over the canonical PDFium page text (0021).

`verify_quote(doc, quote, page_hint, occurrence=None)` -> dict:
  status          ok | corrected | ambiguous | not_found
  page            1-based page of the match (None if refused)
  occurrence      1-based index among the matches on that page
  start, end      offsets into that page's canonical text (`sources/<id>/pages/NNNN.txt`)
  quote           the page's own text for the span (whitespace collapsed); what readers search for
  prefix, suffix  up to 32 chars of page text around the span
  rects           [[x0, y0, x1, y1], …] display space (CropBox-relative, rotation applied, top-left origin, pt),
                  one per line; empty when the PDF is not available
  corrected_from  the hinted page, when the match is elsewhere
  continued       a quote that crosses a page break: {page, start, end, rects}
  candidates      (ambiguous) [{page, count}]
  reason          always set

Never guess: an accepted match is a word-aligned occurrence of the whole quote under normalization; when several
places qualify and nothing disambiguates them, the result is `ambiguous`.

The matching key ("skeleton") is NFKC + casefold, letters and digits only, so whitespace, line breaks, quotes,
dashes, soft hyphens, hyphenated line breaks and ligatures compare equal. Quotes with a skeleton under 16 chars must
also match punctuation (the "strict key"). Word boundaries come from the text, plus font size and baseline changes
(footnote markers, sub/superscripts) when the PDF's geometry is available.

Steps: hinted page -> pages ±3 -> whole document (off the hinted page only for quotes of >= 20 chars and 4 words);
then `head … tail` ellipsis quotes; then quotes crossing a page break.
"""

from __future__ import annotations

import bisect
import re
import statistics
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass

NEARBY = 3
MIN_SKEL = 4
STRICT_BELOW = 16
MIN_OFFPAGE_SKEL = 20
MIN_OFFPAGE_WORDS = 4
ELLIPSIS_PART_MIN = 8
ELLIPSIS_PART_WORDS = 2
ELLIPSIS_WINDOW = 1500
SPLIT_PART_MIN = 12
SPLIT_PART_WORDS = 3
SPLIT_HEAD_WINDOW = 0.5
CONTEXT = 32

HOLE = "\ufdd0"  # an undecodable glyph: a word char that matches nothing

# Private-use glyphs: Linux Libertine (the SICP LaTeX edition) maps ligatures, small caps and old-style figures to
# the private-use area, so every engine extracts garbage for them ("The" -> U+E049 "e"). Table from spike S3.
PUA = {0xE049: "Th", 0xE03C: "tt", 0xE039: "ft", 0xE03A: "ck", 0xE03B: "ch", 0xE048: "Qu"}
PUA.update({0xE051 + i: chr(ord("a") + i) for i in range(26)})  # small caps
PUA.update({0xE118 + i: str(i) for i in range(10)})  # old-style figures

_ROMAN_OR_DIGITS = re.compile(r"^\s*(\d{1,4}|[ivxlcdm]{1,7})\s*$", re.I)
_ELLIPSIS = re.compile(r"\s*(?:\[\s*(?:\.\s*){3}\]|\[\s*…\s*\]|…|\.\s*\.\s*\.(?:\s*\.)*)\s*")
_WRAP = "\"'“”‘’«»„‚`"
_QUOTES = {ord(c): "'" for c in "‘’‚‛′`´"} | {ord(c): '"' for c in "“”„‟″«»"}
_DASHES = {ord(c): "-" for c in "‐‑‒–—―−﹣－⁃"}


def decode_pua(c: str) -> str:
    o = ord(c)
    if 0xE000 <= o <= 0xF8FF or c == "\ufffd":
        return PUA.get(o, HOLE)
    return c


def display_text(t: str) -> str:
    """Page text as shown to the model: known private-use glyphs decoded."""
    if not any(0xE000 <= ord(c) <= 0xF8FF for c in t):
        return t
    return "".join(decode_pua(c) if 0xE000 <= ord(c) <= 0xF8FF else c for c in t)


def norm_chars(c: str) -> str:
    if c == "\u00ad":
        return ""
    if c == HOLE:
        return HOLE
    return unicodedata.normalize("NFKC", c).casefold()


# ---------------------------------------------------------------------------------------------------------- pages
@dataclass
class Geometry:
    """Per canonical-text char: its display-space box (or None) and whether a font/baseline change starts there."""

    boxes: list[tuple[float, float, float, float] | None]
    breaks: set[int]


class PageText:
    __slots__ = ("pno", "raw", "boxes", "skel", "skel_map", "wstart", "wend", "has_geom")

    def __init__(self, pno: int, raw: str, geom: Geometry | None = None):
        self.pno = pno
        self.raw = raw
        self.has_geom = geom is not None
        self.boxes = geom.boxes if geom else [None] * len(raw)
        breaks = geom.breaks if geom else set()
        # lines of the canonical text
        lines, start = [], 0
        for i, c in enumerate(raw):
            if c == "\n":
                if i > start:
                    lines.append((start, i))
                start = i + 1
        if start < len(raw):
            lines.append((start, len(raw)))
        # stray page numbers: digit/roman-only lines among the first or last two lines
        drop: set[int] = set()
        for a, b in lines[:2] + lines[-2:]:
            if _ROMAN_OR_DIGITS.match(raw[a:b]):
                drop.update(range(a, b))
        skel, smap, wstart = [], [], []
        prev_sep = True
        for i, c in enumerate(raw):
            if i in breaks:
                prev_sep = True
            if i in drop:
                prev_sep = True
                continue
            for d in decode_pua(c):
                n = norm_chars(d)
                if not n:
                    continue
                alnum = [x for x in n if x.isalnum() or x == HOLE]
                if not alnum or len(alnum) != len(n):
                    for x in alnum:
                        skel.append(x)
                        smap.append(i)
                        wstart.append(prev_sep)
                        prev_sep = False
                    prev_sep = True
                    continue
                for x in alnum:
                    skel.append(x)
                    smap.append(i)
                    wstart.append(prev_sep)
                    prev_sep = False
        self.skel = "".join(skel)
        self.skel_map = smap
        self.wstart = wstart
        self.wend = [wstart[k + 1] for k in range(len(wstart) - 1)] + ([True] if wstart else [])


class DocText:
    """All pages of a source plus one skeleton for whole-document search. Geometry is loaded per page on demand."""

    def __init__(self, texts: list[str], geometry: Callable[[int], Geometry | None] | None = None):
        self._geometry = geometry
        self.pages = [PageText(i, t) for i, t in enumerate(texts)]
        parts, self.page_off, off = [], [], 0
        for pt in self.pages:
            self.page_off.append(off)
            parts.append(pt.skel)
            parts.append("\x00")  # a whole-document match can never cross pages
            off += len(pt.skel) + 1
        self.skel = "".join(parts)

    def page(self, p: int) -> PageText:
        """Page p (0-based), upgraded with geometry (boxes, font-change boundaries) when the PDF is available."""
        pt = self.pages[p]
        if not pt.has_geom and self._geometry is not None:
            try:
                g = self._geometry(p)
            except Exception:
                g = None
            if g is not None and len(g.boxes) == len(pt.raw):
                pt = self.pages[p] = PageText(p, pt.raw, g)
            else:
                pt.has_geom = True  # don't retry
        return pt

    def locate(self, doc_off: int) -> tuple[int, int]:
        p = bisect.bisect_right(self.page_off, doc_off) - 1
        return p, doc_off - self.page_off[p]


def rects_for(pt: PageText, a: int, b: int) -> list[list[float]]:
    """One rect per visual line: x = the full extent; y = the median top/bottom (a tall glyph doesn't bleed).

    Lines are found from the geometry (the canonical text can join two visual lines): a char starts a new line when
    it doesn't overlap the previous char vertically, or when it moves back to the left."""
    groups: list[list] = []
    last = None
    for i in range(a, b):
        bx = pt.boxes[i]
        if bx is None or pt.raw[i].isspace():
            continue
        if last is not None and bx[1] < last[3] and last[1] < bx[3] and bx[0] >= last[0] - 2:
            groups[-1].append(bx)
        else:
            groups.append([bx])
        last = bx
    # math (fractions, exponents) can move left within a line: merge neighbours that share most of their height
    merged: list[list] = []
    for g in groups:
        if merged:
            p = merged[-1]
            pt0, pb0 = statistics.median(x[1] for x in p), statistics.median(x[3] for x in p)
            gt0, gb0 = statistics.median(x[1] for x in g), statistics.median(x[3] for x in g)
            if min(pb0, gb0) - max(pt0, gt0) >= 0.5 * min(pb0 - pt0, gb0 - gt0) > 0:
                p.extend(g)
                continue
        merged.append(g)
    groups = merged
    out = []
    for bs in groups:
        out.append(
            [
                round(min(x[0] for x in bs), 2),
                round(statistics.median(x[1] for x in bs), 2),
                round(max(x[2] for x in bs), 2),
                round(statistics.median(x[3] for x in bs), 2),
            ]
        )
    return out


# ---------------------------------------------------------------------------------------------------------- quotes
class Q:
    """Skeleton of a piece of quote text, with word-start flags."""

    def __init__(self, text: str):
        skel, wstart = [], []
        prev_sep = True
        for c in text:
            n = norm_chars(c)
            if not n:
                continue
            al = [x for x in n if x.isalnum() or x == HOLE]
            if not al or len(al) != len(n):
                for x in al:
                    skel.append(x)
                    wstart.append(prev_sep)
                    prev_sep = False
                prev_sep = True
                continue
            for x in al:
                skel.append(x)
                wstart.append(prev_sep)
                prev_sep = False
        self.text = text
        self.skel = "".join(skel)
        self.wstart = wstart
        self.words = sum(wstart)


def strict_key(text: str) -> str:
    """Punctuation-preserving key: NFKC, casefold, unified quotes and dashes, line-break hyphens rejoined,
    whitespace and invisible chars removed."""
    t = unicodedata.normalize("NFKC", text.replace("\u00ad", "")).casefold()
    t = t.translate(_QUOTES).translate(_DASHES).replace("...", "…")
    t = re.sub(r"-\s*\n\s*", "", t)
    t = re.sub(r"\s+", "", t)
    t = "".join(c for c in t if unicodedata.category(c)[0] != "C" and c != HOLE)
    return t.strip(".,;:!?\"'()[]{}…-")


def clean_quote(quote: str) -> str:
    q = quote.strip()
    while len(q) >= 2 and q[0] in _WRAP and q[-1] in _WRAP:
        q = q[1:-1].strip()
    q = re.sub(r"^(?:\[\s*)?(?:…|\.\s*\.\s*\.)(?:\s*\])?\s*", "", q)
    q = re.sub(r"\s*(?:\[\s*)?(?:…|\.\s*\.\s*\.)(?:\s*\])?$", "", q)
    return q.strip()


# ---------------------------------------------------------------------------------------------------------- matching
def _page_matches(pt: PageText, qs: str, strict: str | None = None) -> list[tuple[int, int]]:
    out = []
    n = len(qs)
    i = pt.skel.find(qs)
    while i != -1:
        j = i + n
        if pt.wstart[i] and pt.wend[j - 1]:
            span = display_text(pt.raw[pt.skel_map[i] : pt.skel_map[j - 1] + 1])
            if strict is None or strict_key(span) == strict:
                out.append((i, j))
        i = pt.skel.find(qs, i + 1)
    return out


def _doc_pages_with(doc: DocText, qs: str) -> list[int]:
    found: list[int] = []
    i = doc.skel.find(qs)
    while i != -1:
        p, _ = doc.locate(i)
        if not found or found[-1] != p:
            found.append(p)
        nxt = doc.page_off[p + 1] if p + 1 < len(doc.page_off) else len(doc.skel)
        i = doc.skel.find(qs, max(i + 1, nxt))
    return found


def _span(doc: DocText, p: int, i: int, j: int):
    pt = doc.pages[p]
    a = pt.skel_map[i]
    b = pt.skel_map[j - 1] + 1
    return a, b, rects_for(pt, a, b)


def _context(pt: PageText, a: int, b: int) -> dict:
    return {
        "quote": " ".join(display_text(pt.raw[a:b]).split()),
        "prefix": " ".join(display_text(pt.raw[max(0, a - CONTEXT) : a]).split()),
        "suffix": " ".join(display_text(pt.raw[b : b + CONTEXT]).split()),
    }


def _result(status: str, reason: str, **kw) -> dict:
    r = {"status": status, "page": None, "occurrence": None, "start": None, "end": None, "rects": [], "reason": reason}
    r.update(kw)
    return r


def _accept(doc: DocText, hint: int, p: int, i: int, j: int, occ: int, method: str, n_on_page: int) -> dict:
    a, b, rects = _span(doc, p, i, j)
    reason = f"{method}: unique match" if n_on_page == 1 else f"{method}: occurrence {occ} of {n_on_page}"
    r = _result("ok" if p == hint else "corrected", reason, page=p + 1, occurrence=occ, start=a, end=b, rects=rects)
    r.update(_context(doc.pages[p], a, b))
    if p != hint:
        r["corrected_from"] = hint + 1 if hint >= 0 else None
    return r


def _decide(doc: DocText, hint: int, hits: dict, occurrence: int | None, method: str) -> dict:
    pages = sorted(hits)
    if len(pages) > 1:
        return _result(
            "ambiguous",
            f"{method}: matches on pages {[p + 1 for p in pages][:10]}",
            candidates=[{"page": p + 1, "count": len(hits[p])} for p in pages][:20],
        )
    p = pages[0]
    ms = hits[p]
    if len(ms) == 1:
        if occurrence not in (None, 1):
            return _result("ambiguous", f"{method}: occurrence {occurrence} requested but page {p + 1} has 1 match")
        return _accept(doc, hint, p, *ms[0], 1, method, 1)
    if occurrence is None:
        return _result(
            "ambiguous",
            f"{method}: {len(ms)} matches on page {p + 1}; pass occurrence",
            candidates=[{"page": p + 1, "count": len(ms)}],
        )
    if not 1 <= occurrence <= len(ms):
        return _result("ambiguous", f"{method}: occurrence {occurrence} out of range (page {p + 1} has {len(ms)})")
    return _accept(doc, hint, p, *ms[occurrence - 1], occurrence, method, len(ms))


def _search(doc, hint, find_on_page, prefilter, specific, occurrence, label):
    npages = len(doc.pages)
    if 0 <= hint < npages:
        ms = find_on_page(hint)
        if ms:
            return _decide(doc, hint, {hint: ms}, occurrence, f"{label}/page")
    if not specific:
        return None
    near = [p for p in range(hint - NEARBY, hint + NEARBY + 1) if 0 <= p < npages and p != hint]
    hits = {p: ms for p in near if (ms := find_on_page(p))}
    if hits:
        return _decide(doc, hint, hits, None if len(hits) > 1 else occurrence, f"{label}/nearby")
    hits = {p: ms for p in prefilter() if p not in near and p != hint and (ms := find_on_page(p))}
    if hits:
        return _decide(doc, hint, hits, None if len(hits) > 1 else occurrence, f"{label}/document")
    return None


def _whole(doc, hint, q, occurrence):
    strict = strict_key(q.text) if len(q.skel) < STRICT_BELOW else None
    specific = len(q.skel) >= MIN_OFFPAGE_SKEL and q.words >= MIN_OFFPAGE_WORDS
    return _search(
        doc,
        hint,
        lambda p: _page_matches(doc.page(p), q.skel, strict),
        lambda: _doc_pages_with(doc, q.skel),
        specific,
        occurrence,
        "normalized",
    )


def _chains(pt, parts):
    out = []
    for i, j in _page_matches(pt, parts[0].skel):
        end, ok = j, True
        for q in parts[1:]:
            nxt = [m for m in _page_matches(pt, q.skel) if end <= m[0] <= end + ELLIPSIS_WINDOW]
            if not nxt:
                ok = False
                break
            end = nxt[0][1]
        if ok:
            out.append((i, end))
    return out


def _ellipsis(doc, hint, text, occurrence):
    parts = [Q(t) for t in _ELLIPSIS.split(text) if t.strip()]
    if len(parts) < 2:
        return None
    if any(len(p.skel) < ELLIPSIS_PART_MIN or p.words < ELLIPSIS_PART_WORDS for p in parts):
        return _result("not_found", "ellipsis quote: a part is too short to anchor safely")
    specific = sum(len(p.skel) for p in parts) >= MIN_OFFPAGE_SKEL
    longest = max(parts, key=lambda p: len(p.skel))
    return _search(
        doc,
        hint,
        lambda p: _chains(doc.page(p), parts),
        lambda: _doc_pages_with(doc, longest.skel),
        specific,
        occurrence,
        "ellipsis",
    )


def _page_break(doc, hint, q):
    npages = len(doc.pages)
    cands = [p for p in range(hint - NEARBY - 1, hint + NEARBY + 1) if 0 <= p < npages - 1]
    found = []
    for k in range(1, len(q.skel)):
        if not q.wstart[k]:
            continue
        head, tail = q.skel[:k], q.skel[k:]
        hw, tw = sum(q.wstart[:k]), sum(q.wstart[k:])
        if len(head) < SPLIT_PART_MIN or len(tail) < SPLIT_PART_MIN or hw < SPLIT_PART_WORDS or tw < SPLIT_PART_WORDS:
            continue
        for p in cands:
            if head not in doc.pages[p].skel:
                continue
            hm = _page_matches(doc.page(p), head)
            if len(hm) != 1:
                continue
            nxt = doc.page(p + 1)
            tm = [m for m in _page_matches(nxt, tail) if m[0] <= SPLIT_HEAD_WINDOW * len(nxt.skel)]
            if len(tm) != 1:
                continue
            found.append((p, hm[0], tm[0]))
    if not found:
        return None
    if len(found) > 1:
        return _result("ambiguous", f"page-break: {len(found)} possible splits")
    p, (i, j), (i2, j2) = found[0]
    a, b, rects = _span(doc, p, i, j)
    a2, b2, rects2 = _span(doc, p + 1, i2, j2)
    r = _result(
        "ok" if p == hint else "corrected",
        "page-break: the quote continues on the next page",
        page=p + 1,
        occurrence=1,
        start=a,
        end=b,
        rects=rects,
        continued={"page": p + 2, "start": a2, "end": b2, "rects": rects2},
    )
    ctx = _context(doc.pages[p], a, b)
    ctx2 = _context(doc.pages[p + 1], a2, b2)
    r.update(quote=ctx["quote"] + " " + ctx2["quote"], prefix=ctx["prefix"], suffix=ctx2["suffix"])
    if p != hint:
        r["corrected_from"] = hint + 1 if hint >= 0 else None
    return r


def verify_quote(doc: DocText, quote: str, page_hint: int | None, occurrence: int | None = None) -> dict:
    """page_hint: 1-based physical page (may be wrong or None)."""
    hint = (page_hint - 1) if isinstance(page_hint, int) else -1
    text = clean_quote(quote or "")
    q = Q(text)
    if len(q.skel) < MIN_SKEL:
        return _result("not_found", "quote too short to anchor")
    r = _whole(doc, hint, q, occurrence)
    if r:
        return r
    r = _ellipsis(doc, hint, text, occurrence)
    if r:
        return r
    if len(q.skel) >= 2 * SPLIT_PART_MIN:
        r = _page_break(doc, hint, q)
        if r:
            return r
    return _result("not_found", "no normalized match on the hinted page, nearby pages or the document")
