"""Evaluate verify.py against the labelled cases.

Usage: python -I run.py BOOKS_DIR cases.jsonl [--details out/details.jsonl] [--fuzzy]

Scoring (per case):
  expect=match            correct: ok/corrected AND span overlaps truth >= 80% (both ways)
                          refused: ambiguous/not_found      WRONG: ok/corrected elsewhere
  expect=ambiguous        correct: ambiguous   refused: not_found   WRONG: any highlight
  expect=refuse           correct: ambiguous/not_found              WRONG: any highlight
  expect=match_or_refuse  correct: refused, or highlight overlapping truth; WRONG otherwise
Overlap is geometric: the PyMuPDF characters whose centre lies inside the
ground-truth word boxes (T) vs inside the returned rects (R);
need |T&R| >= 0.8|T| and |T&R| >= 0.8|R|, on the right page.
"Handled correctly" = correct / total. A case counts as WRONG = a wrong highlight.
"""
import argparse
import difflib
import json
import os
import statistics
import sys
import time
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import verify  # noqa: E402
from extract import DocText  # noqa: E402


def chars_in(pt, rects, tol=1.0):
    out = set()
    for k, b in enumerate(pt.boxes):
        if b is None or not pt.raw[k].isalnum():  # text-bearing chars only
            continue
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
        for r in rects:
            if r[0] - tol <= cx <= r[2] + tol and r[1] - tol <= cy <= r[3] + tol:
                out.add(k)
                break
    return out


def overlap_ok(doc, truth, page, rects):
    if truth is None or page != truth["page"]:
        return False, 0.0
    pt = doc.pages[page - 1]
    T = chars_in(pt, truth["boxes"])
    R = chars_in(pt, rects, tol=0.0)
    if not T or not R:
        return False, 0.0
    i = len(T & R)
    score = min(i / len(T), i / len(R))
    return score >= 0.8, score


def skel(s):
    return verify.Q(s).skel


def rect_text_similarity(doc, res, quote):
    page = doc.doc[res["page"] - 1]
    txt = " ".join(page.get_textbox(r) for r in res["rects"])
    if res.get("continued"):
        p2 = doc.doc[res["continued"]["page"] - 1]
        txt += " " + " ".join(p2.get_textbox(r) for r in res["continued"]["rects"])
    a, b = skel(txt), skel(verify.clean_quote(quote))
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()


def judge(doc, case, res):
    st = res["status"]
    hl = st in ("ok", "corrected")
    exp = case["expect"]
    if not hl:
        if exp in ("refuse", "match_or_refuse"):
            return "correct"
        if exp == "ambiguous" and st == "ambiguous":
            return "correct"
        return "refused"
    if exp in ("refuse", "ambiguous"):
        return "WRONG"
    ok, _ = overlap_ok(doc, case["truth"], res["page"], res["rects"])
    if ok and case.get("truth2"):
        c = res.get("continued")
        ok = bool(c) and overlap_ok(doc, case["truth2"], c["page"], c["rects"])[0]
    elif ok and res.get("continued"):
        ok = False
    return "correct" if ok else "WRONG"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("books_dir")
    ap.add_argument("cases")
    ap.add_argument("--details", default=None)
    ap.add_argument("--fuzzy", action="store_true", help="enable the experimental fuzzy step")
    a = ap.parse_args()
    cases = [json.loads(l) for l in open(a.cases)]
    docs, build = {}, {}
    for name in sorted({c["book"] for c in cases}):
        t = time.perf_counter()
        docs[name] = DocText(os.path.join(a.books_dir, name, "book.pdf"))
        build[name] = (time.perf_counter() - t, len(docs[name]))

    stats = defaultdict(lambda: defaultdict(int))
    lat, lat_by_method = [], defaultdict(list)
    details, sims = [], []
    for c in cases:
        d = docs[c["book"]]
        t = time.perf_counter()
        res = (verify.verify_quote_fuzzy if a.fuzzy else verify.verify_quote)(d, c["quote"], c["page_hint"], c.get("occurrence"))
        dt = (time.perf_counter() - t) * 1000
        lat.append(dt)
        lat_by_method[(res.get("method") or res["status"]).split(":")[0]].append(dt)
        v = judge(d, c, res)
        for key in (c["category"], "TOTAL"):
            stats[key]["n"] += 1
            stats[key][v] += 1
        if res["status"] in ("ok", "corrected") and res["method"].split("/")[0] in ("normalized", "page-break"):
            sims.append((rect_text_similarity(d, res, c["quote"]), c["id"]))
        details.append({"id": c["id"], "verdict": v, "status": res["status"], "reason": res["reason"],
                        "page": res["page"], "truth_page": (c["truth"] or {}).get("page"),
                        "quote": c["quote"], "ms": round(dt, 2)})

    print(f"{'category':18s} {'n':>4s} {'correct':>8s} {'refused':>8s} {'WRONG':>6s}")
    for k in sorted(stats, key=lambda k: (k == "TOTAL", k)):
        s = stats[k]
        print(f"{k:18s} {s['n']:4d} {s['correct']:8d} {s['refused']:8d} {s['WRONG']:6d}")
    tot = stats["TOTAL"]
    rate = tot["correct"] / tot["n"]
    print(f"\nhandled correctly: {tot['correct']}/{tot['n']} = {rate:.1%}   wrong highlights: {tot['WRONG']}")
    print("PASS" if rate >= 0.95 and tot["WRONG"] == 0 and tot["n"] >= 200 else "FAIL",
          "(criteria: >=200 cases, >=95% correct, 0 wrong)")

    q = statistics.quantiles(lat, n=20)
    print(f"\nlatency per verification: median {statistics.median(lat):.2f} ms, p95 {q[18]:.2f} ms, max {max(lat):.1f} ms")
    for m, v in sorted(lat_by_method.items()):
        print(f"  {m:22s} n={len(v):3d} median {statistics.median(v):7.2f} ms  max {max(v):7.1f} ms")
    print("index build (once per upload):")
    for n, (t, pages) in build.items():
        print(f"  {n:15s} {pages:5d} pages  {t:5.1f} s")
    if sims:
        lo = [x for x in sims if x[0] < 0.9]
        print(f"\nrect sanity (text inside returned rects vs quote, skeleton similarity): "
              f"mean {statistics.mean(s for s, _ in sims):.3f}, min {min(sims)[0]:.3f}, below 0.9: {len(lo)}/{len(sims)}")
        for s, i in sorted(lo)[:10]:
            print(f"  {s:.3f} {i}")

    bad = [x for x in details if x["verdict"] != "correct"]
    print(f"\nnon-correct cases ({len(bad)}):")
    for x in bad:
        print(f"  [{x['verdict']}] {x['id']} {x['status']} p={x['page']} truth={x['truth_page']} :: {x['reason']}")
        print(f"      {x['quote'][:150]!r}")
    if a.details:
        os.makedirs(os.path.dirname(a.details) or ".", exist_ok=True)
        with open(a.details, "w") as f:
            for x in details:
                f.write(json.dumps(x, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
