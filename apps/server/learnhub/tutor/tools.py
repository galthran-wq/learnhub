"""The tutor's tools (spec 04, adapted to notes per 0017): plain async functions in one list (0008).

Server tools run here; client tools (`get_view_state`, `navigate`, `highlight`, `annotate`, `clear_annotations`) are
sent with `hub.request` to the device that sent the chat message (`map_add_mermaid` asks any connected web app to
convert the diagram: `map_mermaid`). Every tool reports `chat_tool` events and returns
a JSON-able dict; a failure comes back to the model as `{"error": …}` instead of ending the turn.

No `from __future__ import annotations` here: pydantic-ai reads the signatures to build the tool schemas.
"""

import asyncio
import contextlib
import functools
import html
import json
import logging
import re
import secrets
import shutil
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Literal

from pydantic import BaseModel, Field
from pydantic_ai import BinaryContent, RunContext, Tool, ToolReturn

from .. import tts
from ..hub import ToolError
from ..util import now_iso, slugify
from ..workspace import BadPath, RecordError, check_path
from . import maps as mapmod
from .pdf import figure_hint
from .quotes import display_text
from .sandbox import SandboxUnavailable

log = logging.getLogger("learnhub.tutor")
INK_SUFFIXES = (".pkdrawing", ".ink.png", ".ink.json")
MAX_READ_CHARS = 60_000


@dataclass
class Mark:
    """A tutor mark on a passage: an AI highlight (saved) or a transient annotate mark, as a span of the page's
    canonical text."""

    kind: str
    page: int
    start: int
    end: int
    id: str | None = None
    comment: str | None = None


def same_passage(a: Mark, page: int, start: int | None, end: int | None) -> bool:
    """Two spans of one page that overlap by at least half of the shorter one."""
    if a.page != page or start is None or end is None:
        return False
    inter = min(a.end, end) - max(a.start, start)
    return inter > 0 and inter >= 0.5 * max(1, min(a.end - a.start, end - start))


class ToolFailure(Exception):
    def __init__(self, message: str, **extra):
        super().__init__(message)
        self.extra = extra


@dataclass
class Out:
    result: Any
    summary: str | None = None
    action: str | None = None  # for the commit message ("highlighted p.12")
    record: dict | None = None  # extra fields for the call's record in the chat (pronounce: its player)


@dataclass
class Deps:
    tutor: Any  # harness.Tutor
    ws: Any  # Workspace
    turn: Any  # workspace.Turn
    chat: Any  # chats.Chat
    turn_id: str
    device: str | None
    view_state: dict | None = None
    tools: list[dict] = field(default_factory=list)
    actions: list[str] = field(default_factory=list)
    skill: str | None = None
    walkthrough: dict | None = None
    suggestions: list[str] | None = None
    step_marked: int | None = None  # the walkthrough step this turn marked (one step per turn)
    # the step the learner's Next / Back moved to for this turn (set by the harness, not the model), or "end" (Next
    # on the last step, or End walkthrough): the model's own `walkthrough_step` follows it
    walk_forced: int | str | None = None
    walk_action: str | None = None  # "next" | "prev" | "exit": the learner's step control (or typed "next") this turn
    resp_tools_at: int = 0  # len(tools) when the latest model response arrived (that response's calls come after)
    resp_taken: int = 0  # steers read when the latest model response arrived
    ended: bool = False  # the turn ended after `suggest_replies` (harness.EndAfterReplies)
    text_offset: Any = None  # () -> int: length of the assistant text so far (where a tool call sits in it)
    steering: Any = None  # steering.Steering: messages the learner sends while this turn runs
    responses: list = field(default_factory=list)  # the turn's model responses so far (harness.RecordResponses)
    voice: bool = False  # a voice call turn (spike S9): the answer is spoken
    raw_text: Any = None  # () -> str: the turn's text exactly as streamed in chat_delta (voice: where the speech is)
    model_id: str | None = None  # the model this turn runs on (view_page: can it see images?)
    question: str = ""  # the learner's message (view_page's describer, for a model without image input)
    images: int = 0  # page images sent to the model this turn (the ledger)
    marks: list = field(default_factory=list)  # Mark: what this turn has marked (one mark per passage)
    device_away: bool = False  # a client tool already waited out the grace period this turn: the rest don't wait

    @property
    def project(self) -> str:
        return self.ws.project

    async def emit(self, type_: str, payload: dict) -> None:
        await self.tutor.emit(self.project, type_, {"chat_id": self.chat.id, "turn_id": self.turn_id, **payload})


# ------------------------------------------------------------------------------------------------ helpers
def fence(text: str, **attrs) -> str:
    """Untrusted content (book text, notes, files, tool output) in a tag the model is told never to obey."""
    body = text.replace("</untrusted", "<\\/untrusted")
    a = " ".join(f'{k}="{html.escape(str(v), quote=True)}"' for k, v in attrs.items() if v is not None)
    return f"<untrusted {a}>\n{body}\n</untrusted>"


def _short(v, n: int = 300):
    if isinstance(v, str):
        return v if len(v) <= n else v[:n] + f"… [{len(v) - n} more chars]"
    if isinstance(v, list):
        return [_short(x, n) for x in v[:20]] + ([f"… {len(v) - 20} more"] if len(v) > 20 else [])
    if isinstance(v, dict):
        return {k: _short(x, n) for k, x in v.items()}
    return v


REF_KEYS = ("annotation_id", "path")


def tool(fn):
    """chat_tool events around a tool, and errors returned to the model rather than raised."""

    @functools.wraps(fn)
    async def wrapper(ctx: RunContext[Deps], *args, **kwargs):
        d = ctx.deps
        args_shown = _short(json.loads(json.dumps(kwargs, default=str)))
        rec = {"name": fn.__name__, "args": args_shown, "status": "started"}
        if d.text_offset is not None:
            rec["offset"] = d.text_offset()
        if d.voice and d.raw_text is not None:
            rec["at"] = len(d.raw_text())  # its place in the streamed text (the voice worker's sentences)
        d.tools.append(rec)
        await d.emit("chat_tool", rec)
        try:
            out = await fn(ctx, *args, **kwargs)
        except ToolFailure as e:
            rec.update(status="error", summary=str(e))
            await d.emit("chat_tool", rec)
            return {"error": str(e), **e.extra}
        except ToolError as e:  # a client tool's error (no_reader, timeout, …)
            rec.update(status="error", summary=e.message)
            await d.emit("chat_tool", rec)
            return {"error": e.message, "code": e.code}
        except (BadPath, ValueError, LookupError, RecordError) as e:
            msg = getattr(e, "message", None) or str(e) or type(e).__name__
            if isinstance(e, BadPath):
                msg = f"bad path {e}"
            rec.update(status="error", summary=msg)
            await d.emit("chat_tool", rec)
            return {"error": msg}
        except asyncio.CancelledError:
            rec.update(status="error", summary="stopped")
            await d.emit("chat_tool", rec)
            raise
        except Exception as e:
            log.exception("tool %s failed", fn.__name__)
            rec.update(status="error", summary=f"{type(e).__name__}: {e}")
            await d.emit("chat_tool", rec)
            return {"error": f"internal error in {fn.__name__}: {type(e).__name__}: {e}"}
        if not isinstance(out, Out):
            out = Out(out)
        rec.update(status="done")
        if out.summary:
            rec["summary"] = out.summary
        if isinstance(out.result, dict):  # what later turns may refer to ("move that highlight", "that note")
            ref = {k: out.result[k] for k in REF_KEYS if isinstance(out.result.get(k), str) and out.result[k]}
            if ref:
                rec["ref"] = ref
        if out.action:
            d.actions.append(out.action)
        if out.record:
            rec.update(out.record)
        await d.emit("chat_tool", rec)
        return out.result

    return wrapper


def _source_meta(ws, source: str) -> dict:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", source or ""):
        raise ToolFailure(f"no source {source!r}; call list_sources")
    got = ws.read(f"sources/{source}/source.json")
    if got is None:
        raise ToolFailure(f"no source {source!r}; call list_sources")
    return json.loads(got[0])


def _page_text(ws, source: str, page: int, meta: dict) -> str:
    n = meta.get("pages") or 0
    name = f"{page:0{max(4, len(str(n)))}d}.txt"
    p = ws.root / "sources" / source / "pages" / name
    return display_text(p.read_text(encoding="utf-8", errors="replace")) if p.is_file() else ""


def _verified_brief(r: dict) -> dict:
    out = {k: r.get(k) for k in ("status", "page", "occurrence", "reason") if r.get(k) is not None}
    for k in ("corrected_from", "candidates", "quote", "continued"):
        if r.get(k):
            out[k] = r[k] if k != "continued" else {"page": r[k]["page"]}
    return out


async def _verify(d: Deps, source: str, quote: str, page: int | None, occurrence: int | None = None) -> dict:
    _source_meta(d.ws, source)
    try:
        return await d.tutor.pdfs.verify(d.ws, source, quote, page, occurrence)
    except LookupError as e:
        raise ToolFailure(str(e)) from e


AWAY = (
    "the reader is not visible right now: the learner's device is away (the app is in the background or offline) and "
    "didn't come back in time. Don't call reader tools again this turn; continue in text, with lh:// page links."
)


async def _client(d: Deps, type_: str, payload: dict, wait: bool = True) -> Any:
    """A client tool on the device that sent the message. When that device is away (an iPad app in the background),
    wait up to `tutor_device_grace` s for it to come back, once per turn (spec 11 §Reconnecting)."""
    if not d.device:
        raise ToolError("no_reader", "no reader connected")
    await _voice_gate(d, type_)
    hub = d.tutor.st.hub
    grace = d.tutor.s.tutor_device_grace if wait and not d.device_away else 0.0
    if d.voice and not d.tutor.st.voice.worker_connected(d.project):
        grace = 0.0  # the call is over (the app went to the background): nobody is waiting for the screen
    try:
        res = await hub.request(d.project, d.device, type_, payload, timeout=d.tutor.s.tutor_tool_timeout, wait=grace)
    except ToolError as e:
        if e.code in ("device_away", "device_lost") or (e.code == "no_reader" and d.device_away):
            d.device_away = True
            raise ToolError(e.code if e.code != "no_reader" else "device_away", AWAY) from e
        raise
    d.device_away = False
    return res


async def _voice_gate(d: Deps, name: str) -> None:
    """In a voice turn, a call that moves the screen waits until the speech reaches its sentence (server voice.py)."""
    from ..voice import GATED

    if not d.voice or d.raw_text is None or name not in GATED:
        return
    text = d.raw_text()
    await d.tutor.st.voice.gate(d.project, d.chat.id, d.turn_id, name, len(text), text, d.emit)


def _norm_path(path: str, top: str, ext: str) -> str:
    p = path.strip().lstrip("/")
    if not p.startswith(top + "/"):
        p = f"{top}/{p}"
    if not p.endswith(ext):
        p += ext
    check_path(p)
    return p


def _no_ink(path: str) -> None:
    if path.endswith(INK_SUFFIXES):
        raise ToolFailure("ink files are written by the learner only")


# ------------------------------------------------------------------------------------------------ reading
@tool
async def list_sources(ctx: RunContext[Deps]) -> dict:
    """List the books (sources) in this project: id, title, page count, status."""
    base = ctx.deps.ws.root / "sources"
    out = []
    if base.is_dir():
        for f in sorted(base.glob("*/source.json")):
            with contextlib.suppress(ValueError, OSError):
                m = json.loads(f.read_text())
                out.append({k: m.get(k) for k in ("id", "title", "pages", "status")})
    return Out({"sources": out}, f"{len(out)} sources")


@tool
async def outline(ctx: RunContext[Deps], source: str) -> dict:
    """The table of contents of a source, with 1-based physical pages.

    Args:
        source: source id
    """
    m = _source_meta(ctx.deps.ws, source)
    toc = m.get("toc") or []
    return Out({"source": source, "title": m.get("title"), "pages": m.get("pages"), "toc": toc[:400]},
               f"{len(toc)} entries")  # fmt: skip


@tool
async def read_pages(ctx: RunContext[Deps], source: str, start: int, end: int | None = None) -> str:
    """Read the text of pages start..end (at most 10 pages), with numbered lines.

    Args:
        source: source id
        start: first page (1-based physical page)
        end: last page (inclusive); defaults to start
    """
    d = ctx.deps
    m = _source_meta(d.ws, source)
    n = m.get("pages") or 0
    end = end or start
    if not (1 <= start <= n) or end < start:
        raise ToolFailure(f"pages must be within 1..{n}")
    end = min(end, start + 9, n)
    hints = {p: figure_hint(await d.tutor.pdfs.figures(d.ws, source, p)) for p in range(start, end + 1)}
    txt, end = pages_block(d.ws, source, m, start, end, hints)
    return Out(txt, f"p.{start}" if start == end else f"p.{start}–{end}")


def pages_block(ws, source: str, meta: dict, start: int, end: int, hints: dict | None = None) -> tuple[str, int]:
    """Pages start..end with numbered lines, fenced, as `read_pages` returns them (and the history replays them).
    Returns the text and the last page included (a long read stops at MAX_READ_CHARS)."""
    parts, total = [], 0
    for p in range(start, end + 1):
        t = _page_text(ws, source, p, meta)
        lines = t.rstrip("\n").split("\n")
        body = "\n".join(f"{i + 1:3d}| {ln}" for i, ln in enumerate(lines))
        if (hints or {}).get(p):
            body += f"\n[{hints[p]}]"
        parts.append(f"--- page {p} ---\n{body}")
        total += len(body)
        if total > MAX_READ_CHARS:
            parts.append(f"[stopped after page {p}: too much text]")
            end = p
            break
    return fence("\n".join(parts), kind="book", source=source, pages=f"{start}-{end}"), end


def _rg_available() -> bool:
    return shutil.which("rg") is not None


@tool
async def search(
    ctx: RunContext[Deps],
    query: str,
    scope: Literal["all", "sources", "notes", "chats", "maps", "collections", "annotations"] = "all",
    source: str | None = None,
    regex: bool = False,
    limit: int = 40,
) -> str:
    """Search the workspace with ripgrep (case-insensitive): book page text, notes, maps, collections,
    annotations and past chats.

    Args:
        query: text to find (a literal string unless regex is true)
        scope: where to look
        source: limit to one book (implies scope sources)
        regex: treat query as a regular expression
        limit: max matches returned
    """
    d = ctx.deps
    root = d.ws.root
    if source:
        _source_meta(d.ws, source)
        paths = [f"sources/{source}/pages"]
    elif scope == "all":
        paths = ["."]
    else:
        paths = [scope]
    paths = [p for p in paths if (root / p).exists()]
    limit = max(1, min(limit, 200))
    hits: list[tuple[str, int, str]] = []
    if paths and _rg_available():
        args = ["rg", "--json", "-i", "--max-count", "20", "--max-columns", "400", "-g", "!.git"]
        if not regex:
            args.append("-F")
        args += ["-e", query, "--", *paths]
        proc = await asyncio.create_subprocess_exec(
            *args, cwd=root, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
        )
        out, _ = await proc.communicate()
        for line in out.decode("utf-8", "replace").splitlines():
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if ev.get("type") != "match":
                continue
            dat = ev["data"]
            path = dat["path"].get("text", "").removeprefix("./")
            hits.append((path, dat.get("line_number") or 0, dat["lines"].get("text", "").rstrip("\n")))
    elif paths:
        pat = re.compile(query if regex else re.escape(query), re.I)
        for base in paths:
            for f in sorted((root / base).rglob("*") if (root / base).is_dir() else [root / base]):
                if ".git" in f.parts or not f.is_file() or f.suffix in (".png", ".pkdrawing", ".jpg"):
                    continue
                with contextlib.suppress(OSError, UnicodeDecodeError):
                    for i, ln in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
                        if pat.search(ln):
                            hits.append((f.relative_to(root).as_posix(), i, ln))
    hits.sort(key=lambda h: (h[0], h[1]))
    lines = []
    for path, ln, text in hits[:limit]:
        m = re.match(r"sources/([^/]+)/pages/(\d+)\.txt$", path)
        where = f"{m.group(1)} p.{int(m.group(2))} line {ln}" if m else f"{path}:{ln}"
        lines.append(f"{where}: {display_text(text).strip()[:300]}")
    more = f"\n[{len(hits) - limit} more matches]" if len(hits) > limit else ""
    body = "\n".join(lines) + more if lines else "no matches"
    return Out(fence(body, kind="search", query=query), f"{len(hits)} matches")


@tool
async def list_files(ctx: RunContext[Deps], prefix: str = "") -> dict:
    """List files in the workspace (page text files are summarized per source).

    Args:
        prefix: a folder such as "notes" or "maps/ch03"
    """
    try:
        entries = ctx.deps.ws.tree(prefix)
    except BadPath as e:
        raise ToolFailure(f"bad path {prefix!r}") from e
    files, pages = [], {}
    for e in entries:
        m = re.match(r"sources/([^/]+)/pages/", e["path"])
        if m:
            pages[m.group(1)] = pages.get(m.group(1), 0) + 1
        else:
            files.append(e["path"])
    return Out({"files": files[:500], "page_text": pages}, f"{len(files)} files")


@tool
async def read_file(ctx: RunContext[Deps], path: str, start_line: int = 1, end_line: int | None = None) -> str:
    """Read a text file of the workspace (notes, maps, collections, chats, PROJECT.md, memory/, guides/, plans/, …).

    Args:
        path: path relative to the project root, e.g. "notes/ch3/recursion.md"
        start_line: first line (1-based)
        end_line: last line (inclusive)
    """
    got = ctx.deps.ws.read(path)
    if got is None:
        raise ToolFailure(f"no file {path!r}")
    data = got[0]
    if b"\0" in data[:4096]:
        raise ToolFailure(f"{path} is binary")
    lines = data.decode("utf-8", "replace").split("\n")
    a = max(1, start_line)
    b = min(len(lines), end_line or len(lines))
    body = "\n".join(lines[a - 1 : b])
    if len(body) > MAX_READ_CHARS:
        body = body[:MAX_READ_CHARS] + "\n[cut: ask for a line range]"
    return Out(fence(body, kind="file", path=path, lines=f"{a}-{b} of {len(lines)}"), path)


@tool
async def locate_quote(
    ctx: RunContext[Deps], source: str, quote: str, page: int | None = None, occurrence: int | None = None
) -> dict:
    """Check where a quote is in a book (the same verification highlight and navigate use).

    Args:
        source: source id
        quote: text copied from the page
        page: the page you think it is on (1-based)
        occurrence: which match on the page when the quote repeats (1-based, reading order)
    """
    r = await _verify(ctx.deps, source, quote, page, occurrence)
    return Out(_verified_brief(r), f"{r['status']}" + (f" p.{r['page']}" if r.get("page") else ""))


def visible_region(vs: dict | None, source: str, page: int) -> list[float] | None:
    """The band of `page` the learner has on screen, as a view_page region [0, top, 1, height], or None."""
    if not isinstance(vs, dict) or vs.get("source") != source:
        return None
    for r in vs.get("visible") or []:
        try:
            if isinstance(r, dict) and int(r.get("page") or 0) == page:
                top, bottom = float(r.get("top", 0)), float(r.get("bottom", 1))
                if bottom - top >= 0.98:
                    return None
                return [0.0, max(0.0, top - 0.01), 1.0, min(1.0, bottom - top + 0.02)]
        except (TypeError, ValueError):
            continue
    return None


@tool
async def view_page(
    ctx: RunContext[Deps], source: str, page: int, region: list[float] | None = None, visible: bool = False
):
    """Look at a page as an image: figures, diagrams, charts, maps, pictures, tables, equations, code layout, the
    learner's handwriting. The page text has none of these, so call this before you say anything about them.

    Args:
        source: source id
        page: 1-based page
        region: optional [x, y, w, h] as fractions of the page (0-1, top-left origin) to zoom into one part, e.g.
            the region a figure hint gives
        visible: crop to the part of the page the learner has on screen now (ignored when region is given)
    """
    d = ctx.deps
    _source_meta(d.ws, source)
    if region is None and visible:
        region = visible_region(d.view_state, source, page)
    try:
        png, info = await d.tutor.pdfs.render(d.ws, source, page, region)
    except LookupError as e:
        raise ToolFailure(str(e)) from e
    fig = await d.tutor.pdfs.figures(d.ws, source, page)
    meta = {"source": source, **{k: v for k, v in info.items() if k != "cached"}}
    if fig and fig.get("captions"):
        meta["captions"] = fig["captions"]
    zoom = "" if info["region"] == [0.0, 0.0, 1.0, 1.0] else ", part"
    summary = f"looked at p.{page} image{zoom}" + (" (with ink)" if info.get("ink") else "")
    if not d.tutor.sees_images(d.model_id):
        # this model has no image input: a vision model describes the page, and the text comes back
        text = await d.tutor.describe_image(d, png, page, fig)
        return Out({**meta, "description": text, "described_by": d.tutor.s.tutor_vision_model}, summary)
    d.images += 1
    res = ToolReturn(
        return_value=meta,
        content=[f"Page {page} as the learner sees it:", BinaryContent(data=png, media_type="image/png")],
    )
    return Out(res, summary)


# ------------------------------------------------------------------------------------------------ client tools
@tool
async def get_view_state(ctx: RunContext[Deps]) -> dict:
    """What the learner is looking at now: source, page, visible pages, selection."""
    r = await _client(ctx.deps, "get_view_state", {})
    ctx.deps.view_state = r if isinstance(r, dict) else ctx.deps.view_state
    return Out(r, f"{(r or {}).get('source')} p.{(r or {}).get('page')}" if isinstance(r, dict) else None)


@tool
async def navigate(
    ctx: RunContext[Deps], source: str, page: int | None = None, quote: str | None = None, occurrence: int | None = None
) -> dict:
    """Move the learner's reader to a page, or to a passage (it scrolls there and flashes it).

    Args:
        source: source id
        page: 1-based page
        quote: exact text of the passage on that page (verified first)
        occurrence: which match when the quote repeats on the page
    """
    d = ctx.deps
    meta = _source_meta(d.ws, source)
    payload: dict = {"source": source}
    note = None
    if quote:
        r = await _verify(d, source, quote, page, occurrence)
        if r["status"] in ("ok", "corrected"):
            payload.update(page=r["page"], quote=r["quote"], prefix=r.get("prefix"), suffix=r.get("suffix"),
                           rects=r.get("rects"))  # fmt: skip
            if r["status"] == "corrected":
                note = f"the quote is on p.{r['page']} (not p.{r.get('corrected_from')})"
        else:
            if page is None:
                raise ToolFailure(f"quote {r['status']}: {r['reason']}", verification=_verified_brief(r))
            payload["page"] = page
            note = f"went to p.{page} without highlighting: quote {r['status']} ({r['reason']})"
    elif page is not None:
        payload["page"] = page
    else:
        raise ToolFailure("give a page or a quote")
    if not 1 <= payload["page"] <= (meta.get("pages") or 0):
        raise ToolFailure(f"page out of range 1..{meta.get('pages')}")
    res = await _client(d, "navigate", payload)
    out = {"ok": True, "page": payload["page"], "client": res}
    if note:
        out["note"] = note
    return Out(out, f"{source} p.{payload['page']}")


@tool
async def highlight(
    ctx: RunContext[Deps],
    source: str,
    quote: str,
    page: int | None = None,
    occurrence: int | None = None,
    color: str = "violet",
    note: str | None = None,
) -> dict:
    """Highlight a passage in the book (an AI highlight the learner can remove with one tap). Verified first.

    Args:
        source: source id
        quote: exact text of the passage (one sentence is usually right)
        page: the page it is on (1-based)
        occurrence: which match when the quote repeats on the page
        color: highlight colour
        note: a short comment shown with the highlight: what the sentence doesn't say itself (why it matters, a
            consequence, a connection, a question), never a paraphrase of it

    A passage that already has your highlight is updated, not marked twice.
    """
    d = ctx.deps
    r = await _verify(d, source, quote, page, occurrence)
    if r["status"] not in ("ok", "corrected"):
        raise ToolFailure(f"not highlighted: quote {r['status']} ({r['reason']})", verification=_verified_brief(r))
    path = f"annotations/{source}.jsonl"
    mine = [mk for mk in d.marks if mk.kind == "highlight" and mk.id]
    old = next((mk for mk in mine + await _ai_highlights(d, source, r["page"])
                if same_passage(mk, r["page"], r.get("start"), r.get("end"))), None)  # fmt: skip
    if old is not None:
        # the passage already has a tutor highlight: update it instead of stacking a second one
        upd: dict = {"color": color}
        if note:
            upd["comment"] = note
        await d.turn.records(path, [{"op": "update", "id": old.id, "record": upd}])
        d.marks.append(Mark("highlight", r["page"], r["start"], r["end"], old.id, note or old.comment))
        return Out({"ok": True, "annotation_id": old.id, "page": r["page"], "status": r["status"],
                    "note": "this passage already had your highlight: updated it, no second mark"},
                   f"p.{r['page']} (updated)", f"highlighted {source} p.{r['page']}")  # fmt: skip
    payload = {"source": source, "quote": r["quote"], "page": r["page"], "color": color,
               "prefix": r.get("prefix"), "suffix": r.get("suffix"), "rects": r.get("rects")}  # fmt: skip
    if note:
        payload["note"] = note
    d.turn.expected.add(path)  # the client writes the annotation record; it joins this turn's commit
    try:
        res = await _client(d, "highlight", payload, wait=False)
        ann_id = (res or {}).get("annotation_id") if isinstance(res, dict) else None
        shown = True
    except ToolError as e:
        if e.code not in ("no_reader", "device_away"):
            raise
        # nobody is reading: write the annotation ourselves so it's there next time
        ann_id = "ann_" + secrets.token_hex(8)
        anchor = {"page": r["page"], "quote": r["quote"], "prefix": r.get("prefix"), "suffix": r.get("suffix"),
                  "rects": r.get("rects")}  # fmt: skip
        rec = {"kind": "ai", "color": color, "anchor": {k: v for k, v in anchor.items() if v}, "created": now_iso(),
               "author": "ai"}  # fmt: skip
        if note:
            rec["comment"] = note
        await d.turn.records(path, [{"op": "add", "id": ann_id, "record": rec}])
        shown = False
    finally:
        d.turn.expected.discard(path)
    if ann_id:
        d.marks.append(Mark("highlight", r["page"], r.get("start") or 0, r.get("end") or 0, ann_id, note))
    out = {"ok": True, "annotation_id": ann_id, "page": r["page"], "status": r["status"]}
    if not shown:
        out["note"] = "no reader connected: saved, the learner will see it when they open the book"
    if r["status"] == "corrected":
        out["corrected_from"] = r.get("corrected_from")
    return Out(out, f"p.{r['page']}", f"highlighted {source} p.{r['page']}")


class Span(BaseModel):
    page: int
    quote: str


class AnnotateItem(BaseModel):
    kind: Literal["arrow", "brace", "underline", "margin_note"]
    span: Span | None = Field(default=None, description="brace, underline")
    at: Span | None = Field(default=None, description="margin_note")
    from_: Span | None = Field(default=None, alias="from", description="arrow start")
    to: Span | None = Field(default=None, description="arrow end")
    label: str | None = None
    text: str | None = Field(default=None, description="margin_note text")

    model_config = {"populate_by_name": True}


@tool
async def annotate(ctx: RunContext[Deps], source: str, items: list[AnnotateItem]) -> dict:
    """Draw transient marks on the learner's pages: arrows between passages, braces over a block, underlines,
    margin notes. They are not saved; clear them with clear_annotations. Quotes are verified first.
    One mark per passage: a margin note on a passage you highlighted becomes that highlight's comment, and an
    underline or brace on an already-marked passage is skipped. A margin note adds what the text doesn't say (the
    why, a consequence, a connection, a question), never a paraphrase of the passage.

    Args:
        source: source id
        items: marks; each names its passages by {page, quote}
    """
    d = ctx.deps
    send, unverified, merged, skipped = [], [], [], []
    path = f"annotations/{source}.jsonl"
    # a note carries more than an underline: on one passage, the note is kept and the underline skipped
    order = {"margin_note": 0, "arrow": 1, "brace": 2, "underline": 3}
    for it in sorted(items, key=lambda x: order.get(x.kind, 9)):
        raw = it.model_dump(by_alias=True, exclude_none=True)
        ok = True
        spans = {}
        for key in ("span", "at", "from", "to"):
            sp = raw.get(key)
            if not sp:
                continue
            r = await _verify(d, source, sp["quote"], sp["page"])
            if r["status"] in ("ok", "corrected"):
                raw[key] = {"page": r["page"], "quote": r["quote"]}
                spans[key] = r
            else:
                ok = False
                unverified.append({"kind": it.kind, "quote": sp["quote"], "status": r["status"], "reason": r["reason"]})
        if not ok:
            continue
        target = spans.get("span") or spans.get("at")
        if target is not None and it.kind in ("underline", "margin_note", "brace"):
            pg, a, b = target["page"], target.get("start"), target.get("end")
            marks = d.marks + await _ai_highlights(d, source, pg)
            old = next((mk for mk in marks if same_passage(mk, pg, a, b)), None)
            if old is not None and it.kind == "margin_note" and old.kind == "highlight" and old.id:
                # one mark per passage: the note goes onto the highlight that is already there
                await d.turn.records(path, [{"op": "update", "id": old.id, "record": {"comment": raw.get("text")}}])
                old.comment = raw.get("text")
                merged.append({"kind": it.kind, "into": old.id})
                continue
            if old is not None and it.kind in ("underline", "brace") or (old is not None and old.kind == it.kind):
                skipped.append(
                    {"kind": it.kind, "quote": target["quote"][:60], "reason": f"already marked ({old.kind})"}
                )
                continue
            d.marks.append(Mark(it.kind, pg, a or 0, b or 0))
        send.append(raw)
    if not send and not merged:
        raise ToolFailure("no mark could be placed", unverified=unverified, skipped=skipped)
    out: dict = {"ok": True, "drawn": len(send)}
    if send:
        out["client"] = await _client(d, "annotate", {"source": source, "items": send})
    if merged:
        out["merged"] = merged
        out["note"] = "a margin note on a passage you had highlighted became that highlight's comment"
    if skipped:
        out["skipped"] = skipped
    if unverified:
        out["unverified"] = unverified
    return Out(out, f"{len(send)} marks" + (f", {len(merged)} merged" if merged else ""))


async def _ai_highlights(d: Deps, source: str, page: int) -> list[Mark]:
    """The tutor's saved highlights on a page, as spans of its text."""
    got = d.ws.read(f"annotations/{source}.jsonl")
    out = []
    for ln in got[0].decode("utf-8", "replace").splitlines() if got else []:
        try:
            rec = json.loads(ln)
            if rec.get("author") != "ai" or int(rec["anchor"]["page"]) != page:
                continue
            r = await _verify(d, source, rec["anchor"]["quote"], page)
        except (ValueError, KeyError, TypeError, AttributeError, ToolFailure):
            continue
        if r.get("status") in ("ok", "corrected") and r.get("start") is not None:
            out.append(Mark("highlight", r["page"], r["start"], r["end"], rec.get("id"), rec.get("comment")))
    return out


@tool
async def clear_annotations(ctx: RunContext[Deps], source: str) -> dict:
    """Remove the transient marks (arrows, braces, margin notes) from the learner's pages.

    Args:
        source: source id
    """
    res = await _client(ctx.deps, "clear_annotations", {"source": source})
    return Out({"ok": True, "client": res})


# ------------------------------------------------------------------------------------------------ notes
_FM = re.compile(r"^---\n(.*?)\n---\n?", re.S)


def parse_note(text: str) -> tuple[dict, str]:
    m = _FM.match(text)
    if not m:
        return {}, text
    meta: dict = {}
    for line in m.group(1).splitlines():
        k, sep, v = line.partition(":")
        if not sep or not k.strip() or k.startswith((" ", "#")):
            continue
        v = v.strip()
        try:
            meta[k.strip()] = json.loads(v) if v[:1] in '{["' or v in ("true", "false", "null") else v
        except ValueError:
            meta[k.strip()] = v
    return meta, text[m.end() :]


def render_note(meta: dict, body: str) -> bytes:
    lines = ["---"]
    for k in ("title", "created", "updated", "author", "anchor"):
        if k in meta and meta[k] is not None:
            v = meta[k]
            lines.append(f"{k}: {json.dumps(v, ensure_ascii=False) if k in ('title', 'anchor') else v}")
    for k, v in meta.items():
        if k not in ("title", "created", "updated", "author", "anchor") and v is not None:
            lines.append(f"{k}: {json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else json.dumps(v)}")
    lines.append("---")
    return ("\n".join(lines) + "\n" + body.lstrip("\n").rstrip() + "\n").encode()


class AnchorIn(BaseModel):
    source: str
    page: int
    quote: str


async def _anchor(d: Deps, a: AnchorIn) -> dict:
    r = await _verify(d, a.source, a.quote, a.page)
    if r["status"] not in ("ok", "corrected"):
        raise ToolFailure(f"anchor quote {r['status']}: {r['reason']}", verification=_verified_brief(r))
    out = {"source": a.source, "page": r["page"], "quote": r["quote"]}
    if r.get("prefix"):
        out["prefix"] = r["prefix"]
    if r.get("suffix"):
        out["suffix"] = r["suffix"]
    return out


@tool
async def create_note(
    ctx: RunContext[Deps],
    title: str,
    body: str,
    folder: str = "",
    slug: str | None = None,
    anchor: AnchorIn | None = None,
) -> dict:
    """Write a new note: notes/<folder>/<slug>.md, Markdown with $math$, code, ```mermaid diagram
    blocks (rendered as diagrams in the app), images and lh:// links.

    Args:
        title: the note's title
        body: Markdown body (no frontmatter, no top-level title heading needed)
        folder: folder under notes/, e.g. "ch03" (created if missing)
        slug: file name without .md (default: from the title)
        anchor: pin the note to a passage {source, page, quote}
    """
    d = ctx.deps
    folder = folder.strip().strip("/").removeprefix("notes/").strip("/")
    base = slug or slugify(title, "note")
    base = slugify(base, "note")
    path = None
    for n in range(1, 50):
        cand = f"notes/{folder + '/' if folder else ''}{base}{'' if n == 1 else f'-{n}'}.md"
        check_path(cand)
        if d.ws.read(cand) is None and cand not in d.turn.paths:
            path = cand
            break
    if path is None:
        raise ToolFailure("could not find a free file name")
    now = now_iso()
    meta = {"title": title.strip(), "created": now, "updated": now, "author": "ai"}
    if anchor:
        meta["anchor"] = await _anchor(d, anchor)
    await d.turn.put(path, render_note(meta, body), if_none_match="*")
    return Out({"ok": True, "path": path, "link": f"lh://note/{path.removeprefix('notes/')}",
                "anchor": meta.get("anchor")}, path, f"note {path}")  # fmt: skip


class Replacement(BaseModel):
    find: str = Field(description="exact text in the note body")
    replace: str


@tool
async def edit_note(
    ctx: RunContext[Deps],
    path: str,
    body: str | None = None,
    replacements: list[Replacement] | None = None,
    append: str | None = None,
    title: str | None = None,
    anchor: AnchorIn | None = None,
) -> dict:
    """Change a note: replace the whole body, replace exact snippets, append text, retitle, or re-pin it. Markdown as in
    create_note (```mermaid blocks render as diagrams).

    Args:
        path: the note's path, e.g. "notes/ch03/recursion.md"
        body: new Markdown body (replaces everything below the frontmatter)
        replacements: exact find/replace edits in the body, applied in order (each find must occur once)
        append: Markdown appended at the end
        title: new title
        anchor: pin to this passage {source, page, quote}
    """
    d = ctx.deps
    path = _norm_path(path, "notes", ".md")
    _no_ink(path)
    got = d.ws.read(path)
    if got is None:
        raise ToolFailure(f"no note {path}")
    meta, text = parse_note(got[0].decode("utf-8", "replace"))
    if body is not None:
        text = body
    for rp in replacements or []:
        c = text.count(rp.find)
        if c != 1:
            raise ToolFailure(f"{'not found' if c == 0 else f'{c} matches'} for find text {rp.find[:60]!r}")
        text = text.replace(rp.find, rp.replace)
    if append:
        text = text.rstrip() + "\n\n" + append.strip() + "\n"
    if title:
        meta["title"] = title.strip()
    if anchor:
        meta["anchor"] = await _anchor(d, anchor)
    meta["updated"] = now_iso()
    meta.setdefault("author", "you")
    await d.turn.put(path, render_note(meta, text))
    return Out({"ok": True, "path": path}, path, f"edited {path}")


# ------------------------------------------------------------------------------------------------ maps
class MapNode(BaseModel):
    label: str
    id: str | None = Field(default=None, description="optional id to refer to this node in edges")
    near: str | None = Field(default=None, description="place below this existing element id")
    links: list[str] | None = Field(default=None, description="lh://source/…?page=N&q=…, lh://note/…, lh://map/…")
    color: str | None = Field(
        default=None,
        description="a light fill as hex, e.g. #a5d8ff blue, #b2f2bb green, #ffec99 yellow, #ffc9c9 red, "
        "#eebefa violet "
        "(dark fills make the text unreadable)",
    )


class MapEdge(BaseModel):
    from_: str = Field(alias="from")
    to: str
    label: str | None = None

    model_config = {"populate_by_name": True}


async def _map_link(d: Deps, link: str, label: str, warnings: list[str]) -> dict | None:
    """An lh:// link -> customData.lh; a passage's quote is verified (page corrected, or dropped with a warning)."""
    lh = mapmod.parse_link(link)
    if lh is None:
        warnings.append(f"ignored link {link!r}")
        return None
    a = lh.get("anchor")
    if a and (a.get("quote") or {}).get("exact"):
        try:
            r = await _verify(d, a["source"], a["quote"]["exact"], a.get("page"))
        except ToolFailure as e:
            warnings.append(str(e))
            return None
        if r["status"] in ("ok", "corrected"):
            a["page"], a["quote"] = r["page"], {"exact": r["quote"]}
        else:
            a.pop("quote")
            warnings.append(f"link quote {r['status']} for {label!r}: linked to the page only")
    return lh


def _read_map_for_write(d: Deps, path: str, title: str | None) -> tuple[str, list[dict], dict]:
    got = d.ws.read(path)
    if got is None:
        return title or path.rsplit("/", 1)[-1].removesuffix(".excalidraw"), [], {}
    map_title, els, app_state, skel = mapmod.parse_scene(got[0].decode())
    if skel:
        raise ToolFailure("this map hasn't been opened in the app yet (skeleton format); open it once first")
    return title or map_title, els, app_state


def _converters(d: Deps) -> list[str]:
    """Connections that can convert Mermaid: web apps and iPad web panels (not the native iPad shell), the device
    that sent the message first, then the most recent."""
    conns = [c for c in d.tutor.st.hub.conns.get(d.project, {}).values() if c.kind != "ipad"]
    conns.sort(key=lambda c: (c.device != d.device, -c.connected_at))
    return [c.id for c in conns]


@tool
async def map_read(ctx: RunContext[Deps], path: str) -> dict:
    """Read a map: its nodes (id, label, box, link) and edges.

    Args:
        path: e.g. "maps/ch03.excalidraw" or "ch03"
    """
    path = _norm_path(path, "maps", ".excalidraw")
    got = ctx.deps.ws.read(path)
    if got is None:
        raise ToolFailure(f"no map {path}")
    title, els, _, skel = mapmod.parse_scene(got[0].decode())
    desc = mapmod.describe_scene(title, els)
    return Out({"path": path, **desc}, f"{len(desc['nodes'])} nodes")


@tool
async def map_add(
    ctx: RunContext[Deps],
    path: str,
    nodes: list[MapNode],
    edges: list[MapEdge] | None = None,
    title: str | None = None,
) -> dict:
    """Add boxes and arrows to a map (created if missing). Nothing already on the map moves; new boxes go to free
    space near `near` (or right of everything). Edges may connect new and existing ids.

    Args:
        path: e.g. "maps/ch03.excalidraw" or "ch03"
        nodes: boxes to add
        edges: arrows to add between element ids
        title: the map's title (for a new map)
    """
    d = ctx.deps
    path = _norm_path(path, "maps", ".excalidraw")
    map_title, els, app_state = _read_map_for_write(d, path, title)
    warnings = []
    node_dicts = []
    for n in nodes:
        nd = n.model_dump()
        links = [lh for lh in [await _map_link(d, link, n.label, warnings) for link in n.links or []] if lh]
        nd["links"] = links
        node_dicts.append(nd)
    edge_dicts = [{"from": e.from_, "to": e.to, "label": e.label} for e in edges or []]
    try:
        all_els, placed = mapmod.add_to_scene(els, node_dicts, edge_dicts)
    except ValueError as e:
        raise ToolFailure(str(e)) from e
    await d.turn.put(path, mapmod.serialize_scene(map_title, all_els, app_state).encode())
    out = {"ok": True, "path": path, "link": f"lh://map/{path.removeprefix('maps/')}", "added": placed}
    if warnings:
        out["warnings"] = warnings
    return Out(out, f"{len(placed)} nodes, {len(edge_dicts)} edges", f"map {path}")


@tool
async def map_add_mermaid(
    ctx: RunContext[Deps],
    path: str,
    mermaid: str,
    near: str | None = None,
    links: dict[str, str] | None = None,
    title: str | None = None,
) -> dict:
    """Draw a Mermaid diagram on a map (created if missing) as real, editable Excalidraw boxes, text and arrows.
    Flowchart, sequence, class, state, ER, Gantt, quadrant and timeline diagrams work. The diagram is placed as one
    block in free space (below `near`, or right of everything); nothing already on the map moves.

    Args:
        path: e.g. "maps/ch03.excalidraw" or "ch03"
        mermaid: the Mermaid source, e.g. "flowchart TD\\n  A[Recursion] --> B{Base case?}"
        near: an existing element id, or an lh:// link of an element on the map, to place the diagram below
        links: Mermaid node id -> lh:// link (lh://source/…?page=N&q=…, lh://note/…, lh://map/…) for that node
        title: the map's title (for a new map)
    """
    d = ctx.deps
    path = _norm_path(path, "maps", ".excalidraw")
    if not mermaid.strip():
        raise ToolFailure("empty mermaid source")
    if len(mermaid) > 20_000:
        raise ToolFailure("the diagram source is too long (max 20000 chars)")
    map_title, els, app_state = _read_map_for_write(d, path, title)
    anchor = None
    if near:
        anchor = mapmod.find_near(els, near)
        if anchor is None:
            raise ToolFailure(f"unknown element {near!r}; call map_read for ids")
    warnings: list[str] = []
    lhs = {str(k): lh for k, v in (links or {}).items() if (lh := await _map_link(d, v, str(k), warnings))}
    prefix = f"{mapmod.new_id('ai_mm')}_"
    converted, by = None, None
    for conn in _converters(d):
        try:
            converted = await d.tutor.st.hub.request(
                d.project,
                conn,
                "map_mermaid",
                {"mermaid": mermaid, "id_prefix": prefix},
                timeout=d.tutor.s.tutor_tool_timeout,
            )
            by = conn
            break
        except ToolError as e:
            if e.code in ("bad_mermaid", "unsupported_diagram"):
                raise ToolFailure(f"{e.code}: {e.message}") from e
            log.info("map_mermaid on %s failed: %s %s", conn, e.code, e.message)
    link = f"lh://map/{path.removeprefix('maps/')}"
    if converted is None:
        all_els, box, pid = mapmod.pending_diagram(els, mermaid, lhs, anchor)
        await d.turn.put(path, mapmod.serialize_scene(map_title, all_els, app_state).encode())
        out = {"ok": True, "path": path, "link": link, "pending": True, "placeholder": pid, "box": box,
               "note": "no app is connected to convert the diagram now: a placeholder holds it, and the app draws it "
                       "the next time the map is opened (the syntax is checked then)"}  # fmt: skip
        if warnings:
            out["warnings"] = warnings
        return Out(out, "diagram pending (no app connected)", f"map {path}")
    if not isinstance(converted, dict):
        raise ToolFailure("the app returned no diagram")
    fresh = mapmod.check_diagram(converted.get("elements"), {e.get("id") for e in els})
    nodes = {str(k): str(v) for k, v in (converted.get("nodes") or {}).items()}
    for k in lhs:
        if k not in nodes:
            warnings.append(f"no node {k!r} in the diagram for a link")
    all_els, box = mapmod.add_diagram(els, fresh, anchor, lhs, nodes)
    await d.turn.put(path, mapmod.serialize_scene(map_title, all_els, app_state).encode())
    out = {"ok": True, "path": path, "link": link, "box": box, "elements": len(fresh), "nodes": nodes}
    if warnings:
        out["warnings"] = warnings
    log.debug("map_mermaid converted on %s", by)
    return Out(out, f"diagram, {len(nodes)} nodes", f"map {path}")


# ------------------------------------------------------------------------------------------------ collections
def norm_term(term: str) -> str:
    """Dedup key: NFKC, casefold, whitespace collapsed, surrounding punctuation dropped."""
    t = unicodedata.normalize("NFKC", term).casefold()
    t = " ".join(t.split())
    return t.strip(" .,;:!?¡¿\"'«»“”‘’()[]{}-–—")


class Seen(BaseModel):
    source: str
    page: int
    quote: str


class CollectionItem(BaseModel):
    term: str
    translation: str | None = None
    gloss: str | None = None
    example: str | None = None
    tags: list[str] | None = None
    first_seen: Seen | None = None


def _collection_path(name: str) -> str:
    n = slugify(name.removeprefix("collections/").removesuffix(".jsonl"), "items")
    return f"collections/{n}.jsonl"


def _read_records(ws, path: str) -> list[dict]:
    got = ws.read(path)
    out = []
    if got:
        for ln in got[0].decode("utf-8", "replace").splitlines():
            with contextlib.suppress(ValueError):
                r = json.loads(ln)
                if isinstance(r, dict):
                    out.append(r)
    return out


@tool
async def collection_upsert(ctx: RunContext[Deps], name: str, items: list[CollectionItem]) -> dict:
    """Add items to a collection such as "vocab" (collections/<name>.jsonl). An item whose term matches an existing
    one (ignoring case, spacing and punctuation) is merged: empty fields are filled, tags are combined, the first
    sighting is kept.

    Args:
        name: collection name, e.g. "vocab"
        items: the items
    """
    d = ctx.deps
    path = _collection_path(name)
    existing = {norm_term(r.get("term", "")): r for r in _read_records(d.ws, path) if r.get("term")}
    ops, added, merged = [], [], []
    for it in items:
        key = norm_term(it.term)
        if not key:
            continue
        new = it.model_dump(exclude_none=True)
        if "first_seen" in new:
            s = new["first_seen"]
            with contextlib.suppress(ToolFailure):
                r = await _verify(d, s["source"], s["quote"], s["page"])
                if r["status"] in ("ok", "corrected"):
                    s["page"], s["quote"] = r["page"], r["quote"]
        cur = existing.get(key)
        if cur is None:
            rid = "col_" + secrets.token_hex(6)
            rec = {**new, "term": it.term.strip(), "added": now_iso(), "author": "ai"}
            ops.append({"op": "add", "id": rid, "record": rec})
            existing[key] = {"id": rid, **rec}
            added.append(it.term)
            continue
        patch = {}
        for k, v in new.items():
            if k == "term":
                continue
            if k == "tags":
                tags = list(dict.fromkeys([*(cur.get("tags") or []), *v]))
                if tags != (cur.get("tags") or []):
                    patch["tags"] = tags
            elif k == "first_seen":
                if not cur.get("first_seen"):
                    patch[k] = v
            elif not cur.get(k):
                patch[k] = v
        if patch:
            ops.append({"op": "update", "id": cur["id"], "record": patch})
            cur.update(patch)
        merged.append(it.term)
    if ops:
        await d.turn.records(path, ops)
    return Out({"ok": True, "path": path, "added": added, "merged": merged},
               f"{len(added)} added, {len(merged)} merged", f"{len(added) + len(merged)} items in {path}")  # fmt: skip


@tool
async def collection_find(ctx: RunContext[Deps], name: str, query: str = "", limit: int = 50) -> dict:
    """Find items in a collection by term, translation, gloss or tag (empty query: the latest items).

    Args:
        name: collection name, e.g. "vocab"
        query: text to look for
        limit: max items
    """
    path = _collection_path(name)
    recs = _read_records(ctx.deps.ws, path)
    q = norm_term(query)
    if q:

        def hit(r):
            hay = " ".join(str(r.get(k) or "") for k in ("term", "translation", "gloss", "example"))
            return q in norm_term(hay) or q in [norm_term(t) for t in r.get("tags") or []]

        recs = [r for r in recs if hit(r)]
        recs.sort(key=lambda r: norm_term(r.get("term", "")) != q)
    else:
        recs = recs[::-1]
    return Out({"path": path, "count": len(recs), "items": recs[: max(1, min(limit, 200))]}, f"{len(recs)} items")


# ------------------------------------------------------------------------------------------------ sandbox
@tool
async def bash(ctx: RunContext[Deps], cmd: str) -> dict:
    """Run a shell command in a sandbox, in a copy of the project (no .git), with no network, for about a minute.
    Python 3 with numpy, pandas, scipy, scikit-learn, networkx, sympy, matplotlib (Agg) and torch (CPU) is there;
    use it for plots, SVG and computations. Files the command creates, changes or deletes are written back into the
    project as part of this turn.

    Args:
        cmd: the command (sh -c), run in the project's root
    """
    d = ctx.deps
    try:
        res = await d.tutor.sandbox.run(d.project, cmd)
    except SandboxUnavailable as e:
        raise ToolFailure(f"sandbox unavailable: {e}") from e
    changed, refused = [], []
    for path, data in res.files.items():
        try:
            check_path(path)
        except BadPath:
            refused.append(path)
            continue
        if path.endswith(INK_SUFFIXES) or path.startswith(".git/"):
            refused.append(path)
            continue
        await d.turn.put(path, data)
        changed.append(path)
    for path in res.deleted:
        if path.endswith(INK_SUFFIXES) or d.ws.read(path) is None:
            if path.endswith(INK_SUFFIXES):
                refused.append(path)
            continue
        await d.turn.delete(path)
        changed.append(path)
    out = {"exit_code": res.exit_code, "output": fence(res.output, kind="command-output"), "changed": changed}
    if res.timed_out:
        out["timed_out"] = True
    if refused:
        out["refused"] = f"not written (ink is the learner's; .git is off limits): {refused}"
    if res.skipped:
        out["skipped"] = res.skipped
    return Out(out, f"exit {res.exit_code}" + (", timed out" if res.timed_out else ""),
               f"bash ({len(changed)} files)" if changed else None)  # fmt: skip


# ------------------------------------------------------------------------------------------------ git
@tool
async def history(ctx: RunContext[Deps], limit: int = 10) -> dict:
    """Recent commits of the workspace (your turns are `ai: …`), newest first.

    Args:
        limit: how many
    """
    items = await ctx.deps.ws.history(max(1, min(limit, 50)))
    return Out({"commits": [{**c, "commit": c["commit"][:10]} for c in items]})


@tool
async def undo(ctx: RunContext[Deps], commit: str | None = None) -> dict:
    """Undo a change: reverts a commit (default: your most recent turn that changed something other than the chat).
    The conversation itself is kept.

    Args:
        commit: commit id from history (optional)
    """
    d = ctx.deps
    if not commit:
        for c in await d.ws.history(40):
            if c["author"] == "ai" and any(not f.startswith("chats/") for f in c["files"]):
                commit = c["commit"]
                break
        if not commit:
            raise ToolFailure("nothing of mine to undo")
    info = await d.ws.undo(commit)
    return Out({"ok": True, "undone": info["message"], "files": info["files"]}, info["message"], None)


# ------------------------------------------------------------------------------------------------ skills, UI
@tool
async def use_skill(ctx: RunContext[Deps], name: str) -> str:
    """Switch to a teaching mode (skill) and get its rules. It stays active in this chat until it ends.

    Args:
        name: the skill name, e.g. "walkthrough" or "low-energy"
    """
    d = ctx.deps
    skills = d.tutor.skills(d.ws)
    s = skills.get(name)
    if s is None:
        raise ToolFailure(f"no skill {name!r}; available: {', '.join(sorted(skills))}")
    d.skill = s.name
    return Out(f"Skill {s.name} is active. Follow these rules:\n\n{s.body}", s.name)


@tool
async def end_skill(ctx: RunContext[Deps]) -> dict:
    """Leave the current teaching mode (back to the default)."""
    d = ctx.deps
    d.skill = None
    if d.walkthrough:
        d.walkthrough = {**d.walkthrough, "active": False}
    return Out({"ok": True})


@tool
async def walkthrough_step(ctx: RunContext[Deps], step: int, total: int, title: str | None = None) -> dict:
    """Mark this turn as one step of a walkthrough; the UI shows "Step n of total" with Back/Next controls. One step
    per turn: after it, end the message and wait for the learner. When the learner pressed Next or Back, the server
    has already moved to that step: pass its number (another number is corrected to it).

    Args:
        step: this step's number (1-based)
        total: number of steps
        title: 2-5 word title of the step
    """
    d = ctx.deps
    await _voice_gate(d, "walkthrough_step")
    step = max(1, step)
    note = None
    if d.walk_forced == "end":
        raise ToolFailure("the walkthrough is over (the learner finished or ended it): call `walkthrough_end`, no new "
                          "step")  # fmt: skip
    if isinstance(d.walk_forced, int):
        if step != d.walk_forced:
            note = f"this turn is step {d.walk_forced} (the learner's Next/Back moved there), not {step}"
            step = d.walk_forced
    elif d.step_marked is not None and step != d.step_marked:
        raise ToolFailure(f"step {d.step_marked} is this turn's step: one step per turn. Stop here and wait for the "
                          "learner's Next.")  # fmt: skip
    d.step_marked = step
    prev = d.walkthrough or {}
    d.walkthrough = {"active": True, "step": step, "total": max(step, total or prev.get("total") or step)}
    if title:
        d.walkthrough["title"] = title
    elif prev.get("title") and prev.get("step") == step:
        d.walkthrough["title"] = prev["title"]
    d.skill = d.skill or "walkthrough"
    out = {"ok": True, "step": step, "total": d.walkthrough["total"]}
    if note:
        out["note"] = note
    return Out(out, f"step {step}/{d.walkthrough['total']}")


@tool
async def walkthrough_end(ctx: RunContext[Deps]) -> dict:
    """End the walkthrough (the step controls go away)."""
    d = ctx.deps
    prev = d.walkthrough or {}
    d.walkthrough = {"active": False, **{k: v for k, v in prev.items() if k in ("step", "total")}}
    d.skill = None
    return Out({"ok": True})


@tool
async def suggest_replies(ctx: RunContext[Deps], replies: list[str]) -> dict:
    """Offer up to 4 short replies the learner can tap (e.g. "Explain more", "Quiz me"). Call it last, after your
    whole answer: once the answer is written, the turn ends with this call (nothing you write after it is shown). In
    a walkthrough, don't offer "Next" or "Back": the step controls do that.

    Args:
        replies: short reply texts
    """
    ctx.deps.suggestions = [r.strip()[:60] for r in replies if r.strip()][:4]
    return Out({"ok": True})


@tool
async def pronounce(ctx: RunContext[Deps], text: str, language: str, ipa: str | None = None) -> dict:
    """Let the learner hear a word or phrase: a small player (the text, the IPA if given, Play and Slow) appears in
    your answer where you call this. Use it when pronunciation matters: the learner asks how to say something, or
    you teach a phrase or a word that is hard to pronounce. Not for every foreign word you mention. The player shows
    the text: don't write it again right after the call.

    Args:
        text: what to say, written exactly as in its language (a word up to a few sentences, at most 500 characters)
        language: the text's language as a BCP-47 code: "es", "fr", "de", "en-GB", "pt-BR", "ja". Always pass it.
        ipa: an IPA transcription when it helps, e.g. "/ˈdon.de esˈta/"
    """
    t = tts.clean_text(text)
    if not t:
        raise ToolFailure("empty text")
    if len(t) > tts.MAX_CHARS:
        raise ToolFailure(f"text too long ({len(t)} characters, at most {tts.MAX_CHARS}): split it into sentences")
    lang = tts.norm_lang(language) or tts.guess_lang(t)
    ip = tts.clean_text(ipa)[:300] if ipa else None
    card = {"text": t, "lang": lang, **({"ipa": ip} if ip else {})}
    return Out({"shown": True, "block": tts.block(t, lang, ip)}, summary=t[:80], record={"card": card})


ALL = [
    list_sources, outline, read_pages, search, list_files, read_file, locate_quote, view_page,
    get_view_state, navigate, highlight, annotate, clear_annotations,
    create_note, edit_note, map_read, map_add, map_add_mermaid, collection_upsert, collection_find,
    bash, history, undo, use_skill, end_skill, walkthrough_step, walkthrough_end, suggest_replies, pronounce,
]  # fmt: skip
TOOLS = [Tool(f, takes_ctx=True) for f in ALL]
