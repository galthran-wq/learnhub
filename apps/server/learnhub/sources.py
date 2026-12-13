"""PDF sources: upload -> object store (sha256), then page text, page sizes and TOC extracted in the background.

`sources/<id>/source.json`:
  {v, id, title, filename, sha256, size, blob, status: processing|ready|error, added,
   pages?, sizes? [[w, h], …] (display page size in pt), toc? [{title, page, level}], error?, folder?,
   lang? (the language pronunciations of its highlights use; unset: guessed from the page text, tts.guess_book_lang)}
`sources/<id>/pages/0001.txt …`: canonical page text, one file per physical page (1-based).
`sources/folders.json`: {v, folders: [name, …]}, the book folders on Home. A book's own folder is `folder` in its
source.json; this list keeps folders that have no books yet. Files never move.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
from pathlib import Path

import pypdfium2 as pdfium

log = logging.getLogger("learnhub.sources")
_pdfium_lock = threading.Lock()  # PDFium is not thread-safe
_CTRL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def blob_url(sha: str) -> str:
    return f"/api/blobs/{sha}"


def page_name(n: int, total: int) -> str:
    return f"{n:0{max(4, len(str(total)))}d}.txt"


def clean_text(t: str) -> str:
    t = t.replace("\r\n", "\n").replace("\r", "\n")
    t = _CTRL.sub("", t)
    return "\n".join(line.rstrip() for line in t.split("\n")).strip("\n") + "\n"


def extract(pdf_path: Path) -> dict:
    """Pages, display sizes, TOC and per-page text. Runs in a worker thread."""
    with _pdfium_lock:
        doc = pdfium.PdfDocument(str(pdf_path))
        try:
            n = len(doc)
            sizes, texts = [], []
            for i in range(n):
                page = doc[i]
                w, h = page.get_size()  # CropBox (clipped to MediaBox) with /Rotate applied, like pdf.js
                sizes.append([round(w, 3), round(h, 3)])
                tp = page.get_textpage()
                texts.append(clean_text(tp.get_text_bounded()))
                tp.close()
                page.close()
            toc = []
            for bm in doc.get_toc():
                dest = bm.get_dest()
                idx = dest.get_index() if dest is not None else None
                title = (bm.get_title() or "").strip()
                if title:
                    toc.append({"title": title, "page": idx + 1 if idx is not None else None, "level": bm.level + 1})
            meta_title = (doc.get_metadata_value("Title") or "").strip()
        finally:
            doc.close()
    return {"pages": n, "sizes": sizes, "toc": toc, "texts": texts, "meta_title": meta_title}


def source_json(d: dict) -> bytes:
    return (json.dumps(d, ensure_ascii=False, indent=1) + "\n").encode()


FOLDERS = "sources/folders.json"


def clean_folder(name: str | None) -> str:
    """A book folder's name: one level (no "/"), whitespace collapsed, at most 80 characters; "" = no folder."""
    name = " ".join(_CTRL.sub("", name or "").replace("/", "-").split())
    if len(name) > 80:
        raise ValueError("a folder name is at most 80 characters")
    return name


def all_meta(ws) -> list[dict]:
    """Every source.json in the project, by id."""
    out = []
    base = ws.root / "sources"
    if base.is_dir():
        for f in sorted(base.glob("*/source.json")):
            try:
                meta = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            if isinstance(meta, dict):
                out.append(meta)
    return out


def listed_folders(ws) -> list[str]:
    """The names in folders.json (folders made on Home, kept while they have no books)."""
    got = ws.read(FOLDERS)
    if not got:
        return []
    try:
        names = json.loads(got[0]).get("folders") or []
    except (ValueError, AttributeError):
        return []
    return [f for f in names if isinstance(f, str) and f]


def read_folders(ws) -> list[str]:
    """Every book folder: the ones in folders.json and the ones books are in, sorted by name."""
    names = set(listed_folders(ws))
    names.update(m["folder"] for m in all_meta(ws) if isinstance(m.get("folder"), str) and m["folder"])
    return sorted(names, key=str.casefold)


def folders_json(names: list[str] | set[str]) -> bytes:
    body = {"v": 1, "folders": sorted(set(names), key=str.casefold)}
    return (json.dumps(body, ensure_ascii=False, indent=1) + "\n").encode()


def is_short(meta: dict, min_pages: int) -> bool:
    """A handout rather than a book: fewer pages than `guide_min_pages` (no automatic guide or intake)."""
    pages = meta.get("pages")
    return isinstance(pages, int) and pages < min_pages


async def process(ws, source_id: str, pdf_path: Path, emit, cleanup: bool = True, on_ready=None) -> None:
    """Extract and write pages + update source.json. `ws` is the project's Workspace. `on_ready(ws, source_id)`, if
    given, runs once the source is ready (the book guide starts there, decision 0024)."""
    sj_path = f"sources/{source_id}/source.json"
    try:
        info = await asyncio.to_thread(extract, pdf_path)
        cur = ws.read(sj_path)
        meta = json.loads(cur[0]) if cur else {"v": 1, "id": source_id}
        files = {
            f"sources/{source_id}/pages/{page_name(i + 1, info['pages'])}": t.encode()
            for i, t in enumerate(info["texts"])
        }
        if meta.get("title_from") == "filename" and info["meta_title"]:
            meta["title"] = info["meta_title"]
        meta.pop("title_from", None)
        meta.update(status="ready", pages=info["pages"], sizes=info["sizes"], toc=info["toc"])
        meta.pop("error", None)
        files[sj_path] = source_json(meta)
        await ws.write_many(files, f"add source {source_id}", group=f"sources/{source_id}")
        await emit("file_changed", {"path": sj_path, "sha": ws.sha(sj_path), "by": "you"})
        await emit("source_status", {"id": source_id, "status": "ready", "pages": info["pages"]})
        if on_ready is not None:
            try:
                await on_ready(ws, source_id)
            except Exception:
                log.exception("after-ready hook failed for %s", source_id)
    except Exception as e:
        log.exception("extraction failed for %s", source_id)
        cur = ws.read(sj_path)
        meta = json.loads(cur[0]) if cur else {"v": 1, "id": source_id}
        meta.update(status="error", error=f"{type(e).__name__}: {e}")
        await ws.write_many({sj_path: source_json(meta)}, f"add source {source_id}", group=f"sources/{source_id}")
        await emit("file_changed", {"path": sj_path, "sha": ws.sha(sj_path), "by": "you"})
        await emit("source_status", {"id": source_id, "status": "error", "error": meta["error"]})
    finally:
        if cleanup:
            pdf_path.unlink(missing_ok=True)
