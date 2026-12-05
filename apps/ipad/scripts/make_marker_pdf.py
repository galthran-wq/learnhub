#!/usr/bin/env python3
"""Generate the marker test PDF for the ink alignment tests (stdlib only, no copyrighted content).

Usage: python3 make_marker_pdf.py OUT.pdf [PAGES]
Letter pages (612 x 792 pt). Every page has six teal boxes at fixed places (MarkerLayout in
learnhub/Shell/ShellDebug.swift: x = 72 + (k % 2) * 260, y = 110 + k * 105 from the top, 90 x 22 pt), a line of text
next to each, and the page number. The UI tests seed a magenta ink stroke under every box and measure, in
screenshots, how far the ink is from the box it was drawn under.
"""
import sys

W, H = 612, 792
BOXES = [(72 + (k % 2) * 260, 110 + k * 105, 90, 22) for k in range(6)]


def page_stream(n: int, total: int) -> bytes:
    ops = ["0 0.588 0.588 rg"]
    for x, y, w, h in BOXES:
        ops.append(f"{x} {H - y - h} {w} {h} re f")
    for k, (x, y, w, h) in enumerate(BOXES):
        tx = 72 + 260 if k % 2 == 0 else 72
        ops.append(f"BT /F1 11 Tf 0.2 0.2 0.2 rg {tx} {H - y - 15} Td (Marker {k + 1} on page {n}. Ink goes under the box.) Tj ET")
    ops.append(f"BT /F1 14 Tf 0 0 0 rg 72 {H - 60} Td (Marker page {n} of {total}) Tj ET")
    return "\n".join(ops).encode()


def build(total: int) -> bytes:
    objs = []

    def add(body: bytes) -> int:
        objs.append(body)
        return len(objs)

    font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    kids = []
    for n in range(1, total + 1):
        s = page_stream(n, total)
        c = add(b"<< /Length %d >>\nstream\n" % len(s) + s + b"\nendstream")
        kids.append((add(b""), c))
    pages = add(b"")
    for pnum, c in kids:
        objs[pnum - 1] = (b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %d %d] "
                          b"/Resources << /Font << /F1 %d 0 R >> >> /Contents %d 0 R >>" % (pages, W, H, font, c))
    objs[pages - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (b" ".join(b"%d 0 R" % p for p, _ in kids), total)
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
    total = int(sys.argv[2]) if len(sys.argv) > 2 else 8
    with open(sys.argv[1], "wb") as f:
        f.write(build(total))
