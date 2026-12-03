"""Pick sample pages and quotes from the canonical (PyMuPDF) text -> samples.json.

Quotes are stored normalized (norm.py), the way the server would store
`quote.exact`. Categories: sentence (crosses a line break), line, math,
ligature (word drawn with a ligature glyph), hyphen (word broken across lines),
word, column (synthetic two-column page). Only quotes unique on their page
(both normalized and space-free) are kept.

Run: .venv/bin/python -I select_samples.py [--books-dir ../../.data/books]
"""
import argparse
import json
import pathlib
import re
import sys

import pymupdf

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from norm import normalize  # noqa: E402

BOOKS = {
    "sicp": "https://github.com/sarabander/sicp-pdf/raw/master/sicp.pdf",
    "thinkpython": "https://greenteapress.com/thinkpython2/thinkpython2.pdf",
    "mcs": "https://courses.csail.mit.edu/6.042/spring18/mcs.pdf",
    "attention": "https://arxiv.org/pdf/1706.03762",
    "openstax-calc1": "https://assets.openstax.org/oscms-prodcms/media/documents/CalculusVolume1-OP.pdf",
}
PAGES_PER_BOOK = 8
MATH_CHARS = set("=+<>≤≥∑∫√πλαβγδθμσφω∈∀∃→⇒∞≠≈^·×÷′")
LIG_RE = re.compile("[\ufb00-\ufb06]")
# private-use / replacement chars: glyphs without a real Unicode mapping;
# an AI could never quote them, so they are excluded (but counted in compare.py)
BAD_RE = re.compile("[\ue000-\uf8ff\ufffd]")


def page_lines(page):
    """[(block_no, line_text)] in reading order from rawdict."""
    out = []
    d = page.get_text("rawdict", flags=pymupdf.TEXT_PRESERVE_LIGATURES)
    for b in d["blocks"]:
        for ln in b.get("lines", []):
            t = "".join(c["c"] for s in ln["spans"] for c in s["chars"])
            if t.strip():
                out.append((b["number"], t))
    return out


def unique(q, ntext, nstext):
    if len(q) < 3 or BAD_RE.search(q):
        return False
    return ntext.count(q) == 1 and nstext.count(q.replace(" ", "")) == 1


def pick_quotes(page, want=4, synthetic=False):
    lines = page_lines(page)
    full = "\n".join(t for _, t in lines)
    ntext, nstext = normalize(full), normalize(full, True)
    cands = []  # (priority, cat, raw)
    for i, (blk, t) in enumerate(lines):
        nxt = lines[i + 1] if i + 1 < len(lines) and lines[i + 1][0] == blk else None
        words = t.split()
        if LIG_RE.search(t):
            for k, w in enumerate(words):
                if LIG_RE.search(w):
                    cands.append((0, "ligature", " ".join(words[max(0, k - 1):k + 2])))
                    break
        if nxt and re.search(r"[A-Za-z]-$", t.rstrip()) and nxt[1].lstrip()[:1].islower():
            nw = nxt[1].split()
            cands.append((0, "hyphen", " ".join(words[-2:]) + "\n" + " ".join(nw[:2])))
        if sum(c in MATH_CHARS for c in t) >= 2 and len(t.strip()) >= 6:
            cands.append((1, "math", t.strip()[:70]))
        if nxt and len(words) >= 6:
            nw = nxt[1].split()
            if len(nw) >= 3:
                cands.append((2, "sentence", " ".join(words[2:]) + "\n" + " ".join(nw[:4])))
        if len(words) >= 5:
            cands.append((3, "line", t.strip()))
        long_words = [w for w in words if len(w) >= 9 and w.isalpha()]
        if long_words:
            cands.append((4, "word", long_words[0]))
    if synthetic:
        for m in re.finditer(r"P\d\d (left|right) column: \S+ \S+", full):
            cands.append((0, "column", m.group(0)))
    seen, picked = set(), []
    # one per category first (priority order), then fill
    cands.sort(key=lambda c: c[0])
    for rnd in (0, 1):
        for prio, cat, raw in cands:
            if len(picked) >= want:
                break
            q = normalize(raw)
            if q in seen or not unique(q, ntext, nstext):
                continue
            if rnd == 0 and any(p["cat"] == cat for p in picked):
                continue
            seen.add(q)
            picked.append({"cat": cat, "exact": q})
    return picked


def choose_pages(doc, n):
    total = doc.page_count
    if total <= n + 2:
        cand = list(range(total))
    else:
        lo, hi = int(total * 0.08), int(total * 0.92)
        step = (hi - lo) / n
        cand = [int(lo + step * k) for k in range(n)]
    pages = []
    for p in cand:
        # walk forward to a text-rich page
        for q in range(p, min(p + 15, total)):
            if q not in pages and len(doc[q].get_text().strip()) > 600:
                pages.append(q)
                break
    return pages[:n]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--books-dir", default=str(HERE.parent.parent / ".data" / "books"))
    args = ap.parse_args()
    samples = {"books": {}, "pages": []}
    for book, url in BOOKS.items():
        path = pathlib.Path(args.books_dir) / book / "book.pdf"
        doc = pymupdf.open(path)
        samples["books"][book] = {"url": url, "pages": doc.page_count}
        for p in choose_pages(doc, PAGES_PER_BOOK):
            samples["pages"].append({"book": book, "page": p,
                                     "quotes": pick_quotes(doc[p], 3)})
    doc = pymupdf.open(HERE / "synthetic" / "synthetic.pdf")
    samples["books"]["synthetic"] = {"url": None, "pages": doc.page_count,
                                     "path": "synthetic/synthetic.pdf"}
    for p in range(doc.page_count):
        samples["pages"].append({"book": "synthetic", "page": p,
                                 "quotes": pick_quotes(doc[p], 5, synthetic=True)})
    n = 0
    for pg in samples["pages"]:
        for q in pg["quotes"]:
            q["id"] = f"q{n:03d}"
            n += 1
    (HERE / "samples.json").write_text(json.dumps(samples, indent=1, ensure_ascii=False) + "\n")
    from collections import Counter
    print(len(samples["pages"]), "pages", n, "quotes",
          Counter(q["cat"] for pg in samples["pages"] for q in pg["quotes"]))


if __name__ == "__main__":
    main()
