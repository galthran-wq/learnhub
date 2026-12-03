"""Generate synthetic edge-case PDF pages for spike S2.

Each page gets three upright (as displayed) paragraphs of unique text placed
in display space, then its MediaBox / CropBox / Rotate are overwritten with
exact raw values. Content is shifted with a `cm` so it follows the MediaBox
origin. Output: synthetic/synthetic.pdf + synthetic/pages.json (the specs).

Run: .venv/bin/python -I make_synthetic.py
"""
import json
import pathlib

import pymupdf

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE / "synthetic"

# name, MediaBox [x0 y0 x1 y1] (PDF user space), CropBox or None, Rotate
PAGES = [
    ("plain-letter", [0, 0, 612, 792], None, 0),
    ("cropbox-inset", [0, 0, 612, 792], [72, 90, 540, 720], 0),
    ("mediabox-neg-origin", [-100, -200, 512, 592], None, 0),
    ("landscape", [0, 0, 792, 612], None, 0),
    ("odd-size", [0, 0, 333.33, 500.5], None, 0),
    ("rotate90", [0, 0, 612, 792], None, 90),
    ("rotate180", [0, 0, 612, 792], None, 180),
    ("rotate270", [0, 0, 612, 792], None, 270),
    ("rotate90-cropbox-neg-origin", [-50, -50, 562, 742], [0, 20, 500, 700], 90),
    ("rotate270-landscape-cropbox", [0, 0, 792, 612], [36, 30, 750, 580], 270),
    ("cropbox-exceeds-mediabox", [0, 0, 400, 500], [-20, -20, 450, 550], 0),
    ("ligatures-hyphens", [0, 0, 612, 792], None, 0),
    ("two-column-justified", [0, 0, 612, 792], None, 0),
]

LOREM = ("Transformers replace recurrence with attention, so every position can "
         "attend to every other position in a constant number of sequential "
         "operations. The encoder maps an input sequence of symbol "
         "representations to a sequence of continuous representations, and the "
         "decoder then generates an output sequence one element at a time. ")

WORDS = {
    "a": "alpha amber anchor archive",
    "b": "beacon bramble brisk",
    "c": "cobalt copper crimson",
}


def paragraphs(name, idx):
    """Three paragraphs: (display rect fraction, html)."""
    tag = f"P{idx:02d}"
    if name == "two-column-justified":
        col = "<p style='text-align:justify'>{} {}</p>"
        return [
            ((0.08, 0.08, 0.48, 0.92), col.format(f"{tag} left column:", LOREM * 3)),
            ((0.52, 0.08, 0.92, 0.92), col.format(f"{tag} right column:",
                                                   LOREM.replace("Transformers", "Attention layers") * 3)),
        ]
    if name == "ligatures-hyphens":
        return [
            ((0.10, 0.08, 0.90, 0.40),
             f"<p>{tag} ligatures: The official office staff affirms the efficient "
             "flow of fluffy waffles; first finish the final floor fittings, then "
             "shuffle the difficult afflictions offstage.</p>"),
            ((0.10, 0.42, 0.55, 0.75),
             f"<p>{tag} hyphens: a carefully hyphen-<br>ated paragraph shows how "
             "every reader treats bro-<br>ken words, pseudo-<br>random line breaks "
             "and a real two-<br>column compound.</p>"),
            ((0.58, 0.42, 0.92, 0.75),
             f"<p>{tag} math: f(x) = x² + 3x − 1, ∑ a<sub>i</sub> ≤ π · e, "
             "and the integral ∫ g(t) dt = 42.</p>"),
        ]
    return [
        ((0.08, 0.06, 0.62, 0.30),
         f"<p>{tag} {name} top-left: the {WORDS['a']} paragraph wraps across "
         "several lines so that quotes can span a line break near the margin.</p>"),
        ((0.30, 0.40, 0.92, 0.62),
         f"<p>{tag} {name} center: {WORDS['b']} words sit in the middle of the "
         "displayed page, offset from both edges by an irregular amount.</p>"),
        ((0.45, 0.74, 0.95, 0.95),
         f"<p>{tag} {name} bottom-right: {WORDS['c']} closes the page with a "
         "final sentence placed near the lower right corner.</p>"),
    ]


def display_to_unrotated_tl(X, Y, cw, ch, rot):
    """Display point (top-left origin of the rotated CropBox) -> unrotated
    top-left point relative to the CropBox."""
    if rot == 0:
        return X, Y
    if rot == 90:
        return Y, ch - X
    if rot == 180:
        return cw - X, ch - Y
    if rot == 270:
        return cw - Y, X
    raise ValueError(rot)


def main():
    OUT.mkdir(exist_ok=True)
    doc = pymupdf.open()
    css = "p { font-family: serif; font-size: 12pt; line-height: 1.35; margin: 0 }"
    specs = []
    for idx, (name, mb, cb, rot) in enumerate(PAGES, start=1):
        mx0, my0, mx1, my1 = mb
        W, H = mx1 - mx0, my1 - my0
        page = doc.new_page(width=W, height=H)
        eff = cb or mb
        # effective crop = CropBox ∩ MediaBox (PDF 32000 §14.11.2)
        ex0, ey0 = max(eff[0], mx0), max(eff[1], my0)
        ex1, ey1 = min(eff[2], mx1), min(eff[3], my1)
        cw, ch = ex1 - ex0, ey1 - ey0
        dw, dh = (ch, cw) if rot in (90, 270) else (cw, ch)
        for (fx0, fy0, fx1, fy1), html in paragraphs(name, idx):
            corners = [display_to_unrotated_tl(X, Y, cw, ch, rot)
                       for X, Y in ((fx0 * dw, fy0 * dh), (fx1 * dw, fy1 * dh))]
            xs = [c[0] for c in corners]
            ys = [c[1] for c in corners]
            # unrotated-TL (crop-relative) -> pymupdf coords of the 0-origin page
            r = pymupdf.Rect(min(xs) + (ex0 - mx0), min(ys) + (my1 - ey1),
                             max(xs) + (ex0 - mx0), max(ys) + (my1 - ey1))
            page.insert_htmlbox(r, html, css=css, rotate=rot)
        # visible frame of the effective crop box (helps eyeballing renders)
        page.draw_rect(pymupdf.Rect(ex0 - mx0 + 2, my1 - ey1 + 2,
                                    ex1 - mx0 - 2, my1 - ey0 - 2),
                       color=(0.6, 0.6, 0.6), width=0.5)
        specs.append({"index": idx - 1, "name": name, "mediabox": mb,
                      "cropbox": cb, "rotate": rot})

    doc.save(OUT / "tmp.pdf", garbage=3, deflate=True)
    doc.close()

    # Pass 2: shift content to the MediaBox origin and write raw boxes.
    doc = pymupdf.open(OUT / "tmp.pdf")
    for spec, page in zip(specs, doc):
        mx0, my0, mx1, my1 = spec["mediabox"]
        page.clean_contents()
        cx = page.get_contents()[0]
        stream = doc.xref_stream(cx)
        if mx0 or my0:
            stream = f"q 1 0 0 1 {mx0:g} {my0:g} cm\n".encode() + stream + b"\nQ\n"
        doc.update_stream(cx, stream)
        x = page.xref
        doc.xref_set_key(x, "MediaBox", f"[{mx0:g} {my0:g} {mx1:g} {my1:g}]")
        if spec["cropbox"]:
            c = spec["cropbox"]
            doc.xref_set_key(x, "CropBox", f"[{c[0]:g} {c[1]:g} {c[2]:g} {c[3]:g}]")
        else:
            doc.xref_set_key(x, "CropBox", "null")
        doc.xref_set_key(x, "Rotate", str(spec["rotate"]) if spec["rotate"] else "null")
    doc.save(OUT / "synthetic.pdf", garbage=3, deflate=True)
    doc.close()
    (OUT / "tmp.pdf").unlink()
    (OUT / "pages.json").write_text(json.dumps(specs, indent=1) + "\n")
    print(f"wrote {OUT/'synthetic.pdf'} ({len(specs)} pages)")


if __name__ == "__main__":
    main()
