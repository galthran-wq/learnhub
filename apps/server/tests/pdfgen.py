"""A tiny PDF writer for tests: text pages (Helvetica), optional /Rotate and an outline (TOC)."""


def _esc(s: str) -> str:
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(pages: list[list[str]], toc: list[tuple[str, int]] = (), rotate: dict[int, int] | None = None,
             size: tuple[float, float] = (612, 792), title: str | None = None,
             drawings: dict[int, tuple[float, float, float, float]] | None = None) -> bytes:  # fmt: skip
    """pages: lines of text per page. toc: (title, 1-based page). rotate: {1-based page: degrees}.
    drawings: {1-based page: (x, y, w, h)}: a vector figure of 20 boxes there."""
    rotate = rotate or {}
    drawings = drawings or {}
    n = len(pages)
    objs: dict[int, bytes] = {}
    # 1 catalog, 2 pages, 3 font, 4 outlines, 5 info, then per page: page obj, content obj; then outline items
    page_ids = [6 + 2 * i for i in range(n)]
    item_ids = [6 + 2 * n + i for i in range(len(toc))]
    cat = b"<< /Type /Catalog /Pages 2 0 R"
    if toc:
        cat += b" /Outlines 4 0 R"
    objs[1] = cat + b" >>"
    objs[2] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (b" ".join(b"%d 0 R" % p for p in page_ids), n)
    objs[3] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
    if toc:
        objs[4] = b"<< /Type /Outlines /First %d 0 R /Last %d 0 R /Count %d >>" % (item_ids[0], item_ids[-1], len(toc))
    objs[5] = b"<< /Title (%s) >>" % _esc(title or "").encode() if title else b"<< >>"
    for i, lines in enumerate(pages):
        pid, cid = page_ids[i], page_ids[i] + 1
        ops = ["BT", "/F1 12 Tf", "14 TL", "72 720 Td"]
        for ln in lines:
            ops.append(f"({_esc(ln)}) Tj T*")
        ops.append("ET")
        if (i + 1) in drawings:  # a vector figure: a grid of stroked boxes in (x, y, w, h), PDF user space
            x, y, w, h = drawings[i + 1]
            for r in range(4):
                for c in range(5):
                    ops.append(f"{x + c * w / 5:.1f} {y + r * h / 4:.1f} {w / 5 - 4:.1f} {h / 4 - 4:.1f} re S")
        stream = "\n".join(ops).encode("latin-1")
        rot = b" /Rotate %d" % rotate[i + 1] if (i + 1) in rotate else b""
        objs[pid] = (
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %g %g] /Resources << /Font << /F1 3 0 R >> >> "
            b"/Contents %d 0 R%s >>" % (size[0], size[1], cid, rot)
        )
        objs[cid] = b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream)
    for k, (t, page) in enumerate(toc):
        d = b"<< /Title (%s) /Parent 4 0 R /Dest [%d 0 R /Fit]" % (_esc(t).encode(), page_ids[page - 1])
        if k > 0:
            d += b" /Prev %d 0 R" % item_ids[k - 1]
        if k < len(toc) - 1:
            d += b" /Next %d 0 R" % item_ids[k + 1]
        objs[item_ids[k]] = d + b" >>"
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for oid in sorted(objs):
        offsets[oid] = len(out)
        out += b"%d 0 obj\n%s\nendobj\n" % (oid, objs[oid])
    size_ = max(objs) + 1
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % size_
    for oid in range(1, size_):
        out += b"%010d 00000 n \n" % offsets[oid] if oid in offsets else b"0000000000 65535 f \n"
    out += b"trailer\n<< /Size %d /Root 1 0 R /Info 5 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (size_, xref)
    return bytes(out)
