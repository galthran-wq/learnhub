"""Source PDFs for the tutor: a small local cache of the blobs, per-page geometry for quote rects, page renders.

PDFium (pypdfium2) is not thread-safe: every call goes through `sources._pdfium_lock`.
"""

from __future__ import annotations

import asyncio
import ctypes
import hashlib
import io
import json
import os
import re
import threading
from collections import OrderedDict
from pathlib import Path

import pypdfium2 as pdfium
import pypdfium2.raw as R

from ..sources import _pdfium_lock
from .quotes import DocText, Geometry

MAX_CACHED_PDFS = 6
RENDER_PX = 1400  # the long side of a page render, px (a crop is rendered sharper, up to 4x)
RENDER_CACHE_BYTES = 48 * 1024 * 1024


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
        self.render_cache: OrderedDict[tuple, tuple[bytes, dict]] = OrderedDict()
        self.render_bytes = 0
        self.figure_cache: dict[tuple, dict | None] = {}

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

    async def _open(self, ws, source: str) -> tuple[dict, Path]:
        got = ws.read(f"sources/{source}/source.json")
        if got is None:
            raise LookupError(f"no source {source!r}")
        meta = json.loads(got[0])
        if not meta.get("sha256"):
            raise LookupError("the PDF is not available right now")
        path = await self.path(meta["sha256"])
        if path is None:
            raise LookupError("the PDF is not available right now")
        return meta, path

    async def figures(self, ws, source: str, page: int) -> dict | None:
        """What a page holds besides text (`page_figures`), cached per book and page. None when unknown."""
        try:
            meta, path = await self._open(ws, source)
        except LookupError:
            return None
        n = meta.get("pages") or 0
        if not 1 <= page <= n:
            return None
        key = (meta["sha256"], page)
        if key in self.figure_cache:
            return self.figure_cache[key]
        text = ""
        tp = ws.root / "sources" / source / "pages" / f"{page:0{max(4, len(str(n)))}d}.txt"
        if tp.is_file():
            text = tp.read_text(encoding="utf-8", errors="replace")

        def work():
            with _pdfium_lock:
                return page_figures(self._doc(meta["sha256"], path), page - 1, text)

        try:
            info = await asyncio.to_thread(work)
        except Exception:
            info = None
        if len(self.figure_cache) > 4000:
            self.figure_cache.pop(next(iter(self.figure_cache)))
        self.figure_cache[key] = info
        return info

    async def render(
        self, ws, source: str, page: int, region: list[float] | None = None, max_px: int = RENDER_PX
    ) -> tuple[bytes, dict]:
        """A PNG of one page (display orientation), with the page's ink layer composited when there is one.

        `region` is [x, y, w, h] as fractions of the page (top-left origin): that part is cropped and rendered at a
        higher resolution (up to 4x, 288 dpi). The long side of the image is about `max_px`. Renders are cached."""
        meta, path = await self._open(ws, source)
        n = meta.get("pages") or 0
        if not 1 <= page <= n:
            raise LookupError(f"page {page} out of range 1..{n}")
        ink = None
        width = len(str(n))
        for name in (f"{page:0{max(4, width)}d}.ink.png", f"{page:04d}.ink.png"):
            p = ws.root / "ink" / source / name
            if p.is_file():
                ink = p.read_bytes()
                break
        box = norm_region(region)
        key = (meta["sha256"], page, tuple(round(v, 4) for v in box), max_px,
               hashlib.sha256(ink).hexdigest() if ink else None)  # fmt: skip
        hit = self.render_cache.get(key)
        if hit is not None:
            self.render_cache.move_to_end(key)
            return hit[0], {**hit[1], "cached": True}

        def work():
            from PIL import Image

            with _pdfium_lock:
                d = self._doc(meta["sha256"], path)
                pg = d[page - 1]
                try:
                    w, h = pg.get_size()
                    bw, bh = box[2] * w, box[3] * h
                    scale = min(4.0, max_px / max(bw, bh, 1.0))
                    img = pg.render(scale=scale, crop=(0, 0, 0, 0)).to_pil().convert("RGB")
                finally:
                    pg.close()
            if ink:
                try:
                    layer = Image.open(io.BytesIO(ink)).convert("RGBA").resize(img.size)
                    img = Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")
                except Exception:
                    pass
            if box != FULL:
                W, H = img.size
                img = img.crop((round(box[0] * W), round(box[1] * H), round((box[0] + box[2]) * W),
                                round((box[1] + box[3]) * H)))  # fmt: skip
            buf = io.BytesIO()
            img.save(buf, "PNG", optimize=True)
            info = {"page": page, "size_pt": [round(w, 2), round(h, 2)], "region": [round(v, 4) for v in box],
                    "px": list(img.size), "ink": bool(ink)}  # fmt: skip
            return buf.getvalue(), info

        png, info = await asyncio.to_thread(work)
        self.render_cache[key] = (png, info)
        self.render_bytes += len(png)
        while self.render_bytes > RENDER_CACHE_BYTES and len(self.render_cache) > 1:
            _, (old, _) = self.render_cache.popitem(last=False)
            self.render_bytes -= len(old)
        return png, info


FULL = [0.0, 0.0, 1.0, 1.0]


def norm_region(region) -> list[float]:
    """[x, y, w, h] fractions of the page, clamped; the whole page for None, a malformed or a tiny region."""
    try:
        x, y, w, h = (float(v) for v in region)
    except (TypeError, ValueError):
        return list(FULL)
    x, y = min(max(x, 0.0), 1.0), min(max(y, 0.0), 1.0)
    w, h = min(max(w, 0.0), 1.0 - x), min(max(h, 0.0), 1.0 - y)
    if w < 0.03 or h < 0.03:
        return list(FULL)
    return [x, y, w, h]


CAPTION = re.compile(
    r"^\s*((?:Figure|Fig\.|Table|Diagram|Chart|Plate|Exhibit|Listing)\s+[0-9IVXLA-Z][\w.\-–]*[.:]?.*)$", re.M
)


def page_figures(doc: pdfium.PdfDocument, p: int, text: str = "") -> dict | None:
    """Images and vector drawings on page `p` (0-based) big enough to be figures, as boxes in fractions of the
    page (top-left origin, display orientation), plus the figure and table captions in the page text.
    None when the page has no figure. Rules and frames (a few path objects) don't count."""
    page = doc[p]
    try:
        cb, rot = page.get_bbox(), page.get_rotation()
        w, h = page.get_size()
        area = max(w * h, 1.0)
        images, paths = [], []
        for o in page.get_objects(max_depth=3):
            if o.type not in (R.FPDF_PAGEOBJ_IMAGE, R.FPDF_PAGEOBJ_PATH):
                continue
            try:
                x_l, y_b, x_r, y_t = o.get_bounds()
            except Exception:
                continue
            x0, y0 = to_display(x_l, y_t, cb, rot)
            x1, y1 = to_display(x_r, y_b, cb, rot)
            bx = (max(0.0, min(x0, x1)), max(0.0, min(y0, y1)), min(w, max(x0, x1)), min(h, max(y0, y1)))
            if bx[2] <= bx[0] or bx[3] <= bx[1]:
                continue
            (images if o.type == R.FPDF_PAGEOBJ_IMAGE else paths).append(bx)
    finally:
        page.close()

    def size(bx):
        return (bx[2] - bx[0]) * (bx[3] - bx[1])

    def union(bxs):
        return (min(b[0] for b in bxs), min(b[1] for b in bxs), max(b[2] for b in bxs), max(b[3] for b in bxs))

    boxes, kinds = [], []
    big = [b for b in images if size(b) >= 0.02 * area]
    if big:
        boxes.append(union(big))
        kinds.append("image")
    # a drawing: many path objects (a frame or a rule under a header is one or two)
    drawn = [b for b in paths if (b[2] - b[0]) > 2 or (b[3] - b[1]) > 2]
    if len(drawn) >= 12:
        u = union(drawn)
        if size(u) >= 0.06 * area:
            boxes.append(u)
            kinds.append("drawing")
    captions = [" ".join(m.group(1).split())[:160] for m in CAPTION.finditer(text or "")][:4]
    if not boxes:
        return None
    words = len((text or "").split())
    return {
        "kinds": kinds,
        "boxes": [
            [round(b[0] / w, 3), round(b[1] / h, 3), round((b[2] - b[0]) / w, 3), round((b[3] - b[1]) / h, 3)]
            for b in boxes
        ],  # fmt: skip
        "captions": captions,
        "text_words": words,
    }


def figure_hint(info: dict | None) -> str | None:
    """One line for the model: what kind of figure the page has and its captions."""
    if not info:
        return None
    what = " and ".join(dict.fromkeys(info["kinds"])).replace("image", "an image").replace("drawing", "a drawing")
    hint = f"this page has a figure ({what}"
    if info.get("text_words", 0) < 15:
        hint += ", almost no text: the page is the figure"
    hint += ")"
    if info.get("captions"):
        hint += "; captions: " + " | ".join(info["captions"])
    boxes = "; ".join("[" + ", ".join(f"{v:g}" for v in b) + "]" for b in info["boxes"])
    return hint + f"; region {boxes}. The page text doesn't show it: call view_page to see it."


def _read_pages(d: Path, n: int) -> list[str]:
    files = sorted(d.glob("*.txt")) if d.is_dir() else []
    texts = [f.read_text(encoding="utf-8", errors="replace") for f in files]
    if n and len(texts) < n:
        texts += [""] * (n - len(texts))
    return texts
