"""Notebook sessions and headless runs in the sandbox (marimo), used by runner.py. Standard library only.

A session is a `marimo edit` server for one notebook (`notebooks/<slug>.py`) in a private, writable copy of the
project (without .git) under $SANDBOX_DATA/sessions/<id>/work. The api reaches it on its own port (the api's
reverse proxy adds the session's bearer token; marimo serves under the api's base path). Only `notebooks/` is
synced: the api pulls what changed there (`changes`, then `ack`) and pushes the tutor's edits (`put_files`); marimo
runs with `--watch`, so a pushed notebook reloads in the editor.

`mo.persistent_cache` writes to `notebooks/__marimo__/cache`; in every copy that is a symlink to
$SANDBOX_DATA/cache/<project>/<slug>, a volume of the sandbox, so caches survive sessions and never reach git.

Memory: a watchdog sums the resident memory of a session's processes (the marimo server and its kernel, found
through /proc) every second and kills them above the limit (gVisor gives us no cgroup per session); each process
also gets RLIMIT_AS, so one huge allocation fails at once with MemoryError.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

DATA = Path(os.environ.get("SANDBOX_DATA", "/data"))
SESSIONS = DATA / "sessions"
RUNS = DATA / "runs"
CACHE = DATA / "cache"
HOST = os.environ.get("SANDBOX_NB_HOST", "0.0.0.0")
PORT_MIN = int(os.environ.get("SANDBOX_NB_PORT_MIN", "8100"))
MAX_SESSIONS = int(os.environ.get("SANDBOX_NB_MAX_SESSIONS", "3"))
MEMORY_MB = int(os.environ.get("SANDBOX_NB_MEMORY_MB", "2048"))
# per process address space: a runaway allocation fails at once with MemoryError (the kernel survives); torch,
# pandas and scikit-learn imported reserve ~2.7 GB of address space under gVisor, so this is no RSS limit
ADDRESS_SPACE_MB = int(os.environ.get("SANDBOX_NB_ADDRESS_SPACE_MB", "8192"))
IDLE = float(os.environ.get("SANDBOX_NB_IDLE_SECONDS", "1800"))  # a safety net: the api stops idle sessions at 15 min
KEEP_STOPPED = 3600.0  # a session that died (memory, crash) keeps its files this long for the api's last sync
START_TIMEOUT = float(os.environ.get("SANDBOX_NB_START_TIMEOUT", "90"))
RUN_TIMEOUT = 300.0
MAX_FILE = 10 * 1024 * 1024
MAX_SESSION_JSON = 5 * 1024 * 1024
MAX_OUTPUT_ITEM = 512 * 1024  # one output or console text kept in a session json
MAX_TOTAL = 25 * 1024 * 1024
MAX_LOG = 100_000

SESSION_ID = re.compile(r"^[a-z0-9_]{8,64}$")
PROJECT = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
NOTEBOOK = re.compile(r"^notebooks/([a-z0-9][a-z0-9_-]{0,62})\.py$")
SKIP_DIRS = {"__pycache__", ".ipynb_checkpoints", ".venv", "node_modules"}
RUN_SLOTS = threading.BoundedSemaphore(2)

# marimo settings for every session: nothing runs on open (the default), a change marks dependants stale instead of
# running them, a file changed on disk (a tutor edit, --watch) marks stale too; no AI, no update checks
MARIMO_CONFIG = [
    "runtime.auto_instantiate=false",
    "runtime.on_cell_change=lazy",
    "runtime.watcher_on_save=lazy",
    "save.autosave=after_delay",
    "save.autosave_delay=1000",
    "completion.copilot=false",
]


class NotebookError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def check_notebook(path: str) -> str:
    m = NOTEBOOK.match(path or "")
    if not m:
        raise NotebookError(400, "notebook: notebooks/<slug>.py (lowercase letters, digits, - and _)")
    return m.group(1)


def synced(rel: str) -> bool:
    """Paths under notebooks/ that sync between a session and the workspace (not caches, not bytecode)."""
    parts = rel.split("/")
    if parts[0] != "notebooks" or any(p in ("", ".", "..") for p in parts):
        return False
    if any(p in SKIP_DIRS for p in parts):
        return False
    return not (len(parts) >= 3 and parts[1] == "__marimo__" and parts[2] == "cache")


def sha1(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()


def snapshot(work: Path) -> dict[str, str]:
    """sha1 of every synced file under work/notebooks (symlinks, like the cache link, are not followed)."""
    root = work / "notebooks"
    out: dict[str, str] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d)) and d not in SKIP_DIRS]
        for fn in filenames:
            p = Path(dirpath) / fn
            rel = p.relative_to(work).as_posix()
            if p.is_symlink() or not p.is_file() or not synced(rel):
                continue
            h = hashlib.sha1()
            with p.open("rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            out[rel] = h.hexdigest()
    return out


def trim_session_json(data: bytes) -> tuple[bytes | None, str | None]:
    """A session json small enough to keep: huge outputs and console texts are replaced by a note.
    Returns (data, None), or (None, reason) when it is still too large."""
    if len(data) <= MAX_SESSION_JSON:
        return data, None
    try:
        doc = json.loads(data)
        for cell in doc.get("cells") or []:
            for out in cell.get("outputs") or []:
                d = out.get("data")
                if isinstance(d, dict):
                    for k, v in list(d.items()):
                        if isinstance(v, str) and len(v) > MAX_OUTPUT_ITEM:
                            d.pop(k)
                            d["text/plain"] = f"[output not kept: {k}, {len(v)} bytes]"
            for c in cell.get("console") or []:
                t = c.get("text")
                if isinstance(t, str) and len(t) > MAX_OUTPUT_ITEM:
                    c["text"] = t[: MAX_OUTPUT_ITEM // 2] + f"\n… [{len(t) - MAX_OUTPUT_ITEM // 2} chars cut]"
        small = json.dumps(doc, ensure_ascii=False).encode()
    except (ValueError, AttributeError, TypeError):
        return None, f"too large ({len(data)} bytes)"
    if len(small) > MAX_SESSION_JSON:
        return None, f"too large ({len(data)} bytes, {len(small)} after trimming outputs)"
    return small, None


def collect(work: Path, baseline: dict[str, str]) -> dict:
    """What changed under work/notebooks since `baseline`: {files: [{path, sha, data}], deleted, skipped}.
    `sha` is the sha1 of the file as it is on disk (what `ack` takes), even when a trimmed copy is sent."""
    now = snapshot(work)
    files, skipped, total = [], [], 0
    for path, sha in sorted(now.items()):
        if baseline.get(path) == sha:
            continue
        p = work / path
        data = p.read_bytes()
        if path.startswith("notebooks/__marimo__/session/") and path.endswith(".json"):
            data, why = trim_session_json(data)
            if data is None:
                skipped.append({"path": path, "sha": sha, "reason": why})
                continue
        if len(data) > MAX_FILE or total + len(data) > MAX_TOTAL:
            skipped.append({"path": path, "sha": sha, "reason": f"too large ({len(data)} bytes)"})
            continue
        total += len(data)
        files.append({"path": path, "sha": sha, "data": base64.b64encode(data).decode()})
    deleted = sorted(p for p in baseline if p not in now)
    return {"files": files, "deleted": deleted, "skipped": skipped}


def copy_project(project: str, repos: Path, dest: Path, slug: str) -> None:
    src = repos / project
    if not (src / ".git").is_dir():
        raise NotebookError(404, f"no project {project}")

    def ignore(d: str, names: list[str]) -> list[str]:
        rel = Path(d).relative_to(src).as_posix()
        drop = [n for n in names if n in SKIP_DIRS]
        if rel == ".":
            drop.append(".git")
        if rel == "notebooks/__marimo__":
            drop.append("cache")
        return drop

    shutil.copytree(src, dest, symlinks=True, ignore=ignore)
    marimo_dir = dest / "notebooks" / "__marimo__"
    marimo_dir.mkdir(parents=True, exist_ok=True)
    cache = CACHE / project / slug
    cache.mkdir(parents=True, exist_ok=True)
    link = marimo_dir / "cache"
    if link.is_dir() and not link.is_symlink():
        shutil.rmtree(link)
    elif link.is_symlink() or link.exists():
        link.unlink()
    link.symlink_to(cache, target_is_directory=True)


def child_env(home: Path) -> dict[str, str]:
    (home / "tmp").mkdir(parents=True, exist_ok=True)
    return {
        "HOME": str(home), "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "TMPDIR": str(home / "tmp"),
        "MPLCONFIGDIR": str(home), "MPLBACKEND": "Agg", "PYTHONDONTWRITEBYTECODE": "1",
        "XDG_CONFIG_HOME": str(home / ".config"), "XDG_CACHE_HOME": str(home / ".cache"),
        "XDG_STATE_HOME": str(home / ".state"), "XDG_DATA_HOME": str(home / ".local"),
        "MARIMO_SERVER_SKIP_UPDATE_CHECK": "1", "OMP_NUM_THREADS": "2", "MKL_NUM_THREADS": "2",
    }  # fmt: skip


def limit_address_space(pid: int) -> None:
    """RLIMIT_AS for a process just started (its children, marimo's kernel, inherit it). gVisor enforces it."""
    if ADDRESS_SPACE_MB <= 0:
        return
    try:
        import resource

        n = ADDRESS_SPACE_MB * 2**20
        resource.prlimit(pid, resource.RLIMIT_AS, (n, n))
    except (OSError, ValueError, AttributeError) as e:
        print(f"runner: could not limit the address space of {pid}: {e}", file=sys.stderr)


def _procs() -> dict[int, int]:
    """pid -> parent pid of every process (from /proc; works under gVisor)."""
    out = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                stat = Path(f"/proc/{d}/stat").read_text()
                out[int(d)] = int(stat[stat.rindex(")") + 2 :].split()[1])  # state, ppid, …
            except (OSError, ValueError, IndexError):
                continue
    return out


def tree(root: int) -> list[int]:
    """A process and all its descendants (marimo's kernel starts a session of its own: no process group)."""
    children: dict[int, list[int]] = {}
    for pid, ppid in _procs().items():
        children.setdefault(ppid, []).append(pid)
    out, stack = [], [root]
    while stack:
        pid = stack.pop()
        out.append(pid)
        stack += children.get(pid, [])
    return out


def tree_rss(pids: list[int]) -> int:
    """Resident bytes of these processes."""
    total, page = 0, os.sysconf("SC_PAGE_SIZE")
    for pid in pids:
        try:
            total += int(Path(f"/proc/{pid}/statm").read_text().split()[1]) * page
        except (OSError, ValueError, IndexError):
            continue
    return total


def _signal(pids: list[int], sig: int) -> None:
    for pid in pids:
        try:
            os.kill(pid, sig)
        except OSError:
            pass


def kill_tree(proc: subprocess.Popen, known: set[int] | None = None, grace: float = 5.0) -> None:
    """SIGTERM the process and its descendants, SIGKILL what is left after `grace` seconds. `known`: descendants
    seen earlier (a kernel whose server died is no longer below it)."""
    pids = set(tree(proc.pid) if proc.poll() is None else []) | (known or set())
    pids.discard(os.getpid())
    _signal(sorted(pids), signal.SIGTERM)
    try:
        proc.wait(grace)
    except subprocess.TimeoutExpired:
        pass
    alive = _procs()
    _signal(sorted(p for p in pids if p in alive), signal.SIGKILL)
    try:
        proc.wait(5)
    except subprocess.TimeoutExpired:
        pass


def tail(path: Path, n: int = MAX_LOG) -> str:
    try:
        with path.open("rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - n))
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""


class Session:
    def __init__(self, sid: str, project: str, notebook: str, base_url: str, port: int):
        self.id, self.project, self.notebook, self.base_url, self.port = sid, project, notebook, base_url, port
        self.slug = check_notebook(notebook)
        self.dir = SESSIONS / sid
        self.work, self.home = self.dir / "work", self.dir / "home"
        self.token = secrets.token_urlsafe(32)
        self.state = "starting"  # starting -> running -> stopped
        self.reason: str | None = None
        self.started_at = time.time()
        self.last_active = time.time()
        self.stopped_at: float | None = None
        self.rss = 0
        self.proc: subprocess.Popen | None = None
        self.pids: set[int] = set()  # the server's descendants seen so far (its kernel)
        self.baseline: dict[str, str] = {}
        self.lock = threading.Lock()  # file sync (changes/ack/put) against each other

    def status(self, token: bool = False) -> dict:
        out = {
            "session": self.id, "project": self.project, "notebook": self.notebook, "state": self.state,
            "reason": self.reason, "port": self.port, "base_url": self.base_url, "started_at": self.started_at,
            "last_active": self.last_active, "rss_mb": round(self.rss / 2**20, 1), "memory_limit_mb": MEMORY_MB,
        }  # fmt: skip
        if token:
            out["token"] = self.token
        if self.state == "stopped":
            out["log"] = tail(self.home / "marimo.log", 4000)
        return out

    def launch(self, repos: Path) -> None:
        self.home.mkdir(parents=True)
        copy_project(self.project, repos, self.work, self.slug)
        nb = self.work / self.notebook
        if not nb.is_file():
            raise NotebookError(404, f"no notebook {self.notebook}")
        self.baseline = snapshot(self.work)
        tok = self.home / "token"
        tok.write_text(self.token)
        tok.chmod(0o600)
        cmd = [sys.executable, "-m", "marimo", "-q", "edit", self.notebook, "--headless", "--host", HOST,
               "--port", str(self.port), "--token-password-file", str(tok), "--base-url", self.base_url, "--watch",
               "--skip-update-check", "--no-sandbox"]  # fmt: skip
        for c in MARIMO_CONFIG:
            cmd += ["--config", c]
        log = (self.home / "marimo.log").open("ab")
        self.proc = subprocess.Popen(
            cmd, cwd=self.work, env=child_env(self.home), stdin=subprocess.DEVNULL, stdout=log, stderr=log,
            start_new_session=True,
        )  # fmt: skip
        log.close()
        limit_address_space(self.proc.pid)

    def wait_ready(self) -> None:
        url = f"http://127.0.0.1:{self.port}{self.base_url}/health"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        end = time.time() + START_TIMEOUT
        while time.time() < end:
            if self.proc is None or self.proc.poll() is not None:
                raise NotebookError(500, "marimo exited on start: " + tail(self.home / "marimo.log", 2000))
            try:
                opener.open(url, timeout=2)
                self.state = "running"
                return
            except OSError:
                time.sleep(0.2)
        raise NotebookError(504, "marimo did not start in time")

    def stop(self, reason: str) -> None:
        if self.proc is not None:
            kill_tree(self.proc, self.pids)
        if self.state != "stopped":
            self.state, self.reason, self.stopped_at = "stopped", reason, time.time()

    def remove(self) -> None:
        self.stop("removed")
        shutil.rmtree(self.dir, ignore_errors=True)

    # file sync ---------------------------------------------------------------------------------------------
    def changes(self) -> dict:
        with self.lock:
            return collect(self.work, self.baseline)

    def ack(self, paths: dict) -> None:
        with self.lock:
            for path, sha in paths.items():
                if not isinstance(path, str) or not synced(path):
                    continue
                if sha is None:
                    self.baseline.pop(path, None)
                elif isinstance(sha, str):
                    self.baseline[path] = sha

    def _changed_here(self, path: str) -> bool:
        """The session's file differs from the version the api last saw (an edit not yet pulled)."""
        p = self.work / path
        cur = sha1(p.read_bytes()) if p.is_file() and not p.is_symlink() else None
        return cur != self.baseline.get(path)

    def put_files(self, files: list[dict], deleted: list[str]) -> dict:
        """Write the api's versions into the session. A file the editor changed since the last pull is left alone
        and listed in `conflicts` (the editor's version wins; the api pulls it next)."""
        written, removed, conflicts = [], [], []
        with self.lock:
            for f in files:
                path, data = f.get("path"), base64.b64decode(f.get("data") or "")
                if not isinstance(path, str) or not synced(path):
                    raise NotebookError(400, f"not a notebook file: {path!r}")
                if self._changed_here(path):
                    conflicts.append(path)
                    continue
                p = self.work / path
                p.parent.mkdir(parents=True, exist_ok=True)
                tmp = p.with_name(f".{p.name}.{secrets.token_hex(4)}.tmp")
                tmp.write_bytes(data)
                os.replace(tmp, p)  # one rename: --watch sees a whole file
                self.baseline[path] = sha1(data)
                written.append(path)
            for path in deleted:
                if not isinstance(path, str) or not synced(path):
                    raise NotebookError(400, f"not a notebook file: {path!r}")
                if self._changed_here(path):
                    conflicts.append(path)
                    continue
                p = self.work / path
                if p.is_file() and not p.is_symlink():
                    p.unlink()
                self.baseline.pop(path, None)
                removed.append(path)
        return {"written": written, "deleted": removed, "conflicts": conflicts}


class Notebooks:
    def __init__(self, repos: Path):
        self.repos = repos
        self.sessions: dict[str, Session] = {}
        self.lock = threading.Lock()
        shutil.rmtree(SESSIONS, ignore_errors=True)  # processes of an earlier runner are gone with it
        shutil.rmtree(RUNS, ignore_errors=True)
        for d in (SESSIONS, RUNS, CACHE):
            d.mkdir(parents=True, exist_ok=True)
        threading.Thread(target=self._watch, daemon=True).start()

    def get(self, sid: str) -> Session:
        s = self.sessions.get(sid)
        if s is None:
            raise NotebookError(404, "no such session")
        return s

    def start(self, sid: str, project: str, notebook: str, base_url: str) -> dict:
        if not SESSION_ID.match(sid or "") or not PROJECT.match(project or ""):
            raise NotebookError(400, "bad session or project")
        check_notebook(notebook)
        if not isinstance(base_url, str) or not re.fullmatch(r"(/[A-Za-z0-9_.-]+)+", base_url):
            raise NotebookError(400, "base_url: /a/b/c")
        with self.lock:
            if sid in self.sessions:
                return self.sessions[sid].status(token=True)
            live = [s for s in self.sessions.values() if s.state != "stopped"]
            if len(live) >= MAX_SESSIONS:
                raise NotebookError(429, f"too many notebook sessions (at most {MAX_SESSIONS})")
            used = {s.port for s in self.sessions.values()}
            port = next(p for p in range(PORT_MIN, PORT_MIN + 1000) if p not in used)
            s = Session(sid, project, notebook, base_url, port)
            self.sessions[sid] = s
        try:
            s.launch(self.repos)
            s.wait_ready()
        except NotebookError:
            with self.lock:
                self.sessions.pop(sid, None)
            s.remove()
            raise
        except Exception as e:
            with self.lock:
                self.sessions.pop(sid, None)
            s.remove()
            raise NotebookError(500, f"{type(e).__name__}: {e}") from e
        return s.status(token=True)

    def remove(self, sid: str) -> None:
        # the session stays listed until its processes are gone: a shutdown meanwhile (SIGTERM; request threads are
        # daemons and die with the runner) still stops it, so no marimo outlives the runner
        with self.lock:
            s = self.sessions.get(sid)
        if s is None:
            raise NotebookError(404, "no such session")
        s.remove()
        with self.lock:
            if self.sessions.get(sid) is s:
                self.sessions.pop(sid)

    def shutdown(self) -> None:
        """Stop every session (the runner is stopping; marimo and its kernels run in sessions of their own)."""
        for s in list(self.sessions.values()):
            s.stop("the sandbox stopped")

    def list(self) -> list[dict]:
        return [s.status() for s in list(self.sessions.values())]

    def _watch(self) -> None:
        """Every second: memory of each session's processes, dead servers, idle and long-stopped sessions."""
        while True:
            time.sleep(1.0)
            now = time.time()
            for s in list(self.sessions.values()):
                try:
                    if s.state == "stopped":
                        if s.stopped_at and now - s.stopped_at > KEEP_STOPPED:
                            with self.lock:
                                self.sessions.pop(s.id, None)
                            s.remove()
                        continue
                    if s.proc is None or s.state != "running":  # starting: start() watches it
                        continue
                    if s.proc.poll() is not None:
                        s.stop(f"marimo exited (code {s.proc.returncode})")
                        continue
                    s.pids |= set(tree(s.proc.pid))
                    s.rss = tree_rss(tree(s.proc.pid))
                    if s.rss > MEMORY_MB * 2**20:
                        s.stop(f"memory limit: the notebook used more than {MEMORY_MB} MB and was stopped")
                    elif now - s.last_active > IDLE:
                        s.stop("idle")
                except Exception as e:  # never let the watchdog die
                    print(f"runner: watchdog: {type(e).__name__}: {e}", file=sys.stderr)

    # headless run --------------------------------------------------------------------------------------------
    def run(self, project: str, notebook: str, timeout: float) -> dict:
        """Run a notebook top to bottom without an editor (`marimo export session`) in a fresh copy of the project.
        Returns the files that changed under notebooks/ (the session json with every cell's outputs) like `changes`,
        plus exit_code (non-zero when a cell failed), output (marimo's log) and timed_out."""
        if not PROJECT.match(project or ""):
            raise NotebookError(400, "bad project")
        slug = check_notebook(notebook)
        timeout = max(1.0, min(float(timeout or RUN_TIMEOUT), RUN_TIMEOUT))
        if not RUN_SLOTS.acquire(timeout=30):
            raise NotebookError(503, "busy")
        base = RUNS / secrets.token_hex(8)
        try:
            work, home = base / "work", base / "home"
            home.mkdir(parents=True)
            copy_project(project, self.repos, work, slug)
            if not (work / notebook).is_file():
                raise NotebookError(404, f"no notebook {notebook}")
            before = snapshot(work)
            session_json = f"notebooks/__marimo__/session/{slug}.py.json"
            before.pop(session_json, None)  # always sent back, even when the outputs came out the same
            proc = subprocess.Popen(
                [sys.executable, "-m", "marimo", "-q", "export", "session", notebook, "--force-overwrite",
                 "--no-sandbox"],
                cwd=work, env=child_env(home), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, start_new_session=True,
            )  # fmt: skip
            limit_address_space(proc.pid)
            chunks: list[bytes] = []
            reader = threading.Thread(target=lambda: chunks.extend(iter(lambda: proc.stdout.read(65536), b"")))
            reader.start()
            timed_out, killed, end, seen = False, None, time.time() + timeout, set()
            while proc.poll() is None:
                if time.time() > end:
                    timed_out = True
                    break
                seen |= set(tree(proc.pid))
                if tree_rss(tree(proc.pid)) > MEMORY_MB * 2**20:
                    killed = f"memory limit: the notebook used more than {MEMORY_MB} MB and was stopped"
                    break
                time.sleep(0.5)
            kill_tree(proc, seen, grace=1.0)
            reader.join(10)
            text = b"".join(chunks).decode("utf-8", "replace")
            if killed:
                text += f"\n{killed}\n"
            if len(text) > MAX_LOG:
                text = text[: MAX_LOG // 2] + f"\n… [{len(text) - MAX_LOG} chars cut] …\n" + text[-MAX_LOG // 2 :]
            res = collect(work, before)
            return {"exit_code": proc.returncode, "output": text, "timed_out": timed_out, "killed": killed, **res}
        finally:
            RUN_SLOTS.release()
            shutil.rmtree(base, ignore_errors=True)
