import hashlib
import subprocess
import time

from pdfgen import make_pdf

PAGES = [
    ["Chapter 1: Building Abstractions", "Every powerful language has three mechanisms."],
    ["The elements of programming are", "primitive expressions and means of combination."],
    ["Rotated page with a quokka sentence"],
]


def wait_ready(client, project, sid, timeout=15):
    deadline = time.time() + timeout
    while time.time() < deadline:
        meta = client.get(f"/api/p/{project}/sources/{sid}").json()
        if meta["status"] != "processing":
            return meta
        time.sleep(0.05)
    raise AssertionError("extraction did not finish")


def upload(client, project, pdf: bytes, **form):
    return client.post(
        f"/api/p/{project}/sources", files={"file": ("sicp-book.pdf", pdf, "application/pdf")}, data=form
    )


def test_upload_extracts_pages_sizes_toc(client, project, settings):
    pdf = make_pdf(PAGES, toc=[("Chapter 1", 1), ("Elements", 2)], rotate={3: 90}, title="Structure and Interpretation")
    sha = hashlib.sha256(pdf).hexdigest()
    r = upload(client, project, pdf)
    assert r.status_code == 202, r.text
    meta = r.json()
    assert meta["id"] == "sicp-book" and meta["sha256"] == sha and meta["status"] == "processing"
    assert meta["blob"] == f"/api/blobs/{sha}"

    meta = wait_ready(client, project, "sicp-book")
    assert meta["status"] == "ready", meta
    assert meta["title"] == "Structure and Interpretation"  # from the PDF metadata (no title given)
    assert meta["pages"] == 3
    assert meta["sizes"] == [[612, 792], [612, 792], [792, 612]]  # display size, /Rotate applied
    assert meta["toc"] == [{"title": "Chapter 1", "page": 1, "level": 1}, {"title": "Elements", "page": 2, "level": 1}]

    page2 = client.get(f"/api/p/{project}/file/sources/sicp-book/pages/0002.txt").text
    assert page2 == "The elements of programming are\nprimitive expressions and means of combination.\n"
    # the text is in the repo and committed: greppable with git grep
    root = settings.repos_dir / project
    out = subprocess.run(["git", "-C", str(root), "grep", "-l", "quokka"], capture_output=True, text=True).stdout
    assert out.strip() == "sources/sicp-book/pages/0003.txt"
    assert not list(root.rglob("*.pdf"))  # PDF bytes are not in git
    msg = client.get(f"/api/p/{project}/history").json()["commits"][0]["message"]
    assert msg == "you: add source sicp-book"

    listed = client.get(f"/api/p/{project}/sources").json()
    assert [s["id"] for s in listed] == ["sicp-book"] and "sizes" not in listed[0]

    # blobs: immutable, long cache, ranges
    b = client.get(f"/api/blobs/{sha}")
    assert b.status_code == 200 and b.content == pdf
    assert "immutable" in b.headers["cache-control"] and "max-age=31536000" in b.headers["cache-control"]
    assert b.headers["content-type"] == "application/pdf"
    rr = client.get(f"/api/blobs/{sha}", headers={"Range": "bytes=0-7"})
    assert rr.status_code == 206 and rr.content == pdf[:8]
    assert rr.headers["content-range"] == f"bytes 0-7/{len(pdf)}"
    assert client.get(f"/api/blobs/{sha}", headers={"Range": "bytes=-5"}).content == pdf[-5:]
    assert client.get(f"/api/blobs/{sha}", headers={"If-None-Match": f'"{sha}"'}).status_code == 304
    assert client.get(f"/api/blobs/{'0' * 64}").status_code == 404


def test_duplicate_and_title(client, project):
    pdf = make_pdf([["one page"]])
    r = upload(client, project, pdf, title="My Book")
    assert r.json()["id"] == "my-book"
    wait_ready(client, project, "my-book")
    again = upload(client, project, pdf, title="Other")
    assert again.status_code == 200 and again.json()["existing"] and again.json()["id"] == "my-book"
    other = upload(client, project, make_pdf([["another"]]), title="My Book")
    assert other.json()["id"] == "my-book-2"
    assert wait_ready(client, project, "my-book-2")["title"] == "My Book"


def test_rejects_non_pdf(client, project):
    r = client.post(f"/api/p/{project}/sources", files={"file": ("x.pdf", b"hello", "application/pdf")})
    assert r.status_code == 415


def test_broken_pdf_marks_error(client, project):
    r = upload(client, project, b"%PDF-1.4\nthis is not really a pdf")
    assert r.status_code == 202
    meta = wait_ready(client, project, r.json()["id"])
    assert meta["status"] == "error" and meta["error"]


def test_blob_requires_login(anon):
    assert anon.get(f"/api/blobs/{'a' * 64}").status_code == 401
