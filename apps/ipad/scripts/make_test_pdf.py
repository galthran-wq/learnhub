#!/usr/bin/env python3
"""Generate a tiny multi-page test PDF (stdlib only, no copyrighted content).

Usage: python3 make_test_pdf.py OUT.pdf [PAGES]
Each page has a big page number, a coloured band and a grid, so screenshots
make it obvious which page is visible and that rendering works.
"""
import sys

def page_stream(n: int, total: int) -> bytes:
    colors = [(0.85, 0.2, 0.2), (0.2, 0.6, 0.25), (0.2, 0.35, 0.85), (0.8, 0.6, 0.1)]
    r, g, b = colors[(n - 1) % len(colors)]
    ops = [f"{r} {g} {b} rg 0 742 612 50 re f"]  # coloured header band
    ops.append("0.85 0.85 0.85 RG 0.5 w")
    for x in range(36, 612, 36):
        ops.append(f"{x} 36 m {x} 720 l S")
    for y in range(36, 721, 36):
        ops.append(f"36 {y} m 576 {y} l S")
    ops.append(f"BT /F1 28 Tf 1 1 1 rg 40 758 Td (learnhub test PDF) Tj ET")
    ops.append(f"BT /F1 120 Tf 0 0 0 rg 200 400 Td (p.{n}) Tj ET")
    ops.append(f"BT /F1 18 Tf 0 0 0 rg 60 300 Td (Page {n} of {total}. The quick brown fox jumps over the lazy dog.) Tj ET")
    ops.append(f"BT /F1 14 Tf 0.3 0.3 0.3 rg 60 270 Td (Quote anchor sample: spaced repetition beats massed practice.) Tj ET")
    return "\n".join(ops).encode()

def build(total: int) -> bytes:
    objs = []  # index i -> object number i+1
    def add(body: bytes) -> int:
        objs.append(body); return len(objs)
    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    kids = []
    page_objs = []
    for n in range(1, total + 1):
        s = page_stream(n, total)
        c = add(b"<< /Length %d >>\nstream\n" % len(s) + s + b"\nendstream")
        page_objs.append(add(b""))  # filled later
        kids.append((page_objs[-1], c))
    pages = add(b"")
    for pnum, c in kids:
        objs[pnum - 1] = (b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 612 792] "
                          b"/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>" % (pages, font, c))
    objs[pages - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (
        b" ".join(b"%d 0 R" % p for p, _ in kids), total)
    catalog = add(b"<< /Type /Catalog /Pages %d 0 R >>" % pages)
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for o in offsets:
        out += b"%010d 00000 n \n" % o
    out += b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, catalog, xref)
    return bytes(out)

if __name__ == "__main__":
    total = int(sys.argv[2]) if len(sys.argv) > 2 else 6
    with open(sys.argv[1], "wb") as f:
        f.write(build(total))
