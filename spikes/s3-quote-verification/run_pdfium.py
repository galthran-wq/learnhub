"""Re-run the S3 cases against the server's PDFium-based verifier (apps/server/learnhub/tutor/quotes.py), decision 0021.

Usage (from apps/server, so the server package and its venv are used):
  uv run python -I ../../spikes/s3-quote-verification/run_pdfium.py BOOKS_DIR cases.jsonl [cases_heldout.jsonl …]

Scoring as in run.py, with PDFium chars instead of PyMuPDF chars: T = the canonical-text letters and digits whose box
centre lies inside the ground-truth word boxes, R = those inside the returned rects; a highlight is correct when it
is on the right page and |T∩R| >= 0.8·|T| and >= 0.8·|R|. Refusing is safe; a highlight elsewhere is WRONG.
"""

import json
import os
import sys
import time
from collections import Counter, defaultdict

sys.path.insert(0, os.getcwd())
import pypdfium2 as pdfium  # noqa: E402

from learnhub.sources import extract  # noqa: E402
from learnhub.tutor.pdf import page_geometry  # noqa: E402
from learnhub.tutor.quotes import DocText, verify_quote  # noqa: E402


def load(books_dir, name):
    path = os.path.join(books_dir, name, "book.pdf")
    info = extract(path)
    doc = pdfium.PdfDocument(path)
    texts = info["texts"]
    geoms = {}

    def geom(p):
        if p not in geoms:
            geoms[p] = page_geometry(doc, p, texts[p])
        return geoms[p]

    return DocText(texts, geom), texts, geom


def chars_in(text, geom, rects, tol):
    out = set()
    for k, b in enumerate(geom.boxes):
        if b is None or not text[k].isalnum():
            continue
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        for r in rects:
            if r[0] - tol <= cx <= r[2] + tol and r[1] - tol <= cy <= r[3] + tol:
                out.add(k)
                break
    return out


def overlap(texts, geom, truth, page, rects):
    if truth is None or page != truth["page"]:
        return False
    g = geom(page - 1)
    t = chars_in(texts[page - 1], g, truth["boxes"], 1.0)
    r = chars_in(texts[page - 1], g, rects, 0.0)
    if not t or not r:
        return False
    i = len(t & r)
    return min(i / len(t), i / len(r)) >= 0.8


def judge(texts, geom, case, res):
    st, exp = res["status"], case["expect"]
    if st not in ("ok", "corrected"):
        if exp in ("refuse", "match_or_refuse") or (exp == "ambiguous" and st == "ambiguous"):
            return "correct"
        return "refused"
    if exp in ("refuse", "ambiguous"):
        return "WRONG"
    good = overlap(texts, geom, case["truth"], res["page"], res["rects"])
    if good and case.get("truth2"):
        c = res.get("continued")
        good = bool(c) and overlap(texts, geom, case["truth2"], c["page"], c["rects"])
    if good:
        return "correct"
    if case.get("truth2") and not res.get("continued") and res["page"] == case["truth"]["page"]:
        return "refused"  # head-only match of a page-break quote: not wrong, not complete
    return "WRONG"


def main():
    books_dir, files = sys.argv[1], sys.argv[2:]
    for f in files:
        cases = [json.loads(line) for line in open(f)]
        docs = {}
        tally, per_cat, bad, times = Counter(), defaultdict(Counter), [], []
        for c in cases:
            if c["book"] not in docs:
                docs[c["book"]] = load(books_dir, c["book"])
            dt, texts, geom = docs[c["book"]]
            t0 = time.perf_counter()
            res = verify_quote(dt, c["quote"], c["page_hint"], c.get("occurrence"))
            times.append(time.perf_counter() - t0)
            v = judge(texts, geom, c, res)
            tally[v] += 1
            per_cat[c["category"]][v] += 1
            if v != "correct":
                bad.append((v, c["id"], res["status"], res.get("page"), res["reason"]))
        n = len(cases)
        print(f"\n{f}: {n} cases  correct {tally['correct']} ({100 * tally['correct'] / n:.1f}%)  "
              f"refused {tally['refused']}  WRONG {tally['WRONG']}")  # fmt: skip
        for cat, t in sorted(per_cat.items()):
            print(f"  {cat:18s} {sum(t.values()):4d}  correct {t['correct']:3d}  refused {t['refused']:3d}  "
                  f"WRONG {t['WRONG']}")  # fmt: skip
        times.sort()
        print(f"  latency median {1000 * times[len(times) // 2]:.2f} ms, p95 {1000 * times[int(len(times) * 0.95)]:.2f} ms")
        for b in bad:
            print("  ", *b)


if __name__ == "__main__":
    main()
