"""Notebooks: marimo notebooks at `notebooks/<slug>.py`, live sessions in the sandbox, headless runs, outputs.

- A session is a `marimo edit` server in the sandbox service (apps/server/sandbox/notebooks.py) for one notebook, in
  a private copy of the project. The browser reaches it only through the api: `/api/p/<project>/nb/<session>/…`
  (HTTP and WebSocket, main.py) with the learner's login; the proxy adds the session's own bearer token, which never
  reaches the browser. marimo serves under that base path (`--base-url`).
- Sync, every `notebook_sync_seconds`: what the editor saved under `notebooks/` is written into the workspace (your
  edits, committed `you: notebook <slug>` after the quiet period); what changed in the workspace (a tutor edit) is
  pushed into the session, where marimo (`--watch`) reloads it. Changed on both sides: the editor's version wins, the
  workspace's is reported as a conflict (it stays in git history).
- A session ends when the web stops it, after `notebook_idle_seconds` without heartbeat or proxied traffic, or when
  the sandbox kills it (memory limit). Its last edits are synced first.
- Headless runs (`run`) execute a notebook top to bottom in the sandbox and return the session json (outputs).

docs/spec/13-notebooks-contract.md is the reference for these APIs.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import html
import json
import logging
import re
import secrets
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

import httpx

from .util import iso, now_iso, slugify

log = logging.getLogger("learnhub.notebooks")

SLUG = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
SESSION_ID = re.compile(r"^[0-9a-f]{32}$")
SKIP_DIRS = {"__pycache__", ".ipynb_checkpoints", ".venv", "node_modules"}
# notebooks/ is on the kernel's import path: a notebook named like a package hides it (`import torch` would import
# notebooks/torch.py)
SHADOWING = {"marimo", "torch", "torch_geometric", "numpy", "pandas", "scipy", "sklearn", "networkx", "sympy",
             "matplotlib", "math", "random", "json", "time", "os", "sys", "re", "collections", "functools", "typing",
             "statistics", "itertools", "string", "test", "app", "mo"}  # fmt: skip
CLIENT_TTL = 90.0  # seconds a tab counts as open after its last heartbeat (the web sends one every 30 s)

TEMPLATE = '''import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium", app_title={title!r})


@app.cell
def _():
    import marimo as mo
    return (mo,)


@app.cell
def _(mo):
    mo.md(r"""
    # {md_title}
    """)
    return


if __name__ == "__main__":
    app.run()
'''


class NotebookError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


class SandboxDown(NotebookError):
    def __init__(self, message: str):
        super().__init__(503, f"sandbox unavailable: {message}")


def notebook_path(slug: str) -> str:
    if not SLUG.match(slug or ""):
        raise NotebookError(400, "notebook: lowercase letters, digits, - and _ (the file is notebooks/<slug>.py)")
    return f"notebooks/{slug}.py"


def session_json_path(slug: str) -> str:
    return f"notebooks/__marimo__/session/{slug}.py.json"


def synced(path: str) -> bool:
    """Files under notebooks/ that sync with sessions (never the cache, bytecode or temp files)."""
    parts = path.split("/")
    if parts[0] != "notebooks" or any(p in SKIP_DIRS for p in parts) or parts[-1].startswith(".tmp-"):
        return False
    return not (len(parts) >= 3 and parts[1] == "__marimo__" and parts[2] == "cache")


def blank_session(path: str, data: bytes | None) -> bool:
    """An editor's session json with no output at all. marimo writes one when the editor opens without running
    anything (the stored outputs it shows are not the kernel's) and again when it shuts down; it must never replace
    the stored outputs of the last run, or the next open would show nothing."""
    if data is None or "/__marimo__/session/" not in f"/{path}" or not path.endswith(".json"):
        return False
    try:
        cells = json.loads(data).get("cells")
    except (ValueError, AttributeError):
        return False
    if not isinstance(cells, list):
        return False
    for c in cells:
        if not isinstance(c, dict) or c.get("console"):
            return False
        for o in c.get("outputs") or []:
            if not isinstance(o, dict) or o.get("type") != "data":
                return False
            if any(v not in ("", None) for v in (o.get("data") or {}).values()):
                return False
    return True


def workspace_state(ws) -> dict[str, str]:
    """git sha of every synced file under notebooks/ in the workspace."""
    return {p: sha for p in ws.files_under("notebooks") if synced(p) and (sha := ws.sha(p)) is not None}


# --------------------------------------------------------------------------------------------- outputs
_TAG = re.compile(r"<[^>]+>")


def html_text(s: str) -> str:
    return html.unescape(_TAG.sub("", s or "")).strip()


def _data_url(v: str) -> tuple[str, bytes] | None:
    m = re.match(r"^data:([\w/+.-]+);base64,(.*)$", v or "", re.S)
    if not m:
        return None
    try:
        return m.group(1), base64.b64decode(m.group(2))
    except ValueError:
        return None


def _items(mime: str, value: Any) -> list[dict]:
    """One output value as items: {kind: text|markdown|html|image|json, mimetype, text?, data?}."""
    if mime == "application/vnd.marimo+mimebundle":
        try:
            bundle = json.loads(value) if isinstance(value, str) else value
        except ValueError:
            return []
        out: list[dict] = []
        if isinstance(bundle, dict):
            images = [(m, v) for m, v in bundle.items() if m.startswith("image/")]
            for m, v in images or list(bundle.items())[:1]:
                out += _items(m, v)
        return out
    if mime.startswith("image/"):
        if mime == "image/svg+xml" and isinstance(value, str) and value.lstrip().startswith("<"):
            return [{"kind": "image", "mimetype": mime, "data": value.encode()}]
        got = _data_url(value) if isinstance(value, str) else None
        return [{"kind": "image", "mimetype": got[0] if got else mime, "data": got[1]}] if got else []
    if not isinstance(value, str):
        return [{"kind": "json", "mimetype": mime, "text": json.dumps(value)[:20000]}]
    if mime == "text/plain":
        return [{"kind": "text", "mimetype": mime, "text": value}] if value.strip() else []
    if mime == "text/markdown":
        return [{"kind": "markdown", "mimetype": mime, "text": html_text(value), "html": value}]
    if mime == "text/html":
        # a figure or table rendered by marimo can carry its image inline
        imgs = re.findall(r'src="(data:image/[\w+.-]+;base64,[^"]+)"', value)
        out = [{"kind": "image", "mimetype": g[0], "data": g[1]} for u in imgs if (g := _data_url(u))]
        text = html_text(value)
        if text or not out:
            out.append({"kind": "html", "mimetype": mime, "text": text, "html": value})
        return out
    if mime == "application/json":
        return [{"kind": "json", "mimetype": mime, "text": value}]
    return [{"kind": "text", "mimetype": mime, "text": value}]


def parse_session(doc: dict) -> list[dict]:
    """A marimo session json (`notebooks/__marimo__/session/<slug>.py.json`) as cells in notebook order:
    {index, id, code_hash, status: ok|error|empty, outputs: [item], errors: [{name, message, traceback}],
     console: [{stream, text}]}; image items carry `data` (bytes)."""
    cells = []
    for i, c in enumerate(doc.get("cells") or []):
        outputs, errors = [], []
        for o in c.get("outputs") or []:
            if o.get("type") == "error":
                errors.append({"name": o.get("ename") or "Error", "message": o.get("evalue") or "",
                               "traceback": html_text("\n".join(o.get("traceback") or []))})  # fmt: skip
            elif isinstance(o.get("data"), dict):
                for mime, value in o["data"].items():
                    outputs += _items(mime, value)
        console = []
        for k in c.get("console") or []:
            text = k.get("text") or ""
            if k.get("mimetype") == "application/vnd.marimo+traceback":
                text = html_text(text)
            if text:
                console.append({"stream": k.get("name") or "stdout", "text": text})
        status = "error" if errors else ("ok" if outputs or console else "empty")
        cells.append({"index": i, "id": c.get("id"), "code_hash": c.get("code_hash"), "status": status,
                      "outputs": outputs, "errors": errors, "console": console})  # fmt: skip
    return cells


def read_outputs(ws, slug: str) -> dict | None:
    """The stored outputs of a notebook (its last run, in a session or headless), or None when it has none.
    {path, updated (iso, the file's mtime), marimo_version, cells: parse_session(...)}"""
    path = session_json_path(slug)
    got = ws.read(path)
    if got is None:
        return None
    try:
        doc = json.loads(got[0])
    except ValueError:
        return None
    meta = doc.get("metadata") or {}
    return {"path": path, "updated": iso(ws.abspath(path).stat().st_mtime),
            "marimo_version": meta.get("marimo_version"), "cells": parse_session(doc)}  # fmt: skip


def notebook_title(src: str, slug: str) -> str:
    m = re.search(r"app_title\s*=\s*(['\"])(.+?)\1", src)
    if m:
        return m.group(2)
    m = re.search(r"^\s*#\s+(.+)$", src, re.M)
    return m.group(1).strip() if m else slug


# --------------------------------------------------------------------------------------------- runner client
class Runner:
    """The sandbox runner's /nb routes (apps/server/sandbox/runner.py)."""

    def __init__(self, settings):
        self.s = settings
        self.client = httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(30.0, connect=5.0))

    @property
    def configured(self) -> bool:
        return bool((self.s.sandbox_token or "").strip())

    @property
    def host(self) -> str:
        """Where session ports are reached: the sandbox service's host."""
        return self.s.notebook_host or urlparse(self.s.sandbox_url).hostname or "sandbox"

    async def call(self, method: str, path: str, body: dict | None = None, timeout: float = 30.0) -> dict:
        token = (self.s.sandbox_token or "").strip()
        if not token:
            raise SandboxDown("LEARNHUB_SANDBOX_TOKEN is not set")
        try:
            r = await self.client.request(
                method, self.s.sandbox_url.rstrip("/") + path, json=body, timeout=timeout,
                headers={"Authorization": f"Bearer {token}"},
            )  # fmt: skip
        except httpx.HTTPError as e:
            raise SandboxDown(f"the sandbox service is not reachable ({type(e).__name__})") from e
        try:
            out = r.json()
        except ValueError as e:
            raise SandboxDown(f"bad answer from the sandbox ({r.status_code})") from e
        if r.status_code == 401:
            raise SandboxDown("the sandbox refused the token (LEARNHUB_SANDBOX_TOKEN differs)")
        if r.status_code != 200:
            msg = out.get("error") if isinstance(out, dict) else None
            raise NotebookError(r.status_code if r.status_code in (400, 404, 409, 429, 503) else 502,
                                msg or f"sandbox error {r.status_code}")  # fmt: skip
        return out

    async def close(self) -> None:
        await self.client.aclose()


# --------------------------------------------------------------------------------------------- sessions
@dataclass
class NbSession:
    id: str
    project: str
    slug: str
    port: int
    token: str
    started: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)
    state: str = "running"  # running | stopped
    reason: str | None = None
    base: dict[str, str] = field(default_factory=dict)  # path -> git sha both sides had at the last sync
    conflicts: list[dict] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    touched: float = 0.0  # last_seen value last sent to the runner
    clients: dict[str, float] = field(default_factory=dict)  # tab id -> its last heartbeat
    closed: bool = False

    @property
    def path(self) -> str:
        return notebook_path(self.slug)

    @property
    def base_url(self) -> str:
        return f"/api/p/{self.project}/nb/{self.id}"

    def public(self, idle_seconds: float) -> dict:
        return {
            "session": self.id, "project": self.project, "notebook": self.slug, "path": self.path,
            "url": self.base_url + "/", "state": self.state, "reason": self.reason, "started": iso(self.started),
            "last_seen": iso(self.last_seen), "idle_timeout_seconds": idle_seconds, "clients": len(self.clients),
            "conflicts": self.conflicts[-20:],
        }  # fmt: skip


@dataclass
class SyncResult:
    written: list[str] = field(default_factory=list)  # editor -> workspace
    pushed: list[str] = field(default_factory=list)  # workspace -> editor
    conflicts: list[dict] = field(default_factory=list)  # changed on both sides: the editor's version was kept
    skipped: list[dict] = field(default_factory=list)  # too large to keep (a huge session json)
    stopped: bool = False

    def public(self) -> dict:
        return {"written": self.written, "pushed": self.pushed, "conflicts": self.conflicts, "skipped": self.skipped}


class Notebooks:
    def __init__(self, state):
        self.st = state
        self.s = state.s
        self.runner = Runner(self.s)
        self.sessions: dict[str, NbSession] = {}
        self.start_lock = asyncio.Lock()
        self.loop_task: asyncio.Task | None = None

    # listing and creating ----------------------------------------------------------------------------------
    def list(self, ws) -> list[dict]:
        out = []
        for p in ws.files_under("notebooks"):
            m = re.fullmatch(r"notebooks/([a-z0-9][a-z0-9_-]{0,62})\.py", p)
            if not m:
                continue
            slug = m.group(1)
            got = ws.read(p)
            sj = ws.abspath(session_json_path(slug))
            sess = self.find(ws.project, slug)
            out.append({
                "notebook": slug, "path": p, "title": notebook_title(got[0].decode("utf-8", "replace"), slug),
                "sha": got[1], "updated": iso(ws.abspath(p).stat().st_mtime),
                "outputs": sj.is_file(), "outputs_updated": iso(sj.stat().st_mtime) if sj.is_file() else None,
                "session": sess.public(self.s.notebook_idle_seconds) if sess else None,
            })  # fmt: skip
        return out

    async def create(self, ws, title: str, slug: str | None = None) -> dict:
        title = " ".join(title.split()) or "Notebook"
        if slug is not None:
            if ws.read(notebook_path(slug)) is not None:
                raise NotebookError(409, f"notebook {slug} exists")
            if slug in SHADOWING:
                raise NotebookError(400, f"a notebook named {slug} would hide the {slug} package from its imports")
        else:
            base = slugify(title, "notebook").replace("-", "_")
            if base in SHADOWING:
                base += "_notebook"
            slug, n = base, 2
            while ws.read(notebook_path(slug)) is not None:
                slug, n = f"{base}_{n}", n + 1
        src = TEMPLATE.format(title=title, md_title=title.replace('"""', "'''"))
        info = await ws.write_commit(notebook_path(slug), src.encode(), f"you: new notebook {slug}")
        return {"notebook": slug, "path": notebook_path(slug), "title": title,
                "commit": info["commit"] if info else None}  # fmt: skip

    # sessions ------------------------------------------------------------------------------------------------
    def find(self, project: str, slug: str) -> NbSession | None:
        return next((x for x in self.sessions.values()
                     if x.project == project and x.slug == slug and x.state == "running"), None)  # fmt: skip

    def get(self, project: str, sid: str) -> NbSession:
        sess = self.sessions.get(sid) if SESSION_ID.match(sid or "") else None
        if sess is None or sess.project != project:
            raise NotebookError(404, "no such notebook session")
        return sess

    async def start(self, ws, slug: str, client: str | None = None) -> dict:
        """The running session of a notebook, started when there is none. `client`: the tab's id (see leave)."""
        path = notebook_path(slug)
        if ws.read(path) is None:
            raise NotebookError(404, f"no notebook {path}")
        async with self.start_lock:
            sess = self.find(ws.project, slug)
            new = sess is None
            if new:
                sid = secrets.token_hex(16)
                base = workspace_state(ws)  # before the copy: a change during it is pushed again (same bytes)
                res = await self.runner.call("POST", "/nb/start", {
                    "session": sid, "project": ws.project, "notebook": path,
                    "base_url": f"/api/p/{ws.project}/nb/{sid}",
                }, timeout=150)  # fmt: skip
                sess = NbSession(sid, ws.project, slug, int(res["port"]), res["token"], base=base)
                self.sessions[sid] = sess
        self._seen_client(sess, client)
        self.ensure_loop()
        if new:
            await self._event(sess)
        return sess.public(self.s.notebook_idle_seconds)

    def _seen_client(self, sess: NbSession, client: str | None) -> None:
        now = time.time()
        sess.last_seen = now
        sess.clients[(client or "default")[:100]] = now

    def session_of(self, project: str, slug: str) -> NbSession:
        notebook_path(slug)
        sess = self.find(project, slug)
        if sess is None:
            raise NotebookError(404, "no running session for this notebook")
        return sess

    def heartbeat(self, project: str, slug: str, client: str | None = None) -> dict:
        sess = self.session_of(project, slug)
        self._seen_client(sess, client)
        return sess.public(self.s.notebook_idle_seconds)

    async def leave(self, project: str, slug: str, client: str | None = None, force: bool = False) -> dict:
        """A tab closed: the session stops unless another tab sent a heartbeat within CLIENT_TTL (two devices
        can have the same notebook open). `force` stops it regardless."""
        sess = self.session_of(project, slug)
        sess.clients.pop((client or "default")[:100], None)
        now = time.time()
        sess.clients = {c: t for c, t in sess.clients.items() if now - t < CLIENT_TTL}
        if force or not sess.clients:
            await self._end(sess, "stopped")
        return sess.public(self.s.notebook_idle_seconds)

    async def _end(self, sess: NbSession, reason: str) -> None:
        """Sync the last edits, then stop."""
        if sess.closed:
            return
        with contextlib.suppress(Exception):
            await self.sync(sess)
        await self._close(sess, reason)

    async def _close(self, sess: NbSession, reason: str) -> None:
        if sess.closed:
            return
        sess.closed = True
        sess.state = "stopped"
        sess.reason = sess.reason or reason
        self.sessions.pop(sess.id, None)
        with contextlib.suppress(NotebookError):
            await self.runner.call("DELETE", f"/nb/{sess.id}")
        await self._event(sess)

    async def _event(self, sess: NbSession) -> None:
        await self.st.hub.broadcast(sess.project, "notebook_session",
                                    {"session": sess.public(self.s.notebook_idle_seconds)})  # fmt: skip

    def seen(self, sess: NbSession) -> None:
        """Proxied traffic counts as activity."""
        sess.last_seen = time.time()

    # sync ----------------------------------------------------------------------------------------------------
    async def sync(self, sess: NbSession) -> SyncResult:
        """One round both ways (see the module docstring). Serialised per session."""
        async with sess.lock:
            return await self._sync(sess)

    async def _sync(self, sess: NbSession) -> SyncResult:
        res = SyncResult()
        if sess.state != "running":
            return res
        ws = self.st.workspace(sess.project)
        try:
            ch = await self.runner.call("GET", f"/nb/{sess.id}/changes")
        except NotebookError as e:
            if e.status == 404:  # the sandbox restarted: the session is gone with whatever wasn't synced
                res.stopped = True
                await self._close(sess, "the sandbox restarted")
                return res
            raise
        cur = workspace_state(ws)
        acks: dict[str, str | None] = {}
        editor: dict[str, bytes | None] = {f["path"]: base64.b64decode(f["data"]) for f in ch.get("files") or []}
        for p in ch.get("deleted") or []:
            editor[p] = None
        sha_of = {f["path"]: f["sha"] for f in ch.get("files") or []}
        for path, data in sorted(editor.items()):
            if not synced(path):
                continue
            if blank_session(path, data) and cur.get(path):
                acks[path] = sha_of[path]  # stored outputs stay (not offered again until the editor changes it)
                continue
            if cur.get(path) != sess.base.get(path):  # the workspace changed too: the editor wins
                if cur.get(path):  # keep the losing version as a git blob (it may never have been committed)
                    await ws.git("hash-object", "-w", "--", path)
                c = {"path": path, "at": now_iso(), "kept": "editor", "discarded_sha": cur.get(path),
                     "message": f"{path} changed in the notebook editor and in the workspace at the same time; "
                                "the editor's version was kept"}  # fmt: skip
                res.conflicts.append(c)
                sess.conflicts.append(c)
            if data is None:
                if ws.read(path) is not None:
                    await ws.delete(path, None, force=True)
                sess.base.pop(path, None)
                acks[path] = None
            else:
                sha, _ = await ws.put(path, data, force=True)
                sess.base[path] = sha
                acks[path] = sha_of[path]
            res.written.append(path)
        for sk in ch.get("skipped") or []:
            res.skipped.append(sk)
            acks.setdefault(sk["path"], sk.get("sha"))  # not offered again until it changes
        if acks:
            await self.runner.call("POST", f"/nb/{sess.id}/ack", {"paths": acks})
        # workspace -> editor
        cur = workspace_state(ws)
        push = [p for p in set(cur) | set(sess.base) if cur.get(p) != sess.base.get(p) and p not in editor]
        if push and ch.get("state") == "running":
            files, deleted = [], []
            for p in sorted(push):
                got = ws.read(p) if p in cur else None
                if got is None:
                    deleted.append(p)
                else:
                    files.append({"path": p, "data": base64.b64encode(got[0]).decode(), "sha": got[1]})
            try:
                out = await self.runner.call("POST", f"/nb/{sess.id}/files", {"files": files, "deleted": deleted})
            except NotebookError as e:
                if e.status != 409:
                    raise
                out = {"written": [], "deleted": [], "conflicts": []}
            shas = {f["path"]: f["sha"] for f in files}
            for p in out.get("written") or []:
                sess.base[p] = shas[p]
                res.pushed.append(p)
            for p in out.get("deleted") or []:
                sess.base.pop(p, None)
                res.pushed.append(p)
            # out["conflicts"]: the editor changed them meanwhile; the next round writes the editor's version
        if res.written or res.pushed or res.conflicts:
            await self.st.hub.broadcast(sess.project, "notebook_sync", {"session": sess.id, "notebook": sess.slug,
                                                                         **res.public()})  # fmt: skip
        if ch.get("state") == "stopped":  # the sandbox ended it (memory limit, crash): its files are synced now
            res.stopped = True
            await self._close(sess, ch.get("reason") or "stopped")
        return res

    async def discarded(self, ws, sha: str) -> bytes | None:
        """The workspace version a conflict replaced (`conflicts[].discarded_sha`), or None."""
        if not re.fullmatch(r"[0-9a-f]{40}", sha or ""):
            return None
        try:
            proc = await asyncio.create_subprocess_exec(
                "git", "-C", str(ws.root), "cat-file", "blob", sha, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )  # fmt: skip
            out, _ = await proc.communicate()
        except OSError:
            return None
        return out if proc.returncode == 0 else None

    async def sync_project(self, project: str, slug: str | None = None) -> list[dict]:
        """Sync every running session of a project (or of one notebook) now; for a tutor edit to reach the editor
        at once. Returns [{session, notebook, written, pushed, conflicts, skipped}]."""
        out = []
        for sess in [x for x in list(self.sessions.values()) if x.project == project and x.state == "running"]:
            if slug and sess.slug != slug:
                continue
            try:
                r = await self.sync(sess)
            except NotebookError as e:
                out.append({"session": sess.id, "notebook": sess.slug, "error": e.message})
                continue
            out.append({"session": sess.id, "notebook": sess.slug, **r.public()})
        return out

    # background loop -----------------------------------------------------------------------------------------
    def ensure_loop(self) -> None:
        if self.loop_task is None or self.loop_task.done():
            self.loop_task = self.st.spawn(self._loop())

    async def _loop(self) -> None:
        while True:  # cheap when there are no sessions
            await asyncio.sleep(self.s.notebook_sync_seconds)
            now = time.time()
            for sess in list(self.sessions.values()):
                try:
                    if sess.state != "running":
                        continue
                    if now - sess.last_seen > self.s.notebook_idle_seconds:
                        await self._end(sess, "idle")
                        continue
                    if sess.last_seen > sess.touched:
                        sess.touched = sess.last_seen
                        await self.runner.call("POST", f"/nb/{sess.id}/touch")
                    await self.sync(sess)
                except Exception as e:
                    log.warning("notebook session %s: %s", sess.id, e)

    async def recover(self) -> None:
        """At startup: sessions the sandbox still runs from before an api restart. Their unsynced edits are written
        into the workspace (no conflict check: nothing else knows them), then they are stopped."""
        if not self.runner.configured:
            return
        for attempt in range(10):
            try:
                listed = (await self.runner.call("GET", "/nb"))["sessions"]
                break
            except SandboxDown:
                if attempt == 9:
                    return
                await asyncio.sleep(3)
            except NotebookError:
                return
        for item in listed:
            sid, project, nb = item.get("session"), item.get("project"), item.get("notebook") or ""
            m = re.fullmatch(r"notebooks/([a-z0-9][a-z0-9_-]{0,62})\.py", nb)
            if not (SESSION_ID.match(sid or "") and m) or sid in self.sessions:
                continue
            try:
                ws = self.st.workspace(project)
                ch = await self.runner.call("GET", f"/nb/{sid}/changes")
                for f in ch.get("files") or []:
                    data = base64.b64decode(f["data"])
                    if synced(f["path"]) and not (blank_session(f["path"], data) and ws.read(f["path"])):
                        await ws.put(f["path"], data, force=True)
                for p in ch.get("deleted") or []:
                    if synced(p) and ws.read(p) is not None:
                        await ws.delete(p, None, force=True)
            except Exception as e:
                log.warning("could not recover notebook session %s: %s", sid, e)
            with contextlib.suppress(Exception):
                await self.runner.call("DELETE", f"/nb/{sid}")

    async def shutdown(self) -> None:
        for sess in list(self.sessions.values()):
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.sync(sess), 10)
        await self.runner.close()

    # headless run ----------------------------------------------------------------------------------------------
    async def run(self, project: str, slug: str, timeout: float | None = None) -> dict:
        """Run a notebook top to bottom in the sandbox, without an editor, on the workspace's current files.
        Nothing is written: returns {exit_code, ok, timed_out, killed, output, files: {path: bytes}, deleted,
        skipped, session: <session json dict> | None, cells: parse_session(...) | []}."""
        path = notebook_path(slug)
        ws = self.st.workspace(project)
        if ws.read(path) is None:
            raise NotebookError(404, f"no notebook {path}")
        timeout = min(float(timeout or self.s.notebook_run_timeout), self.s.notebook_run_timeout)
        res = await self.runner.call("POST", "/nb/run", {"project": project, "notebook": path, "timeout": timeout},
                                     timeout=timeout + 120)  # fmt: skip
        files = {f["path"]: base64.b64decode(f["data"]) for f in res.get("files") or [] if synced(f["path"])}
        doc = None
        if session_json_path(slug) in files:
            with contextlib.suppress(ValueError):
                doc = json.loads(files[session_json_path(slug)])
        cells = parse_session(doc) if doc else []
        return {
            "exit_code": res.get("exit_code"), "timed_out": bool(res.get("timed_out")), "killed": res.get("killed"),
            "ok": res.get("exit_code") == 0 and not res.get("timed_out") and not res.get("killed"),
            "output": res.get("output") or "", "files": files, "deleted": list(res.get("deleted") or []),
            "skipped": list(res.get("skipped") or []), "session": doc, "cells": cells,
        }  # fmt: skip

    async def write_run(self, turn, run: dict) -> list[str]:
        """Write a headless run's outputs (the session json) into a workspace turn; returns the paths written."""
        written = []
        for path, data in sorted(run["files"].items()):
            if path.startswith("notebooks/__marimo__/session/"):
                await turn.put(path, data)
                written.append(path)
        return written


# --------------------------------------------------------------------------------------------- built-in job
async def notebook_run_job(ctx, params: dict) -> dict:
    """Job kind `notebook_run`: params {notebook: <slug>, timeout?}. Runs it headless, keeps the outputs in the
    workspace (`ai: ran notebook <slug>`), and pushes them to an open editor of it."""
    slug = str(params.get("notebook") or "")
    nb: Notebooks = ctx.state.notebooks
    await ctx.set_progress(f"running {slug}")
    await ctx.log(f"running notebooks/{slug}.py in the sandbox")
    run = await nb.run(ctx.job.project, slug, params.get("timeout"))
    ctx.check_cancelled()
    tail = run["output"].strip()[-3000:]
    if tail:
        await ctx.log(tail)
    errors = [{"cell": c["index"], **e} for c in run["cells"] for e in c["errors"]]
    for e in errors:
        await ctx.log(f"cell {e['cell']}: {e['name']}: {e['message']}", "error")
    async with ctx.turn(f"ran notebook {slug}") as turn:
        paths = await nb.write_run(turn, run)
    await nb.sync_project(ctx.job.project, slug)
    if run["timed_out"]:
        raise RuntimeError(f"the notebook ran longer than {nb.s.notebook_run_timeout:g}s")
    if run["killed"]:
        raise RuntimeError(run["killed"])
    return {"paths": paths, "exit_code": run["exit_code"], "errors": len(errors)}
