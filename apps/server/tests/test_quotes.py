"""Quote verification (0005, S3 rules) on generated test books, against the PDFium canonical text (0021).

The S3 corpus run (5 real books, 610 cases) is `spikes/s3-quote-verification/run_pdfium.py`; it needs the books
downloaded, so it isn't part of CI. These tests cover each rule on small generated PDFs.
"""

from tutor_util import upload_book

from learnhub.tutor.quotes import DocText, Q, clean_quote, display_text, strict_key, verify_quote

PAGES = [
    ["Introduction", "The quick brown fox jumps over the lazy dog near the riverbank.", "the end", "the end"],
    ["Second page", "Functions can call other functions, including them-", "selves; this is recursion.", "the end"],
    ["Third page", "A stack frame holds the local variables of one call,", "and the frames of all pending calls form"],
    ["the call stack that the interpreter keeps in memory.", "Footer"],
    ["Fifth page", "x + y is not the same as x - y in this book.", "The final sentence of the document is here."],
]


def verify(client, project, quote, page=None, occurrence=None):
    st = client.app.state.lh
    return client.portal.call(st.tutor.pdfs.verify, st.workspace(project), "q", quote, page, occurrence)


def test_rules_on_a_generated_book(client, project):
    meta = upload_book(client, project, PAGES, source_id="q", rotate={5: 90})

    r = verify(client, project, "The quick brown fox jumps over the lazy dog", 1)
    assert r["status"] == "ok" and r["page"] == 1 and r["occurrence"] == 1
    assert r["quote"] == "The quick brown fox jumps over the lazy dog"
    assert r["suffix"].startswith("near the riverbank")
    # offsets point into the canonical page text
    text = client.get(f"/api/p/{project}/file/sources/q/pages/0001.txt").text
    assert text[r["start"] : r["end"]] == "The quick brown fox jumps over the lazy dog"
    # rects: one line, inside the page, in display space (top-left origin): the line is near the top
    assert len(r["rects"]) == 1
    x0, y0, x1, y1 = r["rects"][0]
    assert 70 < x0 < 80 and x1 < 612 and 50 < y0 < y1 < 110

    # whitespace, case, quotes and dashes don't matter
    r = verify(client, project, "“the  QUICK brown fox —\njumps over the lazy dog”", 1)
    assert r["status"] == "ok"
    # a wrong page hint is corrected (specific quote)
    r = verify(client, project, "The quick brown fox jumps over the lazy dog", 3)
    assert r["status"] == "corrected" and r["page"] == 1 and r["corrected_from"] == 3
    # a short quote is not moved off the hinted page
    assert verify(client, project, "lazy dog", 3)["status"] == "not_found"
    # repeated on the page: ambiguous unless occurrence is given
    r = verify(client, project, "the end", 1)
    assert r["status"] == "ambiguous" and r["candidates"] == [{"page": 1, "count": 2}]
    r = verify(client, project, "the end", 1, occurrence=2)
    assert r["status"] == "ok" and r["occurrence"] == 2
    # the same short phrase on several pages, wrong hint: refused
    assert verify(client, project, "the end", 3)["status"] in ("not_found", "ambiguous")
    # a hyphenated line break is rejoined
    r = verify(client, project, "including themselves; this is recursion", 2)
    assert r["status"] == "ok" and len(r["rects"]) == 2
    # short quotes must match punctuation: x + y is not x - y
    r = verify(client, project, "as x - y in", 5)
    assert r["status"] == "ok" and r["quote"] == "as x - y in"
    assert verify(client, project, "as x * y in", 5)["status"] == "not_found"
    # made up: refused
    assert verify(client, project, "The slow green turtle crawls under the busy cat", 1)["status"] == "not_found"
    # ellipsis: head … tail, the anchor covers the whole passage
    r = verify(client, project, "A stack frame holds … pending calls form", 3)
    assert r["status"] == "ok" and r["quote"].startswith("A stack frame holds") and r["quote"].endswith("calls form")
    # across a page break
    r = verify(client, project, "and the frames of all pending calls form the call stack that the interpreter keeps", 3)
    assert r["status"] == "ok" and r["page"] == 3 and r["continued"]["page"] == 4
    # rotated page: rects in display space (page 5 is 792 x 612 when displayed)
    assert meta["sizes"][4] == [792, 612]
    r = verify(client, project, "The final sentence of the document is here", 5)
    assert r["status"] == "ok"
    for x0, y0, x1, y1 in r["rects"]:
        assert 0 <= x0 < x1 <= 792 and 0 <= y0 < y1 <= 612


def test_normalizer_units():
    assert Q("ﬁnal ‘quote’ — e.g.").skel == "finalquoteeg"
    assert clean_quote('"…the middle of it..."') == "the middle of it"
    assert strict_key("x − y") == strict_key("x - y") != strict_key("x + y")
    # Linux Libertine private-use glyphs (SICP) are decoded for matching and for the model
    assert display_text("e er") == "The fter"
    doc = DocText(["e procedure computes the greatest common divisor\n"])
    assert verify_quote(doc, "The procedure computes the greatest common divisor", 1)["status"] == "ok"
    # page numbers in the first or last lines don't break a match
    doc = DocText(["12\nsome words here and there on a page\n"])
    assert verify_quote(doc, "some words here and there", 1)["status"] == "ok"
    # word boundaries: "the set" never matches inside "the settings"
    doc = DocText(["open the settings and the set of tools\n"])
    r = verify_quote(doc, "the set", 1)
    assert r["status"] == "ok" and r["start"] == 22
