#!/usr/bin/env python3
"""Generate the S4 text test book (stdlib only, original text, no third-party content).

Usage: python3 make_book_pdf.py   (run from apps/ipad; writes three files)
  learnhub/Resources/book.pdf          12 pages of Helvetica prose, US Letter
  learnhub/web/fixture.js              quotes for the web panel's test buttons
  learnhubUITests/BookFixture.swift    the same quotes + expected rects for XCUITest

Expected rects are in "display page space" (S2): pt, origin top-left. They come from
the layout here plus the Helvetica AFM widths, so they are independent of PDFKit.
"""
import json, os

PAGES = 12
W, H = 612, 792
MARGIN = 72
SIZE = 11
LEAD = 15
TOP = 690

# Helvetica AFM widths (per 1000 em). "ﬁ" (fi) is drawn as the StandardEncoding ligature.
AFM = {" ": 278, "!": 278, "'": 222, ",": 278, "-": 333, ".": 278, ":": 278, ";": 278, "?": 556,
       "ﬁ": 500}
AFM.update({d: 556 for d in "0123456789"})
AFM.update(dict(zip("abcdefghijklmnopqrstuvwxyz",
                    [556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
                     556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500])))
AFM.update(dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ",
                    [667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
                     722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611])))

def width(s, size=SIZE):
    return sum(AFM[c] for c in s) * size / 1000.0

COMMON = [
    "Learning from books is slow when the reader only looks at the words once. A better habit is to stop after each section, close the book, and try to explain the main idea in your own words. The attempt shows at once which parts were understood and which were only recognised.",
    "Notes help most when they are written as questions rather than as copied sentences. A question forces the reader to retrieve the answer later, and that effort is what makes the memory durable.",
    "Highlights are cheap to make and easy to forget. They become useful when each one is tied to a reason: why does this sentence matter, and what would change if it were false?",
    "A tutor that can see the page can point at the exact passage that answers a question. That is the purpose of quote anchors: the tutor names the words, and the reader finds them on the page.",
    "Short daily sessions beat rare marathons. Ten focused minutes with a few well chosen problems usually teach more than an afternoon of passive rereading.",
    "When a proof feels obvious, try to write it down without looking. The gaps that appear are the parts that still need work, and they are rarely the parts that felt hard while reading.",
]
SPECIAL = {
    3: "Retrieval practice works because every successful recall makes the memory a little easier to find the next time it is needed, even after a long pause between two study sessions.",
    5: "Efﬁcient readers ﬁnd the ﬁrst diﬃcult paragraph and slow down there, instead of spreading the same speed over the whole chapter.".replace("ﬃ", "fﬁ"),
    7: "Spaced repetition beats massed practice when the goal is to remember for months rather than for tomorrow morning.",
    9: "Here the same phrase appears twice on one page. Only the prefix tells which one is meant, because the same phrase appears twice by design.",
}
TITLES = ["Reading", "Notes", "Recall", "Highlights", "Focus", "Proofs",
          "Spacing", "Anchors", "Ambiguity", "Practice", "Review", "Summary"]

def wrap(text, maxw):
    lines, cur = [], ""
    for word in text.split(" "):
        cand = word if not cur else cur + " " + word
        if width(cand) <= maxw:
            cur = cand
        else:
            lines.append(cur); cur = word
    if cur:
        lines.append(cur)
    return lines

def layout(n):
    """Return the body lines of page n as (text, baseline_y_pdf)."""
    paras = [f"Page {n} of {PAGES} of the learnhub reader test book."]
    if n in SPECIAL:
        paras.append(SPECIAL[n])
    k = n % len(COMMON)
    while sum(len(wrap(p, W - 2 * MARGIN)) + 1 for p in paras) < 30:
        paras.append(COMMON[k % len(COMMON)]); k += 1
    out, y = [], TOP
    for p in paras:
        for line in wrap(p, W - 2 * MARGIN):
            out.append((line, y)); y -= LEAD
        y -= LEAD // 2
    return out

def pdf_str(s):
    b = s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    return b.replace("ﬁ", "\\256")

def page_stream(n, lines):
    ops = ["0.93 0.95 1 rg 0 742 612 50 re f",
           f"BT /F2 18 Tf 0.1 0.2 0.5 rg 72 758 Td (Chapter {n}: {TITLES[n-1]}) Tj ET",
           f"BT /F1 9 Tf 0.4 0.4 0.4 rg 540 40 Td (p.{n}) Tj ET"]
    for text, y in lines:
        ops.append(f"BT /F1 {SIZE} Tf 0 0 0 rg {MARGIN} {y} Td ({pdf_str(text)}) Tj ET")
    return "\n".join(ops).encode("latin-1")

def build(pages):
    objs = []
    def add(body):
        objs.append(body); return len(objs)
    f1 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    f2 = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
    kids = []
    for n, lines in pages:
        s = page_stream(n, lines)
        c = add(b"<< /Length %d >>\nstream\n" % len(s) + s + b"\nendstream")
        kids.append((add(b""), c))
    root = add(b"")
    for p, c in kids:
        objs[p - 1] = (b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 612 792] "
                       b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> /Contents %d 0 R >>"
                       % (root, f1, f2, c))
    objs[root - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (
        b" ".join(b"%d 0 R" % p for p, _ in kids), len(kids))
    cat = add(b"<< /Type /Catalog /Pages %d 0 R >>" % root)
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offs = []
    for i, body in enumerate(objs, 1):
        offs.append(len(out)); out += b"%d 0 obj\n" % i + body + b"\nendobj\n"
    x = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for o in offs:
        out += b"%010d 00000 n \n" % o
    out += b"trailer\n<< /Size %d /Root %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, cat, x)
    return bytes(out)

def rects_for(lines, start_line, start_col, end_line, end_col):
    """Expected display-space rects [x0, x1, baselineY] per line of a span."""
    out = []
    for li in range(start_line, end_line + 1):
        text, y = lines[li]
        a = start_col if li == start_line else 0
        b = end_col if li == end_line else len(text)
        out.append([round(MARGIN + width(text[:a]), 2), round(MARGIN + width(text[:b]), 2), H - y])
    return out

def find_in_line(lines, needle, nth=1):
    hits = [(i, l[0].find(needle)) for i, l in enumerate(lines) if needle in l[0]]
    flat = []
    for i, l in enumerate(lines):
        start = 0
        while (j := l[0].find(needle, start)) >= 0:
            flat.append((i, j)); start = j + 1
    i, j = flat[nth - 1]
    return i, j, i, j + len(needle)

def main():
    pages = [(n, layout(n)) for n in range(1, PAGES + 1)]
    L = dict(pages)
    q = []
    # Q1: inside one line
    i, a, _, b = find_in_line(L[3], "every successful recall makes")
    q.append(dict(name="q1", page=3, exact="every successful recall makes", rects=rects_for(L[3], i, a, i, b)))
    # Q2: last 3 words of the first line of the p.3 special paragraph + first 3 words of the next
    si = next(k for k, (t, _) in enumerate(L[3]) if t.startswith("Retrieval practice"))
    l0, l1 = L[3][si][0], L[3][si + 1][0]
    head = " ".join(l0.split(" ")[-3:]); tail = " ".join(l1.split(" ")[:3])
    q.append(dict(name="q2_linebreak", page=3, exact=head + " " + tail,
                  rects=rects_for(L[3], si, len(l0) - len(head), si + 1, len(tail))))
    # Q3: case, punctuation and whitespace differ from the page
    i, a, _, b = find_in_line(L[7], "Spaced repetition beats massed practice")
    q.append(dict(name="q3_variant", page=7, exact="SPACED  repetition -- beats\nmassed practice!",
                  rects=rects_for(L[7], i, a, i, b)))
    # Q4: ligatures in the PDF (fi glyph), plain ASCII in the quote
    ex = "Efﬁcient readers ﬁnd the ﬁrst"
    i, a, _, b = find_in_line(L[5], ex)
    q.append(dict(name="q4_ligature", page=5, exact=ex.replace("ﬁ", "fi"), rects=rects_for(L[5], i, a, i, b)))
    # Q5: ambiguous phrase, disambiguated by prefix -> the 2nd occurrence
    i, a, _, b = find_in_line(L[9], "the same phrase appears twice", nth=2)
    q.append(dict(name="q5_prefix", page=9, exact="the same phrase appears twice", prefix="meant, because",
                  rects=rects_for(L[9], i, a, i, b)))
    q.append(dict(name="q6_ambiguous", page=9, exact="the same phrase appears twice", rects=None))
    q.append(dict(name="bogus", page=3, exact="purple elephants compose sonnets about quantum gardening", rects=None))
    for x in q:
        x.setdefault("prefix", None)

    with open("learnhub/Resources/book.pdf", "wb") as f:
        f.write(build(pages))
    with open("learnhub/web/fixture.js", "w") as f:
        f.write("// Generated by scripts/make_book_pdf.py. Do not edit.\n")
        f.write("window.FIXTURE = " + json.dumps({"pageCount": PAGES, "quotes": q}, indent=1) + ";\n")
    sw = ["// Generated by scripts/make_book_pdf.py. Do not edit.",
          "// rects: [x0, x1, baselineY] per line, display page space (pt, top-left origin).",
          "struct FixtureQuote { let name: String; let page: Int; let exact: String; let rects: [[Double]]? }",
          "enum BookFixture {", f"    static let pageCount = {PAGES}", "    static let quotes: [FixtureQuote] = ["]
    for x in q:
        r = "nil" if x["rects"] is None else json.dumps(x["rects"])
        sw.append(f'        FixtureQuote(name: {json.dumps(x["name"])}, page: {x["page"]}, '
                  f'exact: {json.dumps(x["exact"])}, rects: {r}),')
    sw += ["    ]", "    static func quote(_ name: String) -> FixtureQuote { quotes.first { $0.name == name }! }", "}"]
    with open("learnhubUITests/BookFixture.swift", "w") as f:
        f.write("\n".join(sw) + "\n")
    for x in q:
        print(x["name"], x["page"], repr(x["exact"]), x["rects"])

if __name__ == "__main__":
    main()
