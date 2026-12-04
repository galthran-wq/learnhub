"""S6 check 4: the iPad screenshot of a canvas page vs the PC render of the same saved files.

    python3 -I compare.py <ipad-screenshots-dir> <pc-dir> <out-dir> [--name s6-4-final]

<ipad-screenshots-dir>: the CI `ipad-screenshots` artifact (needs <name>.png and <name>-dump.json).
<pc-dir>: output of pc/render.mjs (pc.png at 2 px/pt, pc-measure.json).
Both images are brought to page space at 2 px/pt. For every element, the bbox of its painted pixels
(non-white, ink excluded) inside its box +-6 pt is found in both and the edges compared, in pt. The ink is
compared as the bbox and overlap of magenta pixels. Writes report.json, report.md, side-by-side and diff PNGs.
Exits 1 if a non-text element or the ink differs by more than --tol pt (default 1), or a bundled-font text
box by more than --text-tol pt (default 1). The system-font box is reported, not gated (it is the counter-example).
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

PX = 2  # px per pt in the comparison space


def load_ipad(d: Path, name: str):
    dump = json.loads((d / f"{name}-dump.json").read_text())
    shot = Image.open(d / f"{name}.png").convert("RGB")
    win_w = dump["windowSize"][0]
    s = shot.width / win_w
    x, y, w, h = dump["pageFrameWin"]
    W, H = dump["size"]
    page = shot.resize((int(W * PX), int(H * PX)), Image.BILINEAR, box=(x * s, y * s, (x + w) * s, (y + h) * s))
    return dump, np.asarray(page).astype(np.int16), {"screenPxPerPt": s, "pagePxPerPtOnScreen": s * w / W}


def dilate(m, k):
    from numpy.lib.stride_tricks import sliding_window_view
    return sliding_window_view(np.pad(m, k), (2 * k + 1, 2 * k + 1)).any(axis=(2, 3))


def masks(a):
    """content = clearly non-white, not ink and not within 2 px of ink (anti-aliased stroke edges)."""
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    ink = (r > 170) & (g < 120) & (b > 170)
    content = ((255 - a).max(axis=2) > 40) & ~dilate(ink, 3)
    return content, ink


def bbox(mask, region=None):
    """bbox in pt [x0, y0, x1, y1] of True pixels (within region [x0,y0,x1,y1] in pt)."""
    off = (0, 0)
    if region:
        x0, y0, x1, y1 = [int(round(v * PX)) for v in region]
        x0, y0 = max(x0, 0), max(y0, 0)
        mask = mask[y0:y1, x0:x1]
        off = (x0, y0)
    ys, xs = np.nonzero(mask)
    if len(xs) == 0:
        return None
    return [float(v) for v in ((xs.min() + off[0]) / PX, (ys.min() + off[1]) / PX, (xs.max() + 1 + off[0]) / PX, (ys.max() + 1 + off[1]) / PX)]


def edge(a, b):
    if a is None or b is None:
        return None
    return round(max(abs(p - q) for p, q in zip(a, b)), 2)


def edges(a, b):
    """signed per-edge delta b - a: [left, top, right, bottom] (pt)."""
    if a is None or b is None:
        return None
    return [round(q - p, 2) for p, q in zip(a, b)]


def shift(a, b):
    """Integer translation (px) that best aligns grayscale b to a (phase correlation)."""
    ga, gb = a.mean(axis=2), b.mean(axis=2)
    fa, fb = np.fft.fft2(ga - ga.mean()), np.fft.fft2(gb - gb.mean())
    r = np.fft.ifft2(fa * np.conj(fb) / (np.abs(fa * np.conj(fb)) + 1e-9)).real
    dy, dx = np.unravel_index(np.argmax(r), r.shape)
    h, w = r.shape
    return [int(dx if dx <= w // 2 else dx - w), int(dy if dy <= h // 2 else dy - h)]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    opts = dict(a[2:].split("=", 1) for a in sys.argv[1:] if a.startswith("--") and "=" in a)
    ipad_dir, pc_dir, out = Path(args[0]), Path(args[1]), Path(args[2])
    name = opts.get("name", "s6-4-final")
    tol = float(opts.get("tol", 1.0))
    text_tol = float(opts.get("text-tol", 1.0))
    out.mkdir(parents=True, exist_ok=True)

    dump, ia, scales = load_ipad(ipad_dir, name)
    pa = np.asarray(Image.open(pc_dir / "pc.png").convert("RGB")).astype(np.int16)
    pm = json.loads((pc_dir / "pc-measure.json").read_text())
    if pa.shape != ia.shape:
        sys.exit(f"size mismatch: ipad {ia.shape} pc {pa.shape}")
    ic, ii = masks(ia)
    pc_, pi = masks(pa)

    im = {e["id"]: e for e in dump["measure"]["elements"]}
    pcm = {e["id"]: e for e in pm["elements"]}
    rows, fails = [], []
    for e in dump["elements"]:
        x, y, w, h = e["x"], e["y"], e["w"], e["h"]
        region = [x - 6, y - 6, x + w + 6, y + h + 6]
        bi, bp = bbox(ic, region), bbox(pc_, region)
        row = {"id": e["id"], "type": e["type"], "font": e.get("font", "bundled"), "model": [x, y, x + w, y + h],
               "ipad": bi, "pc": bp, "ipadVsPc": edge(bi, bp), "pcMinusIpadLTRB": edges(bi, bp),
               "domIpad": im.get(e["id"], {}).get("box"), "domPc": pcm.get(e["id"], {}).get("box")}
        if e["type"] == "text":
            row["contentH"] = {"ipad": im.get(e["id"], {}).get("contentH"), "pc": pcm.get(e["id"], {}).get("contentH")}
            row["overflow"] = {"ipad": im.get(e["id"], {}).get("overflow"), "pc": pcm.get(e["id"], {}).get("overflow")}
        else:
            row["vsModel"] = {"ipad": edge(bi, row["model"]), "pc": edge(bp, row["model"])}
        gated = not (e["type"] == "text" and e.get("font") == "system")
        row["gated"] = gated
        lim = text_tol if e["type"] == "text" else tol
        if gated and (row["ipadVsPc"] is None or row["ipadVsPc"] > lim):
            fails.append(f"{e['id']} ({e['type']}): {row['ipadVsPc']} pt")
        rows.append(row)

    ink_i, ink_p = bbox(ii), bbox(pi)
    inter = (ii & pi).sum()
    union = (ii | pi).sum()
    # Ink pixels within 1 pt (2 px) of the other side's ink.
    def near(a, b):
        return float((a & dilate(b, 2)).sum() / max(a.sum(), 1))
    ink = {"ipad": ink_i, "pc": ink_p, "bboxDelta": edge(ink_i, ink_p), "iou": round(float(inter / max(union, 1)), 3),
           "ipadPxNearPc": round(near(ii, pi), 4), "pcPxNearIpad": round(near(pi, ii), 4)}
    if ink["bboxDelta"] is None or ink["bboxDelta"] > tol:
        fails.append(f"ink bbox: {ink['bboxDelta']} pt")

    diff = np.abs(ia - pa).max(axis=2)
    stats = {"meanAbsDiff": round(float(np.abs(ia - pa).mean()), 2), "pxDiffOver64Pct": round(float((diff > 64).mean() * 100), 3),
             "globalShiftPx": shift(ia, pa), **scales}

    side = Image.new("RGB", (ia.shape[1] * 3, ia.shape[0]), "white")
    side.paste(Image.fromarray(ia.astype(np.uint8)), (0, 0))
    side.paste(Image.fromarray(pa.astype(np.uint8)), (ia.shape[1], 0))
    d3 = np.full(ia.shape, 255, np.uint8)
    d3[diff > 64] = [220, 0, 0]
    d3[(diff > 24) & (diff <= 64)] = [255, 170, 170]
    side.paste(Image.fromarray(d3), (ia.shape[1] * 2, 0))
    side.save(out / "ipad-pc-diff.png")
    Image.fromarray(d3).save(out / "diff.png")
    Image.fromarray(ia.astype(np.uint8)).save(out / "ipad-page.png")

    report = {"name": name, "tolPt": tol, "elements": rows, "ink": ink, "image": stats, "fails": fails,
              "ipadUA": dump["measure"].get("userAgent"), "pcUA": pm.get("userAgent"),
              "fonts": {"ipad": dump["measure"].get("fonts"), "pc": pm.get("fonts")}}
    (out / "report.json").write_text(json.dumps(report, indent=1))
    md = [f"# iPad vs PC: {name}", "", f"tolerance {tol} pt (text, bundled font: {text_tol} pt); comparison at {PX} px/pt. "
          "'vs model' searches the box +-6 pt, so a touching neighbour (e3/e4) shows up there", "",
          "| id | type | font | iPad vs PC max edge (pt) | PC - iPad per edge L,T,R,B | iPad vs model | PC vs model | text height iPad / PC |", "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        vm = r.get("vsModel", {})
        ch = r.get("contentH")
        md.append(f"| {r['id']} | {r['type']} | {r['font'] if r['type'] == 'text' else ''} | {r['ipadVsPc']} | {r['pcMinusIpadLTRB']} | {vm.get('ipad', '')} | {vm.get('pc', '')} | "
                  f"{(str(ch['ipad']) + ' / ' + str(ch['pc'])) if ch else ''} |")
    md += ["", f"ink: bbox delta {ink['bboxDelta']} pt, IoU {ink['iou']}, iPad ink px within 1 pt of PC ink {ink['ipadPxNearPc']}, "
           f"PC within 1 pt of iPad {ink['pcPxNearIpad']}", "",
           f"image: mean |diff| {stats['meanAbsDiff']}, px differing > 64: {stats['pxDiffOver64Pct']} %, global shift {stats['globalShiftPx']} px", "",
           "FAILS: " + ("; ".join(fails) if fails else "none")]
    (out / "report.md").write_text("\n".join(md) + "\n")
    print("\n".join(md))
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
