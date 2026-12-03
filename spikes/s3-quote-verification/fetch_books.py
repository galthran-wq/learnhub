"""Download the S3 test PDFs into <repo>/.data/books/<name>/book.pdf and check sha256.

Usage: python -I fetch_books.py [--dest DIR] [name ...]
PDFs are never committed; .data/ is gitignored. Note: the arXiv and OpenStax URLs
may serve a newer revision over time, in which case the hash check fails loudly.
"""
import argparse
import hashlib
import json
import pathlib
import sys
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
DEFAULT_DEST = HERE.parent.parent / ".data" / "books"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", default=str(DEFAULT_DEST))
    ap.add_argument("names", nargs="*")
    args = ap.parse_args()
    books = json.loads((HERE / "books.json").read_text())
    ok = True
    for b in books:
        if args.names and b["name"] not in args.names:
            continue
        out = pathlib.Path(args.dest) / b["name"] / "book.pdf"
        if out.exists() and sha256(out) == b["sha256"]:
            print(f"{b['name']}: present, sha256 ok")
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        print(f"{b['name']}: downloading {b['url']}")
        req = urllib.request.Request(b["url"], headers={"User-Agent": "pdf-fetch/1.0"})
        tmp = out.with_suffix(".part")
        with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        got = sha256(tmp)
        if got != b["sha256"]:
            print(f"{b['name']}: SHA256 MISMATCH {got} (expected {b['sha256']}); kept as {tmp}")
            ok = False
            continue
        tmp.rename(out)
        print(f"{b['name']}: ok")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
