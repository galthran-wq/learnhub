"""FastAPI app: login, projects, files and records, sources and blobs, history/undo, the live channel."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import json
import logging
import mimetypes
import re
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import parse_qsl, urlencode

import httpx
from fastapi import Body, Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile, WebSocket
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from . import sources as src
from . import usersettings
from .auth import AuthStore, Session, client_ip, token_from
from .blobs import BlobStore, make_store
from .config import Settings, get_settings
from .hub import Conn, Hub
from .jobs import JobError, Jobs
from .nbhost import COOKIE as NB_COOKIE
from .nbhost import TOKEN_SECONDS, Capabilities, Grant, NbHostGuard, origin_of
from .nbproxy import Proxy
from .notebooks import NotebookError, Notebooks, notebook_path, notebook_run_job, read_outputs
from .tts import Speech, TtsError, guess_book_lang, norm_lang
from .tutor import chats as chatmod
from .tutor import nbcommon
from .tutor.harness import Tutor
from .tutor.memory import ensure as memory_ensure
from .tutor.memory import strip_frontmatter
from .tutor.nbbuild import build_notebook
from .util import now_iso, redact_logs, slugify
from .voice import WORKER_SESSION, Voice
from .workspace import (
    PROJECT_ID,
    BadPath,
    Conflict,
    PreconditionRequired,
    RecordError,
    Workspace,
)

log = logging.getLogger("learnhub")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
STATIC = Path(__file__).parent / "static"
mimetypes.add_type("application/x-ndjson", ".jsonl")
mimetypes.add_type("text/markdown", ".md")


class LoginIn(BaseModel):
    password: str = Field(max_length=1024)
    totp: str | None = Field(default=None, max_length=16)
    name: str | None = Field(default=None, max_length=100)


class ProjectIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    id: str | None = Field(default=None, max_length=63)


class UndoIn(BaseModel):
    commit: str


class ChatIn(BaseModel):
    source: str | None = Field(default=None, max_length=63)
    model: str | None = Field(default=None, max_length=120)


class ChatPatch(BaseModel):
    model: str | None = Field(default=None, max_length=120)
    title: str | None = Field(default=None, max_length=120)


class TrashIn(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=1000)


class MoveIn(BaseModel):
    from_: str = Field(alias="from", min_length=1, max_length=1024)
    to: str = Field(min_length=1, max_length=1024)


class TitleIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class SourcePatch(BaseModel):
    """Rename a book, move it to a folder ("" or null = the top level) and/or set its language ("" or null = guess)."""

    title: str | None = Field(default=None, min_length=1, max_length=200)
    folder: str | None = Field(default=None, max_length=200)
    lang: str | None = Field(default=None, max_length=40)


class FolderIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class GuideIn(BaseModel):
    rebuild: bool = True  # False: resume an unfinished guide instead of starting over


class VoiceTokenIn(BaseModel):
    chat_id: str | None = Field(default=None, max_length=64)
    device: str = Field(min_length=1, max_length=100)


class NotebookIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    notebook: str | None = Field(default=None, max_length=63)  # the slug; default: from the title


class NbClientIn(BaseModel):
    client: str | None = Field(default=None, max_length=100)  # the tab's id (several tabs can share a session)


class JobIn(BaseModel):
    kind: str = Field(min_length=1, max_length=60)
    title: str | None = Field(default=None, max_length=200)
    params: dict = Field(default_factory=dict)
    chat_id: str | None = Field(default=None, max_length=64)
    cost_cap_usd: float | None = Field(default=None, ge=0, le=50)


class State:
    def __init__(self, s: Settings):
        self.s = s
        self.auth = AuthStore(s)
        self.hub = Hub()
        self.blobs: BlobStore = make_store(s)
        self.blobs_ready = False
        self.workspaces: dict[str, Workspace] = {}
        self.tasks: set[asyncio.Task] = set()
        self.create_lock = asyncio.Lock()
        self.tutor = Tutor(self)
        self.voice = Voice(self)
        self.speech = Speech(s, self.tutor.ledger, self.spawn)
        self.notebooks = Notebooks(self)
        self.nbproxy = Proxy(self.notebooks.runner.host)
        self.nbcaps = Capabilities()
        self.jobs = Jobs(s.data_dir / "jobs", self.hub.broadcast, self, s.jobs_per_project, s.job_cost_cap_usd)
        self.jobs.register("notebook_run", notebook_run_job)
        self.jobs.register("notebook_build", build_notebook)

    def spawn(self, coro) -> asyncio.Task:
        t = asyncio.create_task(coro)
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)
        return t

    def emitter(self, project: str):
        async def emit(type_: str, payload: dict) -> None:
            await self.hub.broadcast(project, type_, payload)

        return emit

    def workspace(self, project: str) -> Workspace:
        if not PROJECT_ID.match(project):
            raise HTTPException(404, "no such project")
        ws = self.workspaces.get(project)
        if ws is None:
            root = self.s.repos_dir / project
            if not (root / ".git").is_dir():
                raise HTTPException(404, "no such project")
            ws = Workspace(root, project, self.s.commit_quiet_seconds, self.emitter(project))
            self.workspaces[project] = ws
        return ws

    async def on_source_ready(self, ws: Workspace, source_id: str) -> None:
        """A book finished processing: the tutor reviews it once (the book guide, decision 0024)."""
        if not (self.s.guide_auto and self.tutor.guides.configured):
            return
        got = ws.read(f"sources/{source_id}/source.json")
        if got and src.is_short(json.loads(got[0]), self.s.guide_min_pages):
            return  # a handout, not a book: no review unless asked for (⌘K "Rebuild book guide")
        await self.tutor.guides.start(ws, source_id)

    async def ensure_blobs(self) -> None:
        if not self.blobs_ready:
            await asyncio.to_thread(self.blobs.ensure_ready)
            self.blobs_ready = True


# ---------------------------------------------------------------------------------------------------------------
def create_app(settings: Settings | None = None) -> FastAPI:
    s = settings or get_settings()
    redact_logs()  # `?token=` (older voice workers) must not reach the access log

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        for d in (s.data_dir, s.repos_dir, s.data_dir / "tmp"):
            d.mkdir(parents=True, exist_ok=True)
        st.auth.bootstrap()
        st.spawn(_startup_blobs(st))
        st.spawn(_resume_sources(st))
        st.spawn(_startup_study(st))
        st.jobs.load()
        st.spawn(st.notebooks.recover())
        yield
        await st.jobs.shutdown()
        with contextlib.suppress(Exception):
            await st.notebooks.shutdown()
        await st.nbproxy.close()
        for h in list(st.tutor.idle.values()):
            h.cancel()
        for t in list(st.tasks):
            t.cancel()
        for ws in st.workspaces.values():
            with contextlib.suppress(Exception):
                await ws.flush()

    st = State(s)
    app = FastAPI(title="learnhub", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
    app.state.lh = st

    # --- auth plumbing ----------------------------------------------------------------------------------------
    def set_cookie(resp: Response, token: str) -> None:
        resp.set_cookie(
            s.cookie_name, token, max_age=s.session_days * 86400, httponly=True, secure=s.cookie_secure,
            samesite="lax", path="/",
        )  # fmt: skip

    @app.middleware("http")
    async def auth_middleware(request: Request, call_next):
        # cookie-authenticated writes must come from our own origin (on top of SameSite=Lax)
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path.startswith("/api/"):
            origin = request.headers.get("origin")
            if origin and origin.split("://", 1)[-1] != request.headers.get("host", ""):
                return JSONResponse({"detail": "cross-origin request refused"}, status_code=403)
        response = await call_next(request)
        refresh = getattr(request.state, "refresh_cookie", None)
        if refresh:
            set_cookie(response, refresh)
        return response

    def require_session(request: Request) -> Session:
        tok = token_from(request, s.cookie_name)
        sess, refreshed = st.auth.lookup(tok or "", client_ip(request))
        if sess is None:
            raise HTTPException(401, "login required")
        if refreshed and sess.kind == "browser" and request.cookies.get(s.cookie_name) == tok:
            request.state.refresh_cookie = tok  # sliding cookie
        request.state.session = sess
        return sess

    auth = Depends(require_session)

    def check_login(request: Request, body: LoginIn) -> str:
        ip = client_ip(request)
        st.auth.limiter.check(ip)
        if not st.auth.verify_credentials(body.password, body.totp):
            st.auth.limiter.failed(ip)
            raise HTTPException(401, "wrong password or code")
        st.auth.limiter.succeeded(ip)
        return ip

    @app.post("/api/auth/login")
    def login(request: Request, body: LoginIn):
        ip = check_login(request, body)
        ua = request.headers.get("user-agent", "")
        token, sess = st.auth.create_session("browser", body.name or _ua_name(ua), ip, ua)
        resp = JSONResponse({"session": sess.public(sess.id)})
        set_cookie(resp, token)
        return resp

    @app.post("/api/auth/device")
    def device_login(request: Request, body: LoginIn):
        ip = check_login(request, body)
        ua = request.headers.get("user-agent", "")
        token, sess = st.auth.create_session("device", body.name or "device", ip, ua)
        return {"token": token, "session": sess.public(sess.id)}

    @app.post("/api/auth/logout")
    def logout(request: Request, sess: Session = auth):
        st.auth.revoke(sess.id)
        resp = JSONResponse({"ok": True})
        resp.delete_cookie(s.cookie_name, path="/", secure=s.cookie_secure, httponly=True, samesite="lax")
        return resp

    @app.get("/api/auth/me")
    def me(sess: Session = auth):
        return {"session": sess.public(sess.id)}

    @app.get("/api/auth/sessions")
    def sessions(sess: Session = auth):
        return [x.public(sess.id) for x in st.auth.list_sessions()]

    @app.delete("/api/auth/sessions/{session_id}")
    def revoke(session_id: str, sess: Session = auth):
        if not st.auth.revoke(session_id):
            raise HTTPException(404, "no such session")
        return {"ok": True}

    @app.get("/api/health")
    def health():
        return {"ok": True}

    # --- projects ---------------------------------------------------------------------------------------------

    def project_info(pid: str) -> dict:
        root = s.repos_dir / pid
        title = pid
        with contextlib.suppress(OSError):
            first = strip_frontmatter((root / "PROJECT.md").read_text()).lstrip("\n").split("\n", 1)[0]
            if first.startswith("# "):
                title = first[2:].strip()
        return {"id": pid, "title": title}

    @app.get("/api/projects")
    def list_projects(_: Session = auth):
        if not s.repos_dir.is_dir():
            return []
        return [
            project_info(p.name)
            for p in sorted(s.repos_dir.iterdir())
            if PROJECT_ID.match(p.name) and (p / ".git").is_dir()
        ]

    @app.post("/api/projects", status_code=201)
    async def create_project(body: ProjectIn, _: Session = auth):
        async with st.create_lock:
            if body.id is not None:
                if not PROJECT_ID.match(body.id):
                    raise HTTPException(400, "id: lowercase letters, digits and dashes")
                if (s.repos_dir / body.id).exists():
                    raise HTTPException(409, "project exists")
                pid = body.id
            else:
                base = slugify(body.title, "project")
                pid, n = base, 2
                while (s.repos_dir / pid).exists():
                    pid, n = f"{base}-{n}", n + 1
            ws = await Workspace.create(
                s.repos_dir / pid, pid, body.title.strip(), s.commit_quiet_seconds, st.emitter(pid)
            )
            st.workspaces[pid] = ws
            return {**project_info(pid), "head": await ws.head()}

    @app.patch("/api/projects/{project}")
    async def rename_project(project: str, body: TitleIn, _: Session = auth):
        ws = ws_of(project)
        title = " ".join(body.title.split())
        if not title:
            raise HTTPException(400, "empty title")
        got = ws.read("PROJECT.md")
        text = strip_frontmatter(got[0].decode("utf-8", "replace")).lstrip("\n") if got else ""
        first, _, rest = text.partition("\n")
        text = f"# {title}\n" + (rest if first.startswith("# ") else text)
        try:
            await ws.write_commit("PROJECT.md", text.encode(), f"you: renamed project to {title}")
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e
        return project_info(project)

    # --- files ------------------------------------------------------------------------------------------------
    def ws_of(project: str) -> Workspace:
        return st.workspace(project)

    def conflict_response(c: Conflict) -> Response:
        headers = {"X-Exists": "1" if c.current is not None else "0"}
        if c.sha:
            headers["ETag"] = f'"{c.sha}"'
        return Response(c.current or b"", status_code=412, headers=headers, media_type="application/octet-stream")

    @app.get("/api/p/{project}/tree")
    def tree(project: str, prefix: str = "", _: Session = auth):
        try:
            return ws_of(project).tree(prefix)
        except BadPath as e:
            raise HTTPException(400, "bad path") from e

    @app.get("/api/p/{project}/file/{path:path}")
    def get_file(project: str, path: str, request: Request, _: Session = auth):
        try:
            got = ws_of(project).read(path)
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        if got is None:
            raise HTTPException(404, "no such file")
        data, sha = got
        etag = f'"{sha}"'
        headers = {"ETag": etag, "Cache-Control": "no-cache"}
        inm = request.headers.get("if-none-match")
        if inm and sha in [t.strip().removeprefix("W/").strip('"') for t in inm.split(",")]:
            return Response(status_code=304, headers=headers)
        mt = mimetypes.guess_type(path)[0] or "application/octet-stream"
        if mt.startswith("text/") or mt in ("application/json", "application/x-ndjson"):
            mt += "; charset=utf-8"
        return Response(data, headers=headers, media_type=mt)

    @app.put("/api/p/{project}/file/{path:path}")
    async def put_file(project: str, path: str, request: Request, _: Session = auth):
        ws = ws_of(project)
        data = await request.body()
        try:
            sha, created = await ws.put(
                path, data, request.headers.get("if-match"), request.headers.get("if-none-match"),
                device=request.headers.get("x-device"),
            )  # fmt: skip
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        except PreconditionRequired as e:
            raise HTTPException(428, "send If-Match: <sha> or If-None-Match: *") from e
        except Conflict as c:
            return conflict_response(c)
        return JSONResponse(
            {"path": path, "sha": sha}, status_code=201 if created else 200, headers={"ETag": f'"{sha}"'}
        )

    @app.delete("/api/p/{project}/file/{path:path}")
    async def delete_file(project: str, path: str, request: Request, _: Session = auth):
        ws = ws_of(project)
        try:
            await ws.delete(path, request.headers.get("if-match"), device=request.headers.get("x-device"))
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        except PreconditionRequired as e:
            raise HTTPException(428, "send If-Match: <sha>") from e
        except Conflict as c:
            if c.current is None:
                raise HTTPException(404, "no such file") from None
            return conflict_response(c)
        return Response(status_code=204)

    @app.post("/api/p/{project}/records/{path:path}")
    async def records(project: str, path: str, request: Request, _: Session = auth):
        ws = ws_of(project)
        try:
            body = await request.json()
        except ValueError as e:
            raise HTTPException(400, "body must be JSON") from e
        ops = body.get("ops") if isinstance(body, dict) and "ops" in body else [body]
        if not isinstance(ops, list) or not all(isinstance(o, dict) for o in ops):
            raise HTTPException(400, "body: {op, id, record?} or {ops: [...]}")
        try:
            sha, results = await ws.records(path, ops, device=request.headers.get("x-device"))
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e
        return JSONResponse({"path": path, "sha": sha, "results": results}, headers={"ETag": f'"{sha}"'})

    # --- git ----------------------------------------------------------------------------------------------------

    @app.get("/api/p/{project}/history")
    async def history(project: str, limit: int = 50, path: str | None = None, _: Session = auth):
        ws = ws_of(project)
        try:
            items = await ws.history(limit, path)
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        return {"pending": sorted(ws.pending), "commits": items}

    @app.post("/api/p/{project}/undo")
    async def undo(project: str, body: UndoIn, _: Session = auth):
        try:
            return await ws_of(project).undo(body.commit)
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e

    def guard_of(project: str):
        """Files that must not go away under the server: a chat whose turn is running (its save would bring it back)
        and a book still being extracted (likewise)."""

        def guard(files: list[str]) -> None:
            ws = st.workspace(project)
            for f in files:
                m = re.fullmatch(r"chats/([^/]+)\.jsonl", f)
                if m and (project, m.group(1)) in st.tutor.running:
                    raise RecordError(409, "the tutor is answering in this chat; stop it first")
                m = re.fullmatch(r"sources/([^/]+)/source\.json", f)
                if m:
                    with contextlib.suppress(OSError, ValueError, TypeError):
                        if json.loads(ws.read(f)[0]).get("status") == "processing":
                            raise RecordError(409, "the book is still being processed; try again when it is ready")

        return guard

    @app.post("/api/p/{project}/trash")
    async def trash(project: str, body: TrashIn, _: Session = auth):
        """Delete files (a path ending in "/" = everything under it) as one commit; undo with /restore."""
        try:
            return await ws_of(project).trash(body.paths, guard_of(project))
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e

    @app.post("/api/p/{project}/restore")
    async def restore(project: str, body: UndoIn, _: Session = auth):
        try:
            return await ws_of(project).restore(body.commit)
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e

    @app.post("/api/p/{project}/move")
    async def move(project: str, body: MoveIn, _: Session = auth):
        try:
            return await ws_of(project).move(body.from_, body.to, guard_of(project))
        except BadPath as e:
            raise HTTPException(400, "bad path") from e
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e

    @app.post("/api/p/{project}/commit")
    async def commit_now(project: str, _: Session = auth):
        """Commit your pending edits now instead of waiting for the quiet period."""
        return {"commit": await ws_of(project).flush()}

    # --- sources and blobs ----------------------------------------------------------------------------------------
    @app.get("/api/p/{project}/sources")
    def list_sources(project: str, _: Session = auth):
        ws = ws_of(project)
        out = []
        base = ws.root / "sources"
        if base.is_dir():
            for d in sorted(base.iterdir()):
                with contextlib.suppress(OSError, ValueError):
                    meta = json.loads((d / "source.json").read_text())
                    meta.pop("sizes", None)
                    guide = st.tutor.guides.public(project, d.name)
                    if guide is not None:
                        meta["guide"] = guide
                    out.append(meta)
        return out

    @app.post("/api/p/{project}/sources")
    async def upload_source(
        project: str,
        file: UploadFile = File(...),
        title: str | None = Form(None),
        id: str | None = Form(None),
        folder: str | None = Form(None),
        _: Session = auth,
    ):
        ws = ws_of(project)
        folder = folder_name(folder)  # uploaded while a book folder is open on Home: the book goes in it
        tmp = s.data_dir / "tmp" / f"upload-{secrets.token_hex(8)}.pdf"
        h, size, limit = hashlib.sha256(), 0, s.max_upload_mb * 1024 * 1024
        try:
            with tmp.open("wb") as f:
                while chunk := await file.read(1024 * 1024):
                    if size == 0 and not chunk.startswith(b"%PDF-"):
                        raise HTTPException(415, "not a PDF")
                    size += len(chunk)
                    if size > limit:
                        raise HTTPException(413, f"larger than {s.max_upload_mb} MB")
                    h.update(chunk)
                    f.write(chunk)
            if size == 0:
                raise HTTPException(400, "empty file")
            sha = h.hexdigest()
            # the same PDF twice in one project -> the existing source
            for d in sorted((ws.root / "sources").glob("*/source.json")):
                with contextlib.suppress(OSError, ValueError):
                    meta = json.loads(d.read_text())
                    if meta.get("sha256") == sha:
                        tmp.unlink(missing_ok=True)
                        return JSONResponse({**meta, "existing": True}, status_code=200)
            await st.ensure_blobs()
            if not await asyncio.to_thread(st.blobs.exists, sha):
                await asyncio.to_thread(st.blobs.put_file, sha, tmp, "application/pdf")
            filename = Path(file.filename or "book.pdf").name
            name = (title or "").strip() or Path(filename).stem
            if id is not None and not PROJECT_ID.match(id):
                raise HTTPException(400, "id: lowercase letters, digits and dashes")
            base = id or slugify(name, "source")
            sid, n = base, 2
            while (ws.root / "sources" / sid).exists():
                if id is not None:
                    raise HTTPException(409, "source id exists")
                sid, n = f"{base}-{n}", n + 1
            meta = {
                "v": 1, "id": sid, "title": name, "filename": filename, "sha256": sha, "size": size,
                "blob": src.blob_url(sha), "status": "processing", "added": now_iso(),
            }  # fmt: skip
            if not (title or "").strip():
                meta["title_from"] = "filename"  # replaced by the PDF's Title metadata if it has one
            if folder:
                meta["folder"] = folder
            sj = f"sources/{sid}/source.json"
            await ws.write_many({sj: src.source_json(meta)}, f"add source {sid}", group=f"sources/{sid}")
            await st.hub.broadcast(project, "file_changed", {"path": sj, "sha": ws.sha(sj), "by": "you"})
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        st.spawn(src.process(ws, sid, tmp, st.emitter(project), on_ready=st.on_source_ready))
        return JSONResponse(meta, status_code=202)

    @app.get("/api/p/{project}/sources/{source_id}/guide")
    def guide_status(project: str, source_id: str, _: Session = auth):
        ws = ws_of(project)
        if not PROJECT_ID.match(source_id) or ws.read(f"sources/{source_id}/source.json") is None:
            raise HTTPException(404, "no such source")
        return st.tutor.guides.public(project, source_id) or {"status": None}

    @app.post("/api/p/{project}/sources/{source_id}/guide", status_code=202)
    async def build_guide(project: str, source_id: str, body: GuideIn | None = None, _: Session = auth):
        """Build (or rebuild) the book guide in the background; progress comes as `guide_progress` events."""
        ws = ws_of(project)
        if not PROJECT_ID.match(source_id) or ws.read(f"sources/{source_id}/source.json") is None:
            raise HTTPException(404, "no such source")
        try:
            return await st.tutor.guides.start(ws, source_id, rebuild=body.rebuild if body else True)
        except LookupError as e:
            raise HTTPException(409, str(e)) from e
        except ValueError as e:
            raise HTTPException(409, str(e)) from e

    @app.get("/api/p/{project}/sources/{source_id}")
    def get_source(project: str, source_id: str, _: Session = auth):
        got = ws_of(project).read(f"sources/{source_id}/source.json") if PROJECT_ID.match(source_id) else None
        if got is None:
            raise HTTPException(404, "no such source")
        return Response(got[0], media_type="application/json", headers={"ETag": f'"{got[1]}"'})

    lang_guesses: dict[tuple[str, str, str], str] = {}  # (project, source, sha256) -> the guess from the book's text

    @app.get("/api/p/{project}/sources/{source_id}/lang")
    def source_lang(project: str, source_id: str, _: Session = auth):
        """The book's language for pronunciations: `lang` in source.json, else a guess from its page text."""
        ws = ws_of(project)
        got = ws.read(f"sources/{source_id}/source.json") if PROJECT_ID.match(source_id) else None
        if got is None:
            raise HTTPException(404, "no such source")
        meta = json.loads(got[0])
        if norm_lang(meta.get("lang")):
            return {"lang": norm_lang(meta["lang"]), "guessed": False}
        key = (project, source_id, str(meta.get("sha256") or ""))
        if key not in lang_guesses:
            pages = sorted((ws.root / "sources" / source_id / "pages").glob("*.txt"))
            step = max(1, len(pages) // 40)  # about 40 pages spread over the book
            text = "\n".join(p.read_text(errors="replace")[:4000] for p in pages[::step])
            if meta.get("status") != "ready":
                return {"lang": guess_book_lang(text), "guessed": True}  # not kept: more pages are coming
            lang_guesses[key] = guess_book_lang(text)
        return {"lang": lang_guesses[key], "guessed": True}

    def folder_name(name: str | None) -> str:
        try:
            return src.clean_folder(name)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.patch("/api/p/{project}/sources/{source_id}")
    async def patch_source(project: str, source_id: str, body: SourcePatch, _: Session = auth):
        """Rename a book (`title`) and/or move it to a folder (`folder`; "" or null = the top level). The file stays
        where it is: the folder is a field in source.json, and a new folder name is added to sources/folders.json."""
        ws = ws_of(project)
        sj = f"sources/{source_id}/source.json"
        got = ws.read(sj) if PROJECT_ID.match(source_id) else None
        if got is None:
            raise HTTPException(404, "no such source")
        meta = json.loads(got[0])
        files: dict[str, bytes] = {}
        what = []
        if "title" in body.model_fields_set:
            title = " ".join((body.title or "").split())
            if not title:
                raise HTTPException(400, "empty title")
            meta["title"] = title
            meta.pop("title_from", None)  # yours now: extraction won't put the PDF's own title over it
            what.append(f"renamed book {source_id} to {title}")
        if "folder" in body.model_fields_set:
            if meta.get("status") == "processing":
                raise HTTPException(409, "the book is still being processed; try again when it is ready")
            folder = folder_name(body.folder)
            if folder:
                meta["folder"] = folder
                listed = src.listed_folders(ws)
                if folder not in listed:
                    files[src.FOLDERS] = src.folders_json([*listed, folder])
                what.append(f"moved book {source_id} to {folder}")
            else:
                meta.pop("folder", None)
                what.append(f"moved book {source_id} out of its folder")
        if "lang" in body.model_fields_set:
            if (body.lang or "").strip():
                lang = norm_lang(body.lang)
                if not lang:
                    raise HTTPException(400, "lang must be a language code such as es or pt-BR")
                meta["lang"] = lang
                what.append(f"set the language of book {source_id} to {lang}")
            else:
                meta.pop("lang", None)
                what.append(f"cleared the language of book {source_id}")
        if not what:
            raise HTTPException(400, "nothing to change: send title, folder and/or lang")
        files[sj] = src.source_json(meta)
        try:
            await ws.write_commit_files(files, "you: " + "; ".join(what))
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e
        meta.pop("sizes", None)
        return meta

    # --- book folders on Home (a `folder` field in source.json; sources/folders.json keeps empty ones) ------------
    @app.get("/api/p/{project}/book-folders")
    def list_book_folders(project: str, _: Session = auth):
        return {"folders": src.read_folders(ws_of(project))}

    @app.post("/api/p/{project}/book-folders", status_code=201)
    async def create_book_folder(project: str, body: FolderIn, _: Session = auth):
        ws = ws_of(project)
        name = folder_name(body.name)
        if not name:
            raise HTTPException(400, "empty folder name")
        listed = src.listed_folders(ws)
        if name not in listed:
            try:
                await ws.write_commit(src.FOLDERS, src.folders_json([*listed, name]), f"you: new book folder {name}")
            except RecordError as e:
                raise HTTPException(e.status, e.message) from e
        return {"name": name, "folders": src.read_folders(ws)}

    @app.patch("/api/p/{project}/book-folders/{name}")
    async def rename_book_folder(project: str, name: str, body: FolderIn, _: Session = auth):
        """Rename a folder: every book in it and folders.json change in one commit."""
        ws = ws_of(project)
        new = folder_name(body.name)
        if not new:
            raise HTTPException(400, "empty folder name")
        existing = src.read_folders(ws)
        if name not in existing:
            raise HTTPException(404, "no such folder")
        if new == name:
            return {"name": new, "folders": existing}
        if new in existing:
            raise HTTPException(409, f"there is already a folder {new}")
        files = {src.FOLDERS: src.folders_json([new if f == name else f for f in src.listed_folders(ws)] + [new])}
        for meta in src.all_meta(ws):
            if meta.get("folder") == name and PROJECT_ID.match(str(meta.get("id"))):
                meta["folder"] = new
                files[f"sources/{meta['id']}/source.json"] = src.source_json(meta)
        try:
            await ws.write_commit_files(files, f"you: renamed book folder {name} to {new}")
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e
        return {"name": new, "folders": src.read_folders(ws)}

    @app.delete("/api/p/{project}/book-folders/{name}")
    async def delete_book_folder(project: str, name: str, _: Session = auth):
        """Delete an empty folder (move its books out first)."""
        ws = ws_of(project)
        if name not in src.read_folders(ws):
            raise HTTPException(404, "no such folder")
        if any(m.get("folder") == name for m in src.all_meta(ws)):
            raise HTTPException(409, "the folder has books; move them out first")
        listed = src.listed_folders(ws)
        try:
            await ws.write_commit(src.FOLDERS, src.folders_json([f for f in listed if f != name]),
                                  f"you: deleted book folder {name}")  # fmt: skip
        except RecordError as e:
            raise HTTPException(e.status, e.message) from e
        return Response(status_code=204)

    @app.get("/api/blobs/{sha}")
    async def get_blob(sha: str, request: Request, _: Session = auth):
        if not SHA256.match(sha):
            raise HTTPException(404, "no such blob")
        await st.ensure_blobs()
        size = await asyncio.to_thread(st.blobs.size, sha)
        if size is None:
            raise HTTPException(404, "no such blob")
        headers = {
            "ETag": f'"{sha}"',
            "Cache-Control": "private, max-age=31536000, immutable",
            "Accept-Ranges": "bytes",
        }
        if request.headers.get("if-none-match", "").strip('"') == sha:
            return Response(status_code=304, headers=headers)
        start = end = None
        m = re.fullmatch(r"bytes=(\d*)-(\d*)", request.headers.get("range", "").strip())
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
            else:  # suffix range: the last N bytes
                start, end = max(0, size - int(m.group(2))), size - 1
            if start >= size or start > end:
                return Response(status_code=416, headers={"Content-Range": f"bytes */{size}"})
            headers["Content-Range"] = f"bytes {start}-{end}/{size}"
            headers["Content-Length"] = str(end - start + 1)
            status = 206
        else:
            headers["Content-Length"] = str(size)
            status = 200
        it = st.blobs.open(sha, start, end)

        async def body():
            while True:
                chunk = await asyncio.to_thread(next, it, None)
                if chunk is None:
                    break
                yield chunk

        return StreamingResponse(body(), status_code=status, headers=headers, media_type="application/pdf")

    # --- tutor: chats (the turns themselves run over the live channel) ------------------------------------------
    @app.get("/api/tutor")
    async def tutor_status(_: Session = auth):
        return await st.tutor.status()

    @app.get("/api/p/{project}/chats")
    def list_chats(project: str, _: Session = auth):
        return chatmod.list_chats(ws_of(project))

    @app.get("/api/p/{project}/chats/{chat_id}")
    def get_chat(project: str, chat_id: str, _: Session = auth):
        ws = ws_of(project)
        chat = chatmod.load(ws, chat_id) if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", chat_id) else None
        if chat is None:
            raise HTTPException(404, "no such chat")
        out = chat.public()
        nbcommon.refresh_cards(out["messages"], st.jobs)  # job cards as the jobs are now
        return out

    @app.post("/api/p/{project}/chats", status_code=201)
    async def new_chat(project: str, body: ChatIn | None = None, _: Session = auth):
        ws = ws_of(project)
        try:
            # not saved yet: the first chat_send writes it (no empty chats)
            chat = await st.tutor.create_chat(
                ws, (body.source if body else None) or None, body.model if body else None, save=False
            )
        except LookupError as e:
            raise HTTPException(400, str(e)) from e
        return chat.summary()

    @app.patch("/api/p/{project}/chats/{chat_id}")
    async def patch_chat(project: str, chat_id: str, body: ChatPatch, _: Session = auth):
        ws = ws_of(project)
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", chat_id):
            raise HTTPException(404, "no such chat")
        title = " ".join(body.title.split()) if body.title is not None else None
        if body.model is None and title is None:
            raise HTTPException(400, "send model and/or title")
        if title == "":
            raise HTTPException(400, "empty title")
        try:
            if body.model is not None:
                chat = await st.tutor.set_chat_model(ws, chat_id, body.model)
            if title is not None:
                chat = await st.tutor.set_chat_title(ws, chat_id, title)
        except LookupError as e:
            raise HTTPException(404, str(e)) from e
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
        except Conflict:
            raise HTTPException(409, "the chat is changing; try again") from None
        return chat.summary()

    # --- the learner's settings (usersettings.py) ---------------------------------------------------------------
    def settings_out() -> dict:
        return {"voice": st.voice.settings.voice(), "voice_defaults": st.voice.defaults(),
                "voice_options": usersettings.options(), "tutor": st.voice.settings.tutor()}  # fmt: skip

    @app.get("/api/settings")
    def get_user_settings(_: Session = auth):
        return settings_out()

    @app.put("/api/settings/voice")
    def put_voice_settings(body: dict = Body(...), _: Session = auth):
        try:
            st.voice.settings.update_voice(body, [m["id"] for m in st.tutor.models.list()])
        except usersettings.SettingsError as e:
            raise HTTPException(400, str(e)) from e
        return settings_out()

    @app.put("/api/settings/tutor")
    def put_tutor_settings(body: dict = Body(...), _: Session = auth):
        try:
            st.voice.settings.update_tutor(body, [m["id"] for m in st.tutor.models.list()])
        except usersettings.SettingsError as e:
            raise HTTPException(400, str(e)) from e
        return settings_out()

    # --- voice (spike S9) ---------------------------------------------------------------------------------------
    @app.get("/api/voice")
    def voice_status(_: Session = auth):
        return st.voice.status()

    @app.get("/api/voice/voices")
    async def voice_voices(_: Session = auth):
        try:
            return {"voices": await st.voice.voices()}
        except LookupError as e:
            raise HTTPException(503, str(e)) from e
        except httpx.HTTPError as e:
            raise HTTPException(503, f"ElevenLabs is not reachable: {e}") from e

    @app.post("/api/p/{project}/voice/token")
    async def voice_token(project: str, body: VoiceTokenIn, _: Session = auth):
        ws = ws_of(project)
        if body.chat_id and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", body.chat_id):
            raise HTTPException(404, "no such chat")
        try:
            return await st.voice.token(ws, body.chat_id, body.device)
        except LookupError as e:
            raise HTTPException(404 if "chat" in str(e) else 503, str(e)) from e

    # --- pronunciation audio (tts.py) ---------------------------------------------------------------------------
    @app.get("/api/tts")
    async def tts(request: Request, text: str = "", lang: str = "", _: Session = auth):
        try:
            path, key = await st.speech.audio(text, lang or None)
        except TtsError as e:
            raise HTTPException(e.status, str(e)) from e
        headers = {"ETag": f'"{key}"', "Cache-Control": "private, max-age=31536000, immutable"}
        if request.headers.get("if-none-match", "").strip('"') == key:
            return Response(status_code=304, headers=headers)
        return FileResponse(path, media_type="audio/mpeg", headers=headers)

    # --- notebooks (docs/spec/13-notebooks-contract.md) --------------------------------------------------------
    def nb_error(e: NotebookError) -> HTTPException:
        return HTTPException(e.status, e.message)

    @app.get("/api/p/{project}/notebooks")
    def list_notebooks(project: str, _: Session = auth):
        return st.notebooks.list(ws_of(project))

    @app.post("/api/p/{project}/notebooks", status_code=201)
    async def create_notebook(project: str, body: NotebookIn, _: Session = auth):
        try:
            return await st.notebooks.create(ws_of(project), body.title, body.notebook)
        except NotebookError as e:
            raise nb_error(e) from e

    @app.get("/api/p/{project}/notebooks/{name}/outputs")
    def notebook_outputs(project: str, name: str, _: Session = auth):
        ws = ws_of(project)
        try:
            out = read_outputs(ws, name) if ws.read(notebook_path(name)) else None
        except NotebookError as e:
            raise nb_error(e) from e
        if out is None:
            raise HTTPException(404, "no outputs (the notebook has not run yet)")
        for c in out["cells"]:
            for o in c["outputs"]:
                if isinstance(o.get("data"), bytes):
                    o["data"] = base64.b64encode(o["data"]).decode()
        return out

    @app.post("/api/p/{project}/notebooks/{name}/session")
    async def start_notebook_session(project: str, name: str, body: NbClientIn | None = None, _: Session = auth):
        try:
            return await st.notebooks.start(ws_of(project), name, body.client if body else None)
        except NotebookError as e:
            raise nb_error(e) from e

    @app.get("/api/p/{project}/notebooks/{name}/session")
    def get_notebook_session(project: str, name: str, _: Session = auth):
        ws_of(project)
        try:
            return st.notebooks.session_of(project, name).public(s.notebook_idle_seconds)
        except NotebookError as e:
            raise nb_error(e) from e

    @app.post("/api/p/{project}/notebooks/{name}/session/heartbeat")
    def notebook_heartbeat(project: str, name: str, body: NbClientIn | None = None, _: Session = auth):
        ws_of(project)
        try:
            return st.notebooks.heartbeat(project, name, body.client if body else None)
        except NotebookError as e:
            raise nb_error(e) from e

    @app.post("/api/p/{project}/notebooks/{name}/session/sync")
    async def notebook_sync_now(project: str, name: str, _: Session = auth):
        ws_of(project)
        try:
            st.notebooks.session_of(project, name)
            got = await st.notebooks.sync_project(project, name)
            return got[0] if got else {}
        except NotebookError as e:
            raise nb_error(e) from e

    @app.delete("/api/p/{project}/notebooks/{name}/session")
    async def stop_notebook_session(project: str, name: str, client: str | None = None, force: bool = False,
                                    _: Session = auth):  # fmt: skip
        ws_of(project)
        try:
            return await st.notebooks.leave(project, name, client, force)
        except NotebookError as e:
            raise nb_error(e) from e

    @app.post("/api/p/{project}/notebooks/{name}/run", status_code=202)
    async def run_notebook(project: str, name: str, _: Session = auth):
        ws = ws_of(project)
        try:
            if ws.read(notebook_path(name)) is None:
                raise HTTPException(404, "no such notebook")
            job = await st.jobs.submit(project, "notebook_run", f"Run notebook {name}", {"notebook": name})
        except (NotebookError, JobError) as e:
            raise HTTPException(e.status, e.message) from e
        return job.public()

    def nb_session(project: str, session_id: str):
        try:
            sess = st.notebooks.get(project, session_id)
        except NotebookError as e:
            raise nb_error(e) from e
        if sess.state != "running":
            raise HTTPException(410, "the notebook session has ended")
        return sess

    # the notebook host (nbhost.py): the app mints a one-time token, the iframe redeems it on the notebook host for a
    # cookie of that host scoped to the session's path; the guard keeps the two hosts' routes apart
    def nb_origin() -> str:
        return origin_of(s.notebook_origin)

    @app.post("/api/p/{project}/notebooks/{name}/session/embed")
    def embed_notebook_session(project: str, name: str, request: Request, sess_login: Session = auth):
        ws_of(project)
        origin = nb_origin()
        if not origin:
            raise HTTPException(503, "notebooks need LEARNHUB_NOTEBOOK_ORIGIN (the notebook host)")
        try:
            sess = st.notebooks.session_of(project, name)
        except NotebookError as e:
            raise nb_error(e) from e
        app_origin = origin_of(s.app_origin) or origin_of(request.headers.get("origin", "")) or origin_of(
            f"{'https' if s.cookie_secure else request.url.scheme}://{request.headers.get('host', '')}")  # fmt: skip
        token = st.nbcaps.mint(project, sess.id, sess_login.id, app_origin)
        return {"url": f"{origin}{sess.base_url}/?token={token}", "origin": origin, "session": sess.id,
                "expires_in": TOKEN_SECONDS}  # fmt: skip

    def nb_grant(request: Request | WebSocket, project: str, session_id: str) -> Grant | None:
        g = st.nbcaps.check(request.cookies.get(NB_COOKIE), project, session_id)
        return g if g is not None and st.auth.alive(g.login) else None

    def nb_headers(g: Grant | None) -> dict:
        ancestors = g.app_origin if g and g.app_origin else "'none'"
        return {"Content-Security-Policy": f"frame-ancestors {ancestors}", "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"}  # fmt: skip

    def nb_refused(status: int, msg: str, g: Grant | None = None) -> Response:
        return JSONResponse({"detail": msg}, status_code=status, headers=nb_headers(g))

    @app.api_route("/api/p/{project}/nb/{session_id}", methods=["GET", "HEAD"], include_in_schema=False)
    def nb_root(project: str, session_id: str, request: Request):
        q = f"?{request.url.query}" if request.url.query else ""
        return Response(status_code=307, headers={"Location": f"/api/p/{project}/nb/{session_id}/{q}"})

    @app.api_route(
        "/api/p/{project}/nb/{session_id}/{path:path}", include_in_schema=False,
        methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    )  # fmt: skip
    async def nb_proxy(project: str, session_id: str, path: str, request: Request):
        token = request.query_params.get("token")
        if token is not None and path == "" and request.method == "GET":
            got = st.nbcaps.redeem(token, project, session_id)
            if got is None or not st.auth.alive(got[1].login):
                return nb_refused(401, "this notebook link has expired: open the notebook again in learnhub")
            cookie, g = got
            rest = urlencode([(k, v) for k, v in parse_qsl(request.url.query, keep_blank_values=True) if k != "token"])
            base = f"/api/p/{project}/nb/{session_id}/"
            resp = Response(status_code=303, headers={"Location": base + (f"?{rest}" if rest else ""), **nb_headers(g)})
            resp.set_cookie(NB_COOKIE, cookie, httponly=True, secure=s.cookie_secure, samesite="lax", path=base)
            return resp
        g = nb_grant(request, project, session_id)
        if g is None:
            return nb_refused(401, "open the notebook in learnhub (no notebook login here)")
        try:
            sess = nb_session(project, session_id)
        except HTTPException as e:
            return nb_refused(e.status_code, str(e.detail), g)
        st.notebooks.seen(sess)
        return await st.nbproxy.http(sess, path, request, frame=nb_headers(g)["Content-Security-Policy"])

    @app.websocket("/api/p/{project}/nb/{session_id}/{path:path}")
    async def nb_proxy_ws(websocket: WebSocket, project: str, session_id: str, path: str):
        origin = websocket.headers.get("origin")
        if origin and origin_of(origin) != nb_origin():
            await websocket.close(code=4403, reason="cross-origin connection refused")
            return
        if nb_grant(websocket, project, session_id) is None:
            await websocket.close(code=4401, reason="login required")
            return
        try:
            sess = st.notebooks.get(project, session_id)
        except NotebookError:
            sess = None
        if sess is None or sess.state != "running":
            await websocket.close(code=4404, reason="no such notebook session")
            return
        st.notebooks.seen(sess)
        await st.nbproxy.websocket(sess, path, websocket, lambda: st.notebooks.seen(sess))

    # --- background jobs (jobs.py) ------------------------------------------------------------------------------
    def job_error(e: JobError) -> HTTPException:
        return HTTPException(e.status, e.message)

    @app.get("/api/p/{project}/jobs")
    def list_jobs(project: str, status: str | None = None, limit: int = 50, _: Session = auth):
        ws_of(project)
        return st.jobs.list(project, status, limit)

    @app.post("/api/p/{project}/jobs", status_code=201)
    async def create_job(project: str, body: JobIn, _: Session = auth):
        ws_of(project)
        try:
            job = await st.jobs.submit(project, body.kind, body.title or body.kind, body.params, body.chat_id,
                                       body.cost_cap_usd)  # fmt: skip
        except JobError as e:
            raise job_error(e) from e
        return job.public()

    @app.get("/api/p/{project}/jobs/{job_id}")
    def get_job(project: str, job_id: str, _: Session = auth):
        ws_of(project)
        try:
            return st.jobs.get(project, job_id).public()
        except JobError as e:
            raise job_error(e) from e

    @app.get("/api/p/{project}/jobs/{job_id}/log")
    def job_log(project: str, job_id: str, after: int = 0, tail: int = 200, _: Session = auth):
        ws_of(project)
        try:
            return st.jobs.read_log(project, job_id, after, tail)
        except JobError as e:
            raise job_error(e) from e

    @app.post("/api/p/{project}/jobs/{job_id}/cancel")
    async def cancel_job(project: str, job_id: str, _: Session = auth):
        ws_of(project)
        try:
            return (await st.jobs.cancel(project, job_id)).public()
        except JobError as e:
            raise job_error(e) from e

    # --- live channel -------------------------------------------------------------------------------------------
    @app.get("/api/p/{project}/devices")
    def devices(project: str, _: Session = auth):
        ws_of(project)
        return st.hub.devices(project)

    @app.websocket("/api/p/{project}/ws")
    async def live(websocket: WebSocket, project: str):
        tok = token_from(websocket, s.cookie_name)
        worker = st.voice.is_worker_token(tok)  # the voice worker (voice.py) connects like a device
        sess = None if worker else st.auth.lookup(tok or "", client_ip(websocket))[0]
        await websocket.accept()
        origin = websocket.headers.get("origin")
        if origin and origin.split("://", 1)[-1] != websocket.headers.get("host", ""):
            await websocket.close(code=4403, reason="cross-origin connection refused")
            return
        if sess is None and not worker:
            await websocket.close(code=4401, reason="login required")
            return
        try:
            st.workspace(project)
        except HTTPException:
            await websocket.close(code=4404, reason="no such project")
            return
        conn = Conn(websocket, project, WORKER_SESSION if worker else sess.id)
        st.hub.add(conn)
        await st.hub.run(conn)

    # --- web build ----------------------------------------------------------------------------------------------
    web_root = (s.web_dist if s.web_dist and (s.web_dist / "index.html").is_file() else STATIC).resolve()

    @app.get("/{path:path}", include_in_schema=False)
    def web(path: str):
        if path.startswith("api/"):
            raise HTTPException(404, "not found")
        p = (web_root / path).resolve()
        if path and p.is_file() and p.is_relative_to(web_root):
            cache = "public, max-age=31536000, immutable" if "/assets/" in f"/{path}" else "no-cache"
            return FileResponse(p, headers={"Cache-Control": cache})
        # a missing file, not an app route (app routes under /p/ may end in a file name: /p/x/notes/a.md)
        if "." in path.rsplit("/", 1)[-1] and not path.startswith("p/"):
            raise HTTPException(404, "not found")
        return FileResponse(web_root / "index.html", headers={"Cache-Control": "no-cache"})

    # outermost: the notebook host answers only the notebook proxy, the app's host never does
    app.add_middleware(NbHostGuard, nb_origin=lambda: origin_of(s.notebook_origin))
    return app


def _ua_name(ua: str) -> str:
    for key, name in (("iPad", "iPad"), ("iPhone", "iPhone"), ("Firefox", "Firefox"), ("Edg/", "Edge"),
                      ("Chrome", "Chrome"), ("Safari", "Safari"), ("curl", "curl")):  # fmt: skip
        if key in ua:
            return name
    return "browser"


async def _startup_blobs(st: State) -> None:
    for attempt in range(30):
        try:
            await st.ensure_blobs()
            return
        except Exception as e:  # the object store may still be starting
            if attempt == 29:
                log.error("object store not reachable: %s", e)
            await asyncio.sleep(2)


async def _resume_sources(st: State) -> None:
    """Sources left in `processing` by a restart: fetch the PDF back from the store and extract again."""
    if not st.s.repos_dir.is_dir():
        return
    for sj in st.s.repos_dir.glob("*/sources/*/source.json"):
        try:
            meta = json.loads(sj.read_text())
            if meta.get("status") != "processing":
                continue
            project = sj.parents[2].name
            ws = st.workspace(project)
            await st.ensure_blobs()
            tmp = st.s.data_dir / "tmp" / f"resume-{secrets.token_hex(8)}.pdf"
            await asyncio.to_thread(st.blobs.get_to_file, meta["sha256"], tmp)
            await src.process(ws, meta["id"], tmp, st.emitter(project), on_ready=st.on_source_ready)
        except Exception:
            log.exception("could not resume %s", sj)


async def _startup_study(st: State) -> None:
    """Projects still on the single MEMORY.md get one file per memory; book guides a restart cut short resume."""
    if st.s.repos_dir.is_dir():
        for root in sorted(st.s.repos_dir.iterdir()):
            if PROJECT_ID.match(root.name) and (root / ".git").is_dir() and (root / "MEMORY.md").is_file():
                try:
                    await memory_ensure(st.workspace(root.name))
                except Exception:
                    log.exception("could not convert the memory of %s", root.name)
    try:
        await st.tutor.guides.resume_all()
    except Exception:
        log.exception("could not resume book guides")
