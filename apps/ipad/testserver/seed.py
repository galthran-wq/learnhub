"""Seeds the CI test server for the iPad tests: project `ci` with the sources `book`, `sample` and `markers`
(the ink alignment PDF, scripts/make_marker_pdf.py), and the note `notes/ink-align.md`: paragraphs with twelve teal
images (the markers the note ink tests draw under).

python3 -I seed.py http://localhost:8000 PASSWORD book.pdf sample.pdf markers.pdf
Uses the stdlib only.
"""

import json
import sys
import time
import urllib.error
import urllib.request
import uuid
import struct
import zlib


def call(base, method, path, token=None, body=None, headers=None):
    h = dict(headers or {})
    data = None
    if body is not None and not isinstance(body, bytes):
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    elif body is not None:
        data = body
    if token:
        h["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def upload(base, token, project, path, sid, title):
    boundary = "seed" + uuid.uuid4().hex
    with open(path, "rb") as f:
        pdf = f.read()
    parts = []
    for name, value in (("id", sid), ("title", title)):
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{sid}.pdf"\r\n'
        "Content-Type: application/pdf\r\n\r\n".encode()
        + pdf
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    st, out = call(base, "POST", f"/api/p/{project}/sources", token, b"".join(parts),
                   {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    assert st in (200, 202, 409), (st, out)


def teal_png(w=160, h=40):
    raw = b"".join(b"\x00" + bytes((0, 150, 150, 255)) * w for _ in range(h))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def put(base, token, path, body, ctype):
    st, out = call(base, "PUT", f"/api/p/ci/file/{path}", token, body, {"Content-Type": ctype, "If-None-Match": "*"})
    assert st in (200, 201, 412), (path, st, out)


def main():
    base, password, *pdfs = sys.argv[1:]
    for _ in range(90):
        try:
            if call(base, "GET", "/api/health")[0] == 200:
                break
        except OSError:
            pass
        time.sleep(1)
    st, out = call(base, "POST", "/api/auth/device", body={"password": password, "name": "seed"})
    assert st == 200, (st, out)
    token = json.loads(out)["token"]
    st, out = call(base, "POST", "/api/projects", token, {"title": "CI project", "id": "ci"})
    assert st in (201, 409), (st, out)
    ids = ["book", "sample", "markers"]
    titles = ["Study habits", "Sample pages", "Marker pages"]
    for path, sid, title in zip(pdfs, ids, titles, strict=False):
        upload(base, token, "ci", path, sid, title)
    for sid in ids[: len(pdfs)]:
        for _ in range(120):
            st, out = call(base, "GET", f"/api/p/ci/sources/{sid}", token)
            if st == 200 and json.loads(out).get("status") in ("ready", "error"):
                print(sid, json.loads(out).get("status"), json.loads(out).get("pages"))
                break
            time.sleep(0.5)
    put(base, token, "notes/ink-align.assets/teal.png", teal_png(), "image/png")
    parts = []
    for i in range(12):
        parts.append(f"Paragraph {2 * i + 1}: the note column is 720 px wide on every host, so ink lines up.")
        parts.append(f"![M{i + 1:02d}](ink-align.assets/teal.png)")
        parts.append(f"Paragraph {2 * i + 2}: text between the markers keeps them apart.")
    md = "---\ntitle: Ink alignment\n---\n\n" + "\n\n".join(parts) + "\n"
    put(base, token, "notes/ink-align.md", md.encode(), "text/markdown")
    print("seeded")


if __name__ == "__main__":
    main()
