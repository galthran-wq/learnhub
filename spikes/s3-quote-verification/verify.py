"""Server-side quote verification for AI anchors (decision 0005, spike S3).

verify_quote(doc, quote, page_hint, occurrence=None) -> dict
  status          ok | corrected | ambiguous | not_found
  page            1-based page of the match (None if refused)
  occurrence      1-based index of the match among matches on that page
  start, end      char offsets into that page's canonical text (DocText.pages[i].raw)
  rects           [[x0, y0, x1, y1], ...] PDF points, origin top-left, one per line
  corrected_from  the page_hint, when the match is on another page
  continued       for a quote that crosses a page break: {page, start, end, rects}
  method          which step matched
  reason          human-readable explanation (always set)

Principle: never guess. Every accepted match is a word-boundary-aligned
occurrence of the whole quote under normalization; when more than one place
qualifies and nothing disambiguates it, we refuse (ambiguous).

Matching key ("skeleton"): NFKC + casefold, alphanumerics only (see extract.py),
so whitespace, line breaks, quotes, dashes, soft hyphens, hyphenated line breaks
and ligatures all compare equal. Short quotes, which a skeleton match would
make too permissive, must also match punctuation exactly ("strict key").

Steps (first that yields a decision wins):
  1. hinted page                     -> ok / ambiguous
  2. pages hint +-3                  -> corrected / ambiguous
  3. whole document                  -> corrected / ambiguous
  4. ellipsis: head ... tail in order within a window, same page order as above
  5. page-break crossing: head = tail of page p, rest = start of page p+1
  otherwise not_found.

CLI: python -I verify.py book.pdf PAGE "quote" [occurrence]
"""
import os
import re
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract import HOLE, DocText, norm_chars, rects_for  # noqa: E402

NEARBY = 3
MIN_SKEL = 4             # below this we never try
STRICT_BELOW = 16        # skeleton shorter than this -> punctuation must match too
MIN_OFFPAGE_SKEL = 20    # to accept a match NOT on the hinted page ...
MIN_OFFPAGE_WORDS = 4    # ... the quote must be at least this specific
ELLIPSIS_PART_MIN = 8    # each part of "head ... tail" (skeleton chars)
ELLIPSIS_PART_WORDS = 2
ELLIPSIS_WINDOW = 1500   # max skeleton chars elided between consecutive parts
SPLIT_PART_MIN = 12      # page-break crossing: each side (skeleton chars)
SPLIT_PART_WORDS = 3
SPLIT_HEAD_WINDOW = 0.5  # continuation must start in the first half of page p+1

_ELLIPSIS = re.compile(r"\s*(?:\[\s*(?:\.\s*){3}\]|\[\s*…\s*\]|…|\.\s*\.\s*\.(?:\s*\.)*)\s*")
_WRAP = "\"'“”‘’«»„‚`"
_QUOTES = {ord(c): "'" for c in "‘’‚‛′`´"} | {ord(c): '"' for c in "“”„‟″«»"}
_DASHES = {ord(c): "-" for c in "‐‑‒–—―−﹣－⁃"}


# ---------------------------------------------------------------- quote side
class Q:
    """Skeleton of a piece of quote text with word-boundary flags."""

    def __init__(self, text):
        skel, wstart = [], []
        prev_sep = True
        for c in text:
            n = norm_chars(c)
            if not n:
                continue
            al = [x for x in n if x.isalnum() or x == HOLE]
            if not al or len(al) != len(n):
                for x in al:
                    skel.append(x); wstart.append(prev_sep); prev_sep = False
                prev_sep = True
                continue
            for x in al:
                skel.append(x); wstart.append(prev_sep); prev_sep = False
        self.text = text
        self.skel = "".join(skel)
        self.wstart = wstart
        self.words = sum(wstart)


def strict_key(text):
    """Punctuation-preserving key: NFKC, casefold, unified quotes/dashes,
    hyphenated line breaks rejoined, all whitespace removed."""
    t = unicodedata.normalize("NFKC", text.replace("­", "")).casefold()
    t = t.translate(_QUOTES).translate(_DASHES).replace("...", "…")
    t = re.sub(r"-\s*\n\s*", "", t)
    t = re.sub(r"\s+", "", t)
    # control / format / private-use chars (broken font encodings, e.g. MCS emits
    # \x00 \x01 \x8d for math operators) are invisible to an LLM's copy -> ignore
    t = "".join(c for c in t if unicodedata.category(c)[0] != "C" and c != HOLE)
    return t.strip(".,;:!?\"'()[]{}…-")


def clean_quote(quote):
    q = quote.strip()
    while len(q) >= 2 and q[0] in _WRAP and q[-1] in _WRAP:
        q = q[1:-1].strip()
    # leading / trailing ellipsis just means "excerpt"
    q = re.sub(r"^(?:\[\s*)?(?:…|\.\s*\.\s*\.)(?:\s*\])?\s*", "", q)
    q = re.sub(r"\s*(?:\[\s*)?(?:…|\.\s*\.\s*\.)(?:\s*\])?$", "", q)
    return q.strip()


# ---------------------------------------------------------------- doc side
def _page_matches(pt, qs, strict=None):
    """All word-aligned occurrences of skeleton qs on page pt: [(i, j)] skel offsets."""
    out = []
    n = len(qs)
    i = pt.skel.find(qs)
    while i != -1:
        j = i + n
        if pt.wstart[i] and pt.wend[j - 1]:
            if strict is None or strict_key(pt.raw[pt.skel_map[i]:pt.skel_map[j - 1] + 1]) == strict:
                out.append((i, j))
        i = pt.skel.find(qs, i + 1)
    return out


def _doc_pages_with(doc, qs, pages=None):
    """Pages (0-based) whose skeleton contains qs (cheap pre-filter over the whole doc)."""
    found = []
    i = doc.skel.find(qs)
    while i != -1:
        p, _ = doc.locate(i)
        if not found or found[-1] != p:
            found.append(p)
        # jump to next page
        nxt = doc.page_off[p + 1] if p + 1 < len(doc.page_off) else len(doc.skel)
        i = doc.skel.find(qs, max(i + 1, nxt))
    return found


def _span(doc, p, i, j):
    """skeleton span (i, j) on page p -> (raw start, raw end, rects)"""
    pt = doc.pages[p]
    a = pt.skel_map[i]
    b = pt.skel_map[j - 1] + 1
    return a, b, rects_for(pt, a, b)


def _result(status, reason, **kw):
    r = {"status": status, "page": None, "occurrence": None, "start": None, "end": None,
         "rects": [], "reason": reason}
    r.update(kw)
    return r


def _accept(doc, hint, p, i, j, occ, method, n_on_page):
    a, b, rects = _span(doc, p, i, j)
    r = _result("ok" if p == hint else "corrected",
                f"{method}: unique match" if n_on_page == 1 else f"{method}: occurrence {occ} of {n_on_page}",
                page=p + 1, occurrence=occ, start=a, end=b, rects=rects, method=method)
    if p != hint:
        r["corrected_from"] = hint + 1
    return r


def _decide(doc, hint, hits, occurrence, method):
    """hits: {page: [(i, j), ...]} non-empty. Apply the never-guess rules."""
    pages = sorted(hits)
    if len(pages) > 1:
        return _result("ambiguous", f"{method}: matches on pages {[p + 1 for p in pages][:10]}",
                       candidates=[{"page": p + 1, "count": len(hits[p])} for p in pages][:20])
    p = pages[0]
    ms = hits[p]
    if len(ms) == 1:
        if occurrence not in (None, 1):
            return _result("ambiguous", f"{method}: occurrence {occurrence} requested but page {p + 1} has 1 match")
        return _accept(doc, hint, p, *ms[0], 1, method, 1)
    if occurrence is None:
        return _result("ambiguous", f"{method}: {len(ms)} matches on page {p + 1}; pass occurrence",
                       candidates=[{"page": p + 1, "count": len(ms)}])
    if not 1 <= occurrence <= len(ms):
        return _result("ambiguous", f"{method}: occurrence {occurrence} out of range (page {p + 1} has {len(ms)})")
    return _accept(doc, hint, p, *ms[occurrence - 1], occurrence, method, len(ms))


def _search(doc, hint, find_on_page, prefilter, specific, occurrence, label):
    """Hinted page -> +-NEARBY -> whole document."""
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


# ---------------------------------------------------------------- steps
def _whole(doc, hint, q, occurrence):
    strict = strict_key(q.text) if len(q.skel) < STRICT_BELOW else None
    specific = len(q.skel) >= MIN_OFFPAGE_SKEL and q.words >= MIN_OFFPAGE_WORDS
    return _search(doc, hint,
                   lambda p: _page_matches(doc.pages[p], q.skel, strict),
                   lambda: _doc_pages_with(doc, q.skel),
                   specific, occurrence, "normalized")


def _chains(pt, parts):
    """Occurrences of parts[0] ... parts[-1] in order, each gap <= ELLIPSIS_WINDOW.
    For each head occurrence take the nearest following tail (shortest span)."""
    out = []
    for (i, j) in _page_matches(pt, parts[0].skel):
        end, ok = j, True
        for q in parts[1:]:
            nxt = [m for m in _page_matches(pt, q.skel) if end <= m[0] <= end + ELLIPSIS_WINDOW]
            if not nxt:
                ok = False
                break
            end = nxt[0][1]
        if ok:
            out.append((i, end))
    # two heads sharing the same tail are not two distinct passages for the user,
    # but we cannot tell which head was meant -> keep both (ambiguous)
    return out


def _ellipsis(doc, hint, text, occurrence):
    parts = [Q(t) for t in _ELLIPSIS.split(text) if t.strip()]
    if len(parts) < 2:
        return None
    if any(len(p.skel) < ELLIPSIS_PART_MIN or p.words < ELLIPSIS_PART_WORDS for p in parts):
        return _result("not_found", "ellipsis quote: a part is too short to anchor safely")
    specific = sum(len(p.skel) for p in parts) >= MIN_OFFPAGE_SKEL
    longest = max(parts, key=lambda p: len(p.skel))
    return _search(doc, hint,
                   lambda p: _chains(doc.pages[p], parts),
                   lambda: _doc_pages_with(doc, longest.skel),
                   specific, occurrence, "ellipsis")


def _page_break(doc, hint, q):
    """Quote = end of page p + start of page p+1 (running heads/footers in between)."""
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
            hm = _page_matches(doc.pages[p], head)
            if len(hm) != 1:
                continue
            nxt = doc.pages[p + 1]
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
    r = _result("ok" if p == hint else "corrected", "page-break: quote continues on next page",
                page=p + 1, occurrence=1, start=a, end=b, rects=rects, method="page-break",
                continued={"page": p + 2, "start": a2, "end": b2, "rects": rects2})
    if p != hint:
        r["corrected_from"] = hint + 1
    return r


def verify_quote(doc, quote, page_hint, occurrence=None):
    """doc: extract.DocText; page_hint: 1-based page number (may be wrong or None)."""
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



# ---------------------------------------------------------------- experimental fuzzy step
# OFF by default. Measured in run.py --fuzzy; see README for why it stays off.
FUZZY_MIN_WORDS = 8
FUZZY_MIN_RATIO = 0.85
FUZZY_MARGIN = 0.10


def _words(skel, wstart):
    out, cur = [], None
    for k, f in enumerate(wstart):
        if f:
            if cur is not None:
                out.append(cur)
            cur = [k, k + 1]
        else:
            cur[1] = k + 1
    if cur is not None:
        out.append(cur)
    return [(a, b, skel[a:b]) for a, b in out]


def _fuzzy(doc, hint, q):
    import difflib
    qw = _words(q.skel, q.wstart)
    if len(qw) < FUZZY_MIN_WORDS or not 0 <= hint < len(doc.pages):
        return None
    pt = doc.pages[hint]
    pw = _words(pt.skel, pt.wstart)
    qset = {w for _, _, w in qw}
    n = len(qw)
    scored = []
    for L in (n - 2, n - 1, n, n + 1, n + 2):
        if L < 1:
            continue
        for s in range(0, max(0, len(pw) - L + 1)):
            win = pw[s:s + L]
            if sum(w in qset for _, _, w in win) < 0.6 * n:
                continue
            r = difflib.SequenceMatcher(None, q.skel, "".join(w for _, _, w in win), autojunk=False).ratio()
            scored.append((r, win[0][0], win[-1][1]))
    if not scored:
        return None
    scored.sort(reverse=True)
    best = scored[0]
    if best[0] < FUZZY_MIN_RATIO:
        return None
    rival = [r for r, a, b in scored[1:] if b <= best[1] or a >= best[2]]  # non-overlapping
    if rival and rival[0] > best[0] - FUZZY_MARGIN:
        return _result("ambiguous", "fuzzy: two similar passages")
    r = _accept(doc, hint, hint, best[1], best[2], 1, "fuzzy", 1)
    r["status"] = "corrected"
    r["similarity"] = round(best[0], 3)
    r["reason"] = f"fuzzy: closest passage on the hinted page (similarity {best[0]:.2f}); quote text differs"
    return r


def verify_quote_fuzzy(doc, quote, page_hint, occurrence=None):
    r = verify_quote(doc, quote, page_hint, occurrence)
    if r["status"] == "not_found":
        hint = (page_hint - 1) if isinstance(page_hint, int) else -1
        f = _fuzzy(doc, hint, Q(clean_quote(quote or "")))
        if f:
            return f
    return r


if __name__ == "__main__":
    import json
    d = DocText(sys.argv[1])
    occ = int(sys.argv[4]) if len(sys.argv) > 4 else None
    print(json.dumps(verify_quote(d, sys.argv[3], int(sys.argv[2]), occ), indent=1))
