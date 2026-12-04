"""Source PDFs for the tutor: a small local cache of the blobs, per-page geometry for quote rects, page renders.

PDFium (pypdfium2) is not thread-safe: every call goes through `sources._pdfium_lock`.
"""

from __future__ import annotations

import asyncio
import ctypes
import io
import json
import os
import threading
from collections import OrderedDict
from pathlib import Path

import pypdfium2 as pdfium
import pypdfium2.raw as R

from ..sources import _pdfium_lock
from .quotes import DocText, Geometry

MAX_CACHED_PDFS = 6


def to_display(x: float, y: float, cb: tuple, rot: int) -> tuple[float, float]:
    """PDF user space -> display space (CropBox-relative, /Rotate applied, top-left origin), in pt."""
    left, bottom, right, top = cb
    w, h = right - left, top - bottom
    u, v = x - left, top - y
    if rot == 90:
        return h - v, u
    if rot == 180:
        return w - u, h - v
    if rot == 270:
        return v, w - u
    return u, v


def page_geometry(doc: pdfium.PdfDocument, p: int, canonical: str) -> Geometry:
    """Boxes and font-change boundaries for each char of the canonical page text.

    The canonical text (`get_text_bounded`, cleaned) and PDFium's char stream differ in generated whitespace, so the
    two are aligned greedily on non-space chars."""
    page = doc[p]
    tp = page.get_textpage()
    try:
        cb, rot = page.get_bbox(), page.get_rotation()  # the effective CropBox (inherited, clipped to MediaBox)
        n = tp.count_chars()
        chars, boxes, sizes, origins = [], [], [], []
        lft, rgt, bot, top = (ctypes.c_double() for _ in range(4))
        ox, oy = ctypes.c_double(), ctypes.c_double()
        for i in range(n):
            u = R.FPDFText_GetUnicode(tp.raw, i)
            chars.append(chr(u) if 0 < u < 0x110000 else "\0")
            if R.FPDFText_GetCharBox(tp.raw, i, lft, rgt, bot, top) and rgt.value > lft.value:
                x0, y0 = to_display(lft.value, top.value, cb, rot)
                x1, y1 = to_display(rgt.value, bot.value, cb, rot)
                boxes.append((min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)))
            else:
                boxes.append(None)
            sizes.append(R.FPDFText_GetFontSize(tp.raw, i))
            R.FPDFText_GetCharOrigin(tp.raw, i, ox, oy)
            origins.append((ox.value, oy.value))
    finally:
        tp.close()
        page.close()
    out_boxes: list = [None] * len(canonical)
    breaks: set[int] = set()
    j, prev = 0, None
    for i, c in enumerate(canonical):
        if c.isspace():
            if c == "\n":
                prev = None
            continue
        k = j
        limit = min(n, j + 64)
        while k < limit and chars[k] != c:
            k += 1
        if k >= limit:
            continue
        j = k + 1
        out_boxes[i] = boxes[k]
        if prev is not None and boxes[k] is not None:
            s0, s1 = sizes[prev], sizes[k]
            dx = abs(origins[k][0] - origins[prev][0])
            dy = abs(origins[k][1] - origins[prev][1])
            if abs(s1 - s0) > 0.15 * max(s0, 1) or min(dx, dy) > 0.2 * max(s0, 1):
                breaks.add(i)
        prev = k
    return Geometry(out_boxes, breaks)


class Pdfs:
    """PDF bytes by sha256, fetched from the blob store into `<data_dir>/cache/pdf` (a few recent books)."""

    def __init__(self, state):
        self.st = state
        self.dir: Path = state.s.data_dir / "cache" / "pdf"
        self.docs: OrderedDict[str, pdfium.PdfDocument] = OrderedDict()
        self.texts: dict[tuple, DocText] = {}
        self.fetch_lock = asyncio.Lock()
        self.thread_lock = threading.Lock()

    async def path(self, sha: str) -> Path | None:
        p = self.dir / f"{sha}.pdf"
        if p.is_file():
            os.utime(p)
            return p
        async with self.fetch_lock:
            if p.is_file():
                return p
            try:
                await self.st.ensure_blobs()
                self.dir.mkdir(parents=True, exist_ok=True)
                tmp = self.dir / f".{sha}.part"
                await asyncio.to_thread(self.st.blobs.get_to_file, sha, tmp)
                os.replace(tmp, p)
            except Exception:
                return None
            files = sorted(self.dir.glob("*.pdf"), key=lambda f: f.stat().st_mtime)
            for old in files[:-MAX_CACHED_PDFS]:
                old.unlink(missing_ok=True)
                self.docs.pop(old.stem, None)
        return p

    def _doc(self, sha: str, path: Path) -> pdfium.PdfDocument:
        """Call with _pdfium_lock held."""
        d = self.docs.get(sha)
        if d is None:
            d = pdfium.PdfDocument(str(path))
            self.docs[sha] = d
            while len(self.docs) > 3:
                _, old = self.docs.popitem(last=False)
                old.close()
        else:
            self.docs.move_to_end(sha)
        return d

    async def doc_text(self, ws, source: str) -> tuple[DocText, dict]:
        """The quote index of a source (page texts from the repo, geometry from the PDF when available)."""
        got = ws.read(f"sources/{source}/source.json")
        if got is None:
            raise LookupError(f"no source {source!r}")
        meta = json.loads(got[0])
        if meta.get("status") != "ready":
            raise LookupError(f"source {source!r} is {meta.get('status')}")
        key = (ws.project, source, got[1])
        dt = self.texts.get(key)
        if dt is not None:
            return dt, meta
        texts = await asyncio.to_thread(_read_pages, ws.root / "sources" / source / "pages", meta.get("pages") or 0)
        path = await self.path(meta["sha256"]) if meta.get("sha256") else None

        geometry = None
        if path is not None:
            sha = meta["sha256"]

            def geometry(p: int) -> Geometry | None:
                with _pdfium_lock:
                    return page_geometry(self._doc(sha, path), p, texts[p])

        dt = DocText(texts, geometry)
        if len(self.texts) > 8:
            self.texts.pop(next(iter(self.texts)))
        self.texts[key] = dt
        return dt, meta

    async def verify(self, ws, source: str, quote: str, page: int | None, occurrence: int | None = None) -> dict:
        from .quotes import verify_quote

        dt, _ = await self.doc_text(ws, source)
        return await asyncio.to_thread(verify_quote, dt, quote, page, occurrence)

    async def render(
        self, ws, source: str, page: int, region: list[float] | None = None, max_px: int = 1568
    ) -> tuple[bytes, dict]:
        """A PNG of one page (display orientation), with the page's ink layer composited when there is one."""
        got = ws.read(f"sources/{source}/source.json")
        if got is None:
            raise LookupError(f"no source {source!r}")
        meta = json.loads(got[0])
        n = meta.get("pages") or 0
        if not 1 <= page <= n:
            raise LookupError(f"page {page} out of range 1..{n}")
        path = await self.path(meta["sha256"])
        if path is None:
            raise LookupError("the PDF is not available right now")
        ink = None
        width = len(str(n))
        for name in (f"{page:0{max(4, width)}d}.ink.png", f"{page:04d}.ink.png"):
            p = ws.root / "ink" / source / name
            if p.is_file():
                ink = p.read_bytes()
                break

        def work():
            from PIL import Image

            with _pdfium_lock:
                d = self._doc(meta["sha256"], path)
                pg = d[page - 1]
                try:
                    w, h = pg.get_size()
                    box = [0.0, 0.0, w, h]
                    if region and len(region) == 4:
                        x0, y0, x1, y1 = region
                        box = [max(0.0, min(x0, x1)), max(0.0, min(y0, y1)), min(w, max(x0, x1)), min(h, max(y0, y1))]
                        if box[2] - box[0] < 4 or box[3] - box[1] < 4:
                            box = [0.0, 0.0, w, h]
                    bw, bh = box[2] - box[0], box[3] - box[1]
                    scale = min(4.0, max_px / max(bw, bh))
                    img = pg.render(scale=scale, crop=(0, 0, 0, 0)).to_pil().convert("RGB")
                finally:
                    pg.close()
            if ink:
                try:
                    layer = Image.open(io.BytesIO(ink)).convert("RGBA").resize(img.size)
                    img = Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")
                except Exception:
                    pass
            if box != [0.0, 0.0, w, h]:
                img = img.crop(tuple(round(v * scale) for v in box))
            buf = io.BytesIO()
            img.save(buf, "PNG", optimize=True)
            return buf.getvalue(), {"page": page, "size_pt": [round(w, 2), round(h, 2)], "region": box,
                                    "px": list(img.size), "ink": bool(ink)}  # fmt: skip

        return await asyncio.to_thread(work)


def _read_pages(d: Path, n: int) -> list[str]:
    files = sorted(d.glob("*.txt")) if d.is_dir() else []
    texts = [f.read_text(encoding="utf-8", errors="replace") for f in files]
    if n and len(texts) < n:
        texts += [""] * (n - len(texts))
    return texts
