"""Compare PDFKit (CI artifact) and pdf.js (local) results for spike S2.

  gh run download <run-id> -n s2-pdfkit -D artifacts/pdfkit
  .venv/bin/python -I compare.py --pdfkit artifacts/pdfkit --pdfjs out/pdfjs --out out/compare

Writes out/compare/report.md, summary.json and images (side-by-side,
ink composite, render diff) for the worst cases.
"""
import argparse
import collections
import difflib
import json
import pathlib
import re
import sys
import unicodedata

import numpy as np
from PIL import Image, ImageChops, ImageDraw

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from norm import normalize  # noqa: E402


def load(p):
    return json.loads(pathlib.Path(p).read_text())


def pct(vals, q):
    return float(np.percentile(vals, q)) if vals else float("nan")


def pair_lines(a, b):
    """Pair line rects of two engines by vertical overlap (greedy)."""
    pairs, used = [], set()
    for ra in a:
        best, bi = 0, None
        for j, rb in enumerate(b):
            if j in used:
                continue
            ov = min(ra[3], rb[3]) - max(ra[1], rb[1])
            hov = min(ra[2], rb[2]) - max(ra[0], rb[0])
            score = ov + (0.01 if hov > 0 else -1)
            if ov > 0 and score > best:
                best, bi = score, j
        if bi is not None:
            used.add(bi)
            pairs.append((ra, b[bi]))
    return pairs


def union(rs):
    return [min(r[0] for r in rs), min(r[1] for r in rs), max(r[2] for r in rs), max(r[3] for r in rs)]


def merge_visual_lines(rs):
    """Merge rects of one engine that lie on the same visual line (PDFKit's
    selectionsByLine splits a line at big gaps; pdf.js grouping does not)."""
    out = []
    for r in sorted(rs, key=lambda r: (r[1], r[0])):
        for i, o in enumerate(out):
            ov = min(o[3], r[3]) - max(o[1], r[1])
            if ov > 0.5 * min(o[3] - o[1], r[3] - r[1]):
                out[i] = [min(o[0], r[0]), min(o[1], r[1]), max(o[2], r[2]), max(o[3], r[3])]
                break
        else:
            out.append(list(r))
    return out


def quote_delta(a, b):
    """Edge deltas (pt) between two rect lists in display space, after merging
    segments on the same visual line. `lines` keeps the raw segment counts."""
    if not a or not b:
        return None
    raw = (len(a), len(b))
    a, b = merge_visual_lines(a), merge_visual_lines(b)
    pairs = pair_lines(a, b)
    dx = [max(abs(ra[0] - rb[0]), abs(ra[2] - rb[2])) for ra, rb in pairs]
    dtop = [abs(ra[1] - rb[1]) for ra, rb in pairs]
    dbot = [abs(ra[3] - rb[3]) for ra, rb in pairs]
    dcy = [abs((ra[1] + ra[3]) / 2 - (rb[1] + rb[3]) / 2) for ra, rb in pairs]
    ua, ub = union(a), union(b)
    return {
        "lines": raw,
        "visual_lines": (len(a), len(b)),
        "paired": len(pairs),
        "dx": max(dx) if dx else None,
        "dtop": max(dtop) if dtop else None,
        "dbot": max(dbot) if dbot else None,
        "dcy": max(dcy) if dcy else None,
        "union": max(abs(x - y) for x, y in zip(ua, ub)),
    }


def gray(path):
    return np.asarray(Image.open(path).convert("L"), dtype=np.float32)


def phase_shift(a, b):
    """Sub-pixel-free integer shift (dy, dx) that best aligns b onto a."""
    h, w = min(a.shape[0], b.shape[0]), min(a.shape[1], b.shape[1])
    a, b = 255 - a[:h, :w], 255 - b[:h, :w]
    fa, fb = np.fft.fft2(a), np.fft.fft2(b)
    r = fa * np.conj(fb)
    r /= np.abs(r) + 1e-9
    c = np.abs(np.fft.ifft2(r))
    dy, dx = np.unravel_index(np.argmax(c), c.shape)
    if dy > h // 2:
        dy -= h
    if dx > w // 2:
        dx -= w
    return int(dy), int(dx)


def ink_check(ink_png, strokes, scale):
    """Locate each underline stroke in the PencilKit PNG and return the max
    offset (pt) of its centre line and of its ends (beyond the pen cap)."""
    im = np.asarray(Image.open(ink_png).convert("RGBA"), dtype=np.int16)
    red = (im[..., 3] > 60) & (im[..., 0] > 150) & (im[..., 1] < 110)
    H, W = red.shape
    worst_y = worst_x = 0.0
    n = 0
    unders = [s for s in strokes if s["kind"] == "underline"]
    for s in unders:
        (x0, y), (x1, _) = s["points"]
        if x1 - x0 < 12:
            continue
        if x0 < 50 and y < 66:   # touches the orientation marker "F"
            continue
        # skip strokes touching another underline (quotes overlapping on a line)
        if any(o is not s and abs(o["points"][0][1] - y) < 8 and o["points"][0][0] < x1 + 8
               and o["points"][1][0] > x0 - 8 for o in unders):
            continue
        r0, r1 = max(0, int((y - 5) * scale)), min(H, int((y + 5) * scale))
        c0, c1 = max(0, int((x0 + 4) * scale)), min(W, int((x1 - 4) * scale))
        band = red[r0:r1, c0:c1]
        # rows covered along most of the stroke (ignores grid crosses / text)
        full = np.nonzero(band.mean(axis=1) > 0.6)[0]
        if not len(full):
            worst_y = 99.0
            continue
        cy = (full.min() + full.max() + 1) / 2 / scale + r0 / scale
        row = int(round(cy * scale))
        line = red[max(0, row - 1):row + 2, :].any(axis=0)
        # walk outwards from the stroke middle to its ends
        mid = int((x0 + x1) / 2 * scale)
        L = mid
        while L > 0 and line[L - 1]:
            L -= 1
        R = mid
        while R < W - 1 and line[R + 1]:
            R += 1
        cap = s["width"] / 2 + 0.5
        worst_y = max(worst_y, abs(cy - y))
        worst_x = max(worst_x, abs(L / scale - (x0 - cap)) - 1.0 if abs(L / scale - x0) > cap else 0,
                      abs((R + 1) / scale - (x1 + cap)) - 1.0 if abs((R + 1) / scale - x1) > cap else 0)
        n += 1
    marker = red[int(18 * scale):int(62 * scale), int(18 * scale):int(46 * scale)].sum() > 0
    marker_flipped = red[H - int(62 * scale):H - int(18 * scale), int(18 * scale):int(46 * scale)].sum() > 0
    return {"underlines": n, "max_offset_pt": round(max(worst_y, worst_x), 3), "max_dy_pt": round(worst_y, 3),
            "max_dx_beyond_cap_pt": round(worst_x, 3), "marker_top_left": bool(marker),
            "marker_bottom_left": bool(marker_flipped)}


def text_stats(t):
    return {
        "chars": len(t),
        "ligature_chars": len(re.findall("[\ufb00-\ufb06]", t)),
        "pua_chars": len(re.findall("[\ue000-\uf8ff]", t)),
        "replacement_chars": t.count("\ufffd"),
        "soft_hyphens": t.count("\u00ad"),
        "cr": t.count("\r"),
        "lf": t.count("\n"),
        "spaces": t.count(" "),
        "eol_hyphens": len(re.findall(r"[A-Za-z]-\r?\n", t)),
        "nonnfkc": sum(1 for c in t if unicodedata.normalize("NFKC", c) != c),
    }


def text_diff(a, b, limit=6):
    """Diff of the space-free normalized texts; returns ratio + sample opcodes."""
    na, nb = normalize(a, True), normalize(b, True)
    sm = difflib.SequenceMatcher(None, na, nb, autojunk=False)
    ops = [(tag, na[i1:i2][:30], nb[j1:j2][:30]) for tag, i1, i2, j1, j2 in sm.get_opcodes() if tag != "equal"]
    return sm.ratio(), ops[:limit], len(ops)


def crop_box(r, pad, W, H, scale):
    x0 = max(0, int((r[0] - pad) * scale)); y0 = max(0, int((r[1] - pad) * scale))
    x1 = min(W, int((r[2] + pad) * scale)); y1 = min(H, int((r[3] + pad) * scale))
    return x0, y0, x1, y1


def draw_rects(img, rects, color, scale, width=2):
    d = ImageDraw.Draw(img)
    for r in rects:
        d.rectangle([r[0] * scale, r[1] * scale, r[2] * scale, r[3] * scale], outline=color, width=width)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pdfkit", default=str(HERE / "artifacts" / "pdfkit"))
    ap.add_argument("--pdfjs", default=str(HERE / "out" / "pdfjs"))
    ap.add_argument("--samples", default=str(HERE / "samples.json"))
    ap.add_argument("--out", default=str(HERE / "out" / "compare"))
    ap.add_argument("--worst", type=int, default=8)
    args = ap.parse_args()
    kdir, jdir, odir = pathlib.Path(args.pdfkit), pathlib.Path(args.pdfjs), pathlib.Path(args.out)
    odir.mkdir(parents=True, exist_ok=True)
    K, J, S = load(kdir / "results.json"), load(jdir / "results.json"), load(args.samples)
    scale = K["scale"]
    assert scale == J["scale"]
    cats = {q["id"]: q["cat"] for p in S["pages"] for q in p["quotes"]}
    exacts = {q["id"]: q["exact"] for p in S["pages"] for q in p["quotes"]}
    jp = {(p["book"], p["page"]): p for p in J["pages"]}

    page_rows, quote_rows, text_rows = [], [], []
    for kp in K["pages"]:
        key = (kp["book"], kp["page"])
        if key not in jp:
            continue
        p = jp[key]
        dsz = max(abs(a - b) for a, b in zip(kp["display_size"], p["display_size"]))
        dview = max(abs(a - b) for a, b in zip(kp["boxes"]["crop"], p["view"]))
        kimg, jimg = kdir / kp["render"]["file"], jdir / p["render"]["file"]
        ga, gb = gray(kimg), gray(jimg)
        shift = phase_shift(gb, ga)
        h, w = min(ga.shape[0], gb.shape[0]), min(ga.shape[1], gb.shape[1])
        mad = float(np.abs(ga[:h, :w] - gb[:h, :w]).mean())
        ink = ink_check(kdir / kp["render"]["ink"], kp["ink"], scale)
        page_rows.append({
            "book": kp["book"], "page": kp["page"],
            "rot_k": kp["rotation"], "rot_j": p["rotation"],
            "size_k": kp["display_size"], "size_j": p["display_size"],
            "crop_k": kp["boxes"]["crop"], "media_k": kp["boxes"]["media"], "view_j": p["view"],
            "dsize": round(dsz, 3), "dcrop": round(dview, 3),
            "px_k": list(ga.shape[::-1]), "px_j": list(gb.shape[::-1]),
            "render_shift_px": shift, "render_mad": round(mad, 2),
            "pdfkit_transform_vs_manual": kp["transform_vs_manual_max_diff"],
            "ink": ink,
        })
        ratio, ops, nops = text_diff(kp["text"], p["text"])
        text_rows.append({"book": kp["book"], "page": kp["page"], "ratio": round(ratio, 4), "nops": nops,
                          "ops": ops, "k": text_stats(kp["text"]), "j": text_stats(p["text"])})
        jq = {q["id"]: q for q in p["quotes"]}
        for kq in kp["quotes"]:
            q = jq.get(kq["id"])
            row = {"book": kp["book"], "page": kp["page"], "id": kq["id"], "cat": cats[kq["id"]],
                   "exact": exacts[kq["id"]],
                   "found_k": kq["found"], "found_j": bool(q and q["found"]),
                   "level_k": kq.get("level"), "level_j": q.get("level") if q else None,
                   "findstring_k": (kq.get("find_string") or {}).get("found"),
                   "matched_k": kq.get("matched"), "matched_j": q.get("matched") if q else None,
                   "rects_k": kq.get("rects"), "rects_j": q.get("rects") if q else None,
                   "rects_tl": q.get("rects_textlayer") if q else None,
                   "rects_fs": (kq.get("find_string") or {}).get("rects"),
                   "rects_kc": kq.get("rects_charbounds")}
            row["glyph"] = quote_delta(row["rects_k"], row["rects_j"])
            row["textlayer"] = quote_delta(row["rects_k"], row["rects_tl"])
            row["charbounds"] = quote_delta(row["rects_kc"], row["rects_j"])
            row["findstring_vs_k"] = quote_delta(row["rects_fs"], row["rects_k"]) if row["rects_fs"] else None
            quote_rows.append(row)

    # ---------------------------------------------------------------- tables
    def group(r):
        return r["book"] if r["book"] != "synthetic" else f"synthetic:{r['page']:02d}"

    synth_names = {}
    sp = HERE / "synthetic" / "pages.json"
    if sp.exists():
        synth_names = {s["index"]: s["name"] for s in load(sp)}

    groups = collections.OrderedDict()
    for r in page_rows:
        groups.setdefault(group(r), {"pages": [], "quotes": []})["pages"].append(r)
    for r in quote_rows:
        groups.setdefault(group(r), {"pages": [], "quotes": []})["quotes"].append(r)

    def stat(rows, method, key):
        v = [r[method][key] for r in rows if r[method] and r[method][key] is not None]
        return v

    lines = ["# S2 compare report", "",
             f"PDFKit: {K.get('os')}  |  pdf.js {J.get('version')}  |  render scale {scale}", "",
             "## Per book / case", "",
             "Edge deltas in pt, display space; `x` = max of left/right edge delta per quote line, "
             "`y` = max of top/bottom; glyph = exact pdf.js glyph geometry, textlayer = stock TextLayer emulation.", "",
             "| case | pages | box match | quotes found K/J | glyph x p50/p95/max | glyph y p50/p95/max | glyph centre-y max | textlayer x p95/max | PDFKit charBounds x p95/max | render shift px | ink offset max pt |",
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    summary = {"groups": {}}
    allx, ally, allcy, alltl, allcx = [], [], [], [], []
    for g, d in groups.items():
        pages, qs = d["pages"], d["quotes"]
        box_ok = all(p["dsize"] < 0.01 and p["dcrop"] < 0.01 and p["rot_k"] == p["rot_j"] for p in pages)
        gx = stat(qs, "glyph", "dx")
        gy = [max(a, b) for a, b in zip(stat(qs, "glyph", "dtop"), stat(qs, "glyph", "dbot"))]
        gcy = stat(qs, "glyph", "dcy")
        tx = stat(qs, "textlayer", "dx")
        cx = stat(qs, "charbounds", "dx")
        allcx += cx
        allx += gx; ally += gy; allcy += gcy; alltl += tx
        shifts = {tuple(p["render_shift_px"]) for p in pages}
        inkmax = max((p["ink"]["max_offset_pt"] for p in pages), default=float("nan"))
        name = g if not g.startswith("synthetic:") else f"synthetic {synth_names.get(int(g.split(':')[1]), g)}"
        fk = sum(q["found_k"] for q in qs); fj = sum(q["found_j"] for q in qs)
        lines.append(
            f"| {name} | {len(pages)} | {'yes' if box_ok else '**NO**'} | {fk}/{fj} of {len(qs)} | "
            f"{pct(gx,50):.2f} / {pct(gx,95):.2f} / {max(gx, default=float('nan')):.2f} | "
            f"{pct(gy,50):.2f} / {pct(gy,95):.2f} / {max(gy, default=float('nan')):.2f} | "
            f"{max(gcy, default=float('nan')):.2f} | "
            f"{pct(tx,95):.2f} / {max(tx, default=float('nan')):.2f} | "
            f"{pct(cx,95):.2f} / {max(cx, default=float('nan')):.2f} | "
            f"{', '.join(str(list(s)) for s in sorted(shifts))} | {inkmax:.2f} |")
        summary["groups"][name] = {"box_ok": box_ok, "found_k": fk, "found_j": fj, "n": len(qs),
                                   "gx": [pct(gx, 50), pct(gx, 95), max(gx, default=None)],
                                   "gy": [pct(gy, 50), pct(gy, 95), max(gy, default=None)],
                                   "tl_x": [pct(tx, 50), pct(tx, 95), max(tx, default=None)],
                                   "cb_x": [pct(cx, 50), pct(cx, 95), max(cx, default=None)],
                                   "shifts": sorted(shifts), "ink_max": inkmax}
    lines += ["", f"**All quotes:** glyph x p50/p95/max = {pct(allx,50):.2f} / {pct(allx,95):.2f} / {max(allx):.2f} pt; "
              f"y = {pct(ally,50):.2f} / {pct(ally,95):.2f} / {max(ally):.2f} pt; centre-y max {max(allcy):.2f}; "
              f"textlayer x p50/p95/max = {pct(alltl,50):.2f} / {pct(alltl,95):.2f} / {max(alltl):.2f} pt; "
              f"PDFKit characterBounds vs pdf.js glyph x p50/p95/max = {pct(allcx,50):.2f} / {pct(allcx,95):.2f} / {max(allcx, default=float('nan')):.2f} pt", ""]
    for nm, v in (("glyph x", allx), ("glyph y", ally), ("textlayer x", alltl), ("charBounds x", allcx)):
        if v:
            lines.append(f"- {nm}: share of quotes within 1 pt = {sum(x <= 1.0 for x in v) / len(v):.1%} (n={len(v)}), within 0.1 pt = {sum(x <= 0.1 for x in v) / len(v):.1%}")
    lines.append("")
    summary["all"] = {"gx": [pct(allx, 50), pct(allx, 95), max(allx)], "gy": [pct(ally, 50), pct(ally, 95), max(ally)],
                      "gcy_max": max(allcy), "tl_x": [pct(alltl, 50), pct(alltl, 95), max(alltl)]}

    # by category
    lines += ["## By quote category", "", "| cat | n | found K | found J | K level nospace | J level nospace | PDFKit findString hit | segment-count / visual-line mismatch | glyph x p95/max | glyph y p95/max |", "|---|---|---|---|---|---|---|---|---|---|"]
    bycat = collections.defaultdict(list)
    for r in quote_rows:
        bycat[r["cat"]].append(r)
    for c, rs in sorted(bycat.items()):
        gx = stat(rs, "glyph", "dx")
        gy = [max(a, b) for a, b in zip(stat(rs, "glyph", "dtop"), stat(rs, "glyph", "dbot"))]
        lm = sum(1 for r in rs if r["glyph"] and r["glyph"]["lines"][0] != r["glyph"]["lines"][1])
        vm = sum(1 for r in rs if r["glyph"] and r["glyph"]["visual_lines"][0] != r["glyph"]["visual_lines"][1])
        lines.append(f"| {c} | {len(rs)} | {sum(r['found_k'] for r in rs)} | {sum(r['found_j'] for r in rs)} | "
                     f"{sum(r['level_k']=='nospace' for r in rs)} | {sum(r['level_j']=='nospace' for r in rs)} | "
                     f"{sum(bool(r['findstring_k']) for r in rs)} | {lm} / {vm} | "
                     f"{pct(gx,95):.2f} / {max(gx, default=float('nan')):.2f} | {pct(gy,95):.2f} / {max(gy, default=float('nan')):.2f} |")

    # page boxes
    lines += ["", "## Page boxes", "", "| book | page | rot K/J | PDFKit media | PDFKit crop | pdf.js view | display K | display J | PDFKit transform(for:) vs manual |", "|---|---|---|---|---|---|---|---|---|"]
    for p in page_rows:
        if p["book"] == "synthetic" or p["dsize"] > 0.01 or p["dcrop"] > 0.01:
            lines.append(f"| {p['book']} | {p['page']} | {p['rot_k']}/{p['rot_j']} | {p['media_k']} | {p['crop_k']} | {p['view_j']} | "
                         f"{p['size_k']} | {p['size_j']} | {p['pdfkit_transform_vs_manual']} |")
    lines.append(f"\nBook pages not listed: all {sum(1 for p in page_rows if p['book']!='synthetic')} matched exactly.")
    lines += ["", "## Ink (PencilKit PNG) check", ""]
    bad_ink = [p for p in page_rows if p["ink"]["max_offset_pt"] > 0.75 or not p["ink"]["marker_top_left"]]
    lines.append(f"{len(page_rows)} pages; underline strokes located: {sum(p['ink']['underlines'] for p in page_rows)}; "
                 f"max centre-line offset {max(p['ink']['max_dy_pt'] for p in page_rows):.2f} pt, max end offset beyond pen cap {max(p['ink']['max_dx_beyond_cap_pt'] for p in page_rows):.2f} pt; marker top-left on all pages: "
                 f"{all(p['ink']['marker_top_left'] for p in page_rows)}; pages over 0.75 pt: {[(p['book'], p['page']) for p in bad_ink]}")

    # mismatches
    lines += ["", "## Quote mismatches (found by one engine only, line count differs, or > 1 pt)", ""]
    worst = sorted([r for r in quote_rows if r["glyph"]], key=lambda r: -max(r["glyph"]["dx"] or 0, r["glyph"]["dcy"] or 0))
    for r in quote_rows:
        g = r["glyph"]
        bad = (r["found_k"] != r["found_j"]) or (g and (g["visual_lines"][0] != g["visual_lines"][1] or (g["dx"] or 0) > 1 or (g["dcy"] or 0) > 1))
        if bad:
            lines.append(f"- {r['book']} p{r['page']} {r['id']} [{r['cat']}] `{r['exact'][:60]}` found K/J={r['found_k']}/{r['found_j']} "
                         f"segments={g['lines'] if g else None} dx={g and g['dx'] and round(g['dx'],2)} dcy={g and g['dcy'] and round(g['dcy'],2)} "
                         f"K={r['rects_k']} J={r['rects_j']}")

    # findString
    fs_miss = [r for r in quote_rows if r["found_k"] and not r["findstring_k"]]
    lines += ["", "## PDFKit findString (normalized quote, no options)", "",
              f"hits {sum(bool(r['findstring_k']) for r in quote_rows)}/{len(quote_rows)}; misses by category: "
              f"{dict(collections.Counter(r['cat'] for r in fs_miss))}", ""]
    for r in fs_miss[:25]:
        lines.append(f"- {r['book']} p{r['page']} [{r['cat']}] quote `{r['exact'][:50]}` page text `{(r['matched_k'] or '')[:60]!r}`")
    fsd = [r["findstring_vs_k"]["dx"] for r in quote_rows if r["findstring_vs_k"] and r["findstring_vs_k"]["dx"] is not None]
    if fsd:
        lines.append(f"\nfindString rects vs selection(for: NSRange) rects: x max {max(fsd):.3f} pt")

    # text extraction
    lines += ["", "## Text extraction differences (PDFKit page.string vs pdf.js textContent)", "",
              "| book | page | similarity (space-free normalized) | diff ops | K lig/PUA/FFFD/CR/LF/eol- | J lig/PUA/FFFD/CR/LF/eol- | sample diffs (K -> J) |", "|---|---|---|---|---|---|---|"]
    for t in text_rows:
        ks, js = t["k"], t["j"]
        f = lambda s: f"{s['ligature_chars']}/{s['pua_chars']}/{s['replacement_chars']}/{s['cr']}/{s['lf']}/{s['eol_hyphens']}"
        sample = "; ".join(f"{tag} `{a!r}`->`{b!r}`" for tag, a, b in t["ops"][:3]).replace("|", "\\|")
        lines.append(f"| {t['book']} | {t['page']} | {t['ratio']} | {t['nops']} | {f(ks)} | {f(js)} | {sample} |")
    lvl = collections.Counter((r["level_k"], r["level_j"]) for r in quote_rows)
    lines += ["", f"Match levels (PDFKit, pdf.js): {dict(lvl)}"]

    # ------------------------------------------------------------- images
    img_dir = odir / "img"
    img_dir.mkdir(exist_ok=True)
    picks = worst[:args.worst]
    # plus one of every synthetic page with rotation / crop
    for r in quote_rows:
        if r["book"] == "synthetic" and r["cat"] == "line" and r["glyph"]:
            picks.append(r)
    made = []
    for r in picks:
        kp = next(p for p in K["pages"] if (p["book"], p["page"]) == (r["book"], r["page"]))
        p = jp[(r["book"], r["page"])]
        jr = Image.open(jdir / p["render"]["file"]).convert("RGB")
        kr = Image.open(kdir / kp["render"]["file"]).convert("RGB")
        ink = Image.open(kdir / kp["render"]["ink"]).convert("RGBA")
        comp = jr.copy()
        comp.paste(ink, (0, 0), ink)
        draw_rects(comp, r["rects_k"] or [], (0, 90, 255), scale)
        draw_rects(comp, r["rects_j"] or [], (255, 140, 0), scale, 1)
        W, H = comp.size
        box = crop_box(union((r["rects_k"] or []) + (r["rects_j"] or [])), 30, W, H, scale)
        k2 = kr.copy(); draw_rects(k2, r["rects_k"] or [], (0, 90, 255), scale)
        j2 = jr.copy(); draw_rects(j2, r["rects_j"] or [], (255, 140, 0), scale)
        diff = ImageChops.difference(kr.convert("L"), jr.convert("L").resize(kr.size)).point(lambda v: 255 - min(255, v * 3)).convert("RGB")
        tiles = [k2.crop(box), j2.crop(box), comp.crop(box), diff.crop(box)]
        tw = sum(t.width for t in tiles) + 10 * 3
        out = Image.new("RGB", (tw, tiles[0].height + 18), "white")
        x = 0
        d = ImageDraw.Draw(out)
        for t, lab in zip(tiles, ["PDFKit render + PDFKit rects", "pdf.js render + pdf.js rects",
                                  "pdf.js render + PencilKit ink PNG + both rects", "render diff (K vs J)"]):
            out.paste(t, (x, 18)); d.text((x + 2, 2), lab, fill=(0, 0, 0)); x += t.width + 10
        name = f"{r['book']}-p{r['page']:04d}-{r['id']}.png"
        out.save(img_dir / name)
        made.append(name)
    # full-page composites for the synthetic pages (ink over pdf.js render)
    for kp in K["pages"]:
        if kp["book"] != "synthetic":
            continue
        p = jp[(kp["book"], kp["page"])]
        jr = Image.open(jdir / p["render"]["file"]).convert("RGB")
        ink = Image.open(kdir / kp["render"]["ink"]).convert("RGBA")
        jr.paste(ink, (0, 0), ink)
        for q in p["quotes"]:
            draw_rects(jr, q.get("rects") or [], (255, 140, 0), scale, 1)
        jr.thumbnail((900, 900))
        nm = f"page-synthetic-p{kp['page']:04d}-ink-over-pdfjs.png"
        jr.save(img_dir / nm)
        made.append(nm)
    lines += ["", "## Images", ""] + [f"- img/{m}" for m in made]

    (odir / "report.md").write_text("\n".join(lines) + "\n")
    summary["pages"] = page_rows
    summary["quotes"] = [{k: v for k, v in r.items()} for r in quote_rows]
    summary["text"] = text_rows
    (odir / "summary.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False, default=str))
    print("\n".join(lines[:60]))


if __name__ == "__main__":
    main()
