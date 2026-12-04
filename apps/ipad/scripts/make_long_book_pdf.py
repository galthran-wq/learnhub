#!/usr/bin/env python3
"""Generate a large, text-heavy "textbook-like" PDF for the S1 ink/scroll spike.

Usage: python3 make_long_book_pdf.py OUT.pdf [PAGES=320]

Stdlib only, deterministic, no third-party content. Each page has a running
header, ~48 lines of justified-looking body text in Times (word salad from a
fixed vocabulary), a chapter heading every 12 pages, a vector figure with
curves every 5th page, a small code block every 7th page, and a page number.
The page number is also printed large and light in the top-right corner so
screenshots show which page is visible. Pages are US Letter (612x792 pt).
"""
import math
import random
import sys

W, H = 612, 792
VOCAB = ("the of and a to in is that for it as with was on be by this are or from at an which "
         "function value list string program variable loop return object class method module "
         "recursion iteration interpreter compiler syntax semantic error debugging exception "
         "dictionary tuple index slice sequence integer float boolean expression statement "
         "argument parameter scope frame stack heap memory reference mutable immutable "
         "algorithm complexity search sort graph tree node edge path proof lemma theorem "
         "definition example exercise chapter section figure table equation derivative integral "
         "limit series converge bound estimate probability random variable distribution").split()


def esc(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def sentence(rng: random.Random, n: int) -> str:
    words = [rng.choice(VOCAB) for _ in range(n)]
    words[0] = words[0].capitalize()
    return " ".join(words) + "."


def body_lines(rng: random.Random, count: int, chars: int = 92):
    text = " ".join(sentence(rng, rng.randint(6, 16)) for _ in range(count * 2))
    lines, cur = [], ""
    for w in text.split():
        if len(cur) + len(w) + 1 > chars:
            lines.append(cur)
            cur = w
            if len(lines) == count:
                break
        else:
            cur = f"{cur} {w}" if cur else w
    return lines


def page_stream(n: int, total: int) -> bytes:
    rng = random.Random(n)
    ops = []
    chapter = (n - 1) // 12 + 1
    # running header + rule
    ops.append(f"BT /F2 9 Tf 0.35 0.35 0.35 rg 72 752 Td (Chapter {chapter}. Notes on programs and proofs) Tj ET")
    ops.append("0.6 0.6 0.6 RG 0.5 w 72 746 m 540 746 l S")
    # big light page marker for screenshots
    ops.append(f"BT /F2 40 Tf 0.82 0.85 0.92 rg 470 700 Td (p.{n}) Tj ET")
    y = 715
    if (n - 1) % 12 == 0:
        ops.append(f"BT /F2 22 Tf 0 0 0 rg 72 {y - 20} Td (Chapter {chapter}) Tj ET")
        ops.append(f"BT /F1 14 Tf 0.1 0.1 0.1 rg 72 {y - 42} Td ({esc(sentence(rng, 5)[:-1])}) Tj ET")
        y -= 70
    figure = n % 5 == 0
    code = n % 7 == 0
    n_lines = 48 - (14 if figure else 0) - (6 if code else 0) - (6 if (n - 1) % 12 == 0 else 0)
    lines = body_lines(rng, n_lines)
    ops.append(f"BT /F1 10.5 Tf 0 0 0 rg 13 TL 72 {y} Td")
    for i, line in enumerate(lines):
        if figure and i == n_lines // 2:
            break
        ops.append(f"({esc(line)}) Tj T*")
        y -= 13
    ops.append("ET")
    if figure:
        fy = y - 170
        ops.append(f"0.95 0.95 0.97 rg 110 {fy} 392 160 re f 0.3 0.3 0.4 RG 0.8 w 110 {fy} 392 160 re S")
        # axes + a couple of curves
        ops.append(f"0 0 0 RG 0.7 w 130 {fy + 20} m 490 {fy + 20} l S 130 {fy + 20} m 130 {fy + 150} l S")
        for k, (r, g, b) in enumerate([(0.1, 0.3, 0.8), (0.8, 0.3, 0.1)]):
            pts = [(130 + t * 3.6, fy + 85 + 55 * math.sin(t / (8 + 4 * k) + n) * math.exp(-t / 140))
                   for t in range(0, 101)]
            path = f"{pts[0][0]:.2f} {pts[0][1]:.2f} m " + " ".join(f"{x:.2f} {yy:.2f} l" for x, yy in pts[1:])
            ops.append(f"{r} {g} {b} RG 1.2 w {path} S")
        ops.append(f"BT /F2 9 Tf 0 0 0 rg 110 {fy - 14} Td (Figure {chapter}.{n % 12}: damped oscillation, two parameters.) Tj ET")
        y = fy - 30
        ops.append(f"BT /F1 10.5 Tf 0 0 0 rg 13 TL 72 {y} Td")
        for line in lines[n_lines // 2:]:
            ops.append(f"({esc(line)}) Tj T*")
            y -= 13
        ops.append("ET")
    if code:
        y -= 8
        ops.append(f"0.94 0.94 0.94 rg 72 {y - 70} 468 74 re f")
        ops.append(f"BT /F3 9.5 Tf 0.1 0.1 0.1 rg 11.5 TL 80 {y - 10} Td")
        for cl in ["def fib(n):", "    if n < 2:", "        return n",
                   "    return fib(n - 1) + fib(n - 2)", f"print(fib({n % 30}))"]:
            ops.append(f"({esc(cl)}) Tj T*")
        ops.append("ET")
    ops.append(f"BT /F1 10 Tf 0 0 0 rg 300 40 Td ({n}) Tj ET")
    return "\n".join(ops).encode("latin-1")


def build(total: int) -> bytes:
    objs = []

    def add(body: bytes) -> int:
        objs.append(body)
        return len(objs)

    f1 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>")
    f2 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
    f3 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>")
    pages = add(b"")
    kids = []
    for n in range(1, total + 1):
        s = page_stream(n, total)
        c = add(b"<< /Length %d >>\nstream\n" % len(s) + s + b"\nendstream")
        kids.append(add(b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %d %d] "
                        b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R /F3 %d 0 R >> >> /Contents %d 0 R >>"
                        % (pages, W, H, f1, f2, f3, c)))
    objs[pages - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (
        b" ".join(b"%d 0 R" % k for k in kids), total)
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
    total = int(sys.argv[2]) if len(sys.argv) > 2 else 320
    with open(sys.argv[1], "wb") as f:
        f.write(build(total))
