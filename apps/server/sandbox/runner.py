"""learnhub sandbox runner: runs the tutor's `bash` commands inside the gVisor `sandbox` service (decision 0009).

POST /run  (Authorization: Bearer $LEARNHUB_SANDBOX_TOKEN)
  {project, cmd, timeout?}
  -> {exit_code, output, timed_out, files: [{path, data (base64)}], deleted: [path], skipped: [{path, reason}]}
GET /health -> {ok}

Notebooks (notebooks.py; same token):
  GET    /nb                      -> {sessions: [status]}
  POST   /nb/start                {session, project, notebook, base_url} -> status + {token}
  GET    /nb/<id>                 -> status {session, project, notebook, state, reason, port, rss_mb, …}
  POST   /nb/<id>/touch           -> status (activity: resets the idle timer)
  GET    /nb/<id>/changes         -> {files: [{path, sha, data}], deleted, skipped, state, reason}
  POST   /nb/<id>/ack             {paths: {path: sha | null}} -> the api has these versions
  POST   /nb/<id>/files           {files: [{path, data}], deleted: [path]} -> the api's versions into the session
  DELETE /nb/<id>                 -> stop the session and delete its files
  POST   /nb/run                  {project, notebook, timeout?} -> {exit_code, output, timed_out, killed, files, …}

- The repos volume is mounted read-only at /repos. Each command gets a fresh copy of /repos/<project> (without
  .git) in /tmp, runs there (`sh -c`, own process group, killed on timeout), and the files it created, changed or
  deleted are sent back. The api writes them into the AI turn's commit, so nothing here can touch a repo or its
  .git directly.
- The command's environment is empty apart from HOME/PATH; the token is not passed on.
- Standard library only.
"""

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
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPOS = Path(os.environ.get("SANDBOX_REPOS", "/repos"))
TMP = Path(os.environ.get("SANDBOX_TMP", tempfile.gettempdir()))
TOKEN = os.environ.get("LEARNHUB_SANDBOX_TOKEN", "")
PORT = int(os.environ.get("SANDBOX_PORT", "8080"))
MAX_OUTPUT = 100_000
MAX_FILE = 10 * 1024 * 1024
MAX_TOTAL = 25 * 1024 * 1024
MAX_TIMEOUT = 300
PROJECT = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
SLOTS = threading.BoundedSemaphore(2)

sys.path.insert(0, str(Path(__file__).resolve().parent))  # notebooks.py, also under `python -I`
from notebooks import NotebookError, Notebooks  # noqa: E402

NB: Notebooks | None = None


def snapshot(root: Path) -> dict[str, str]:
    out = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]
        for fn in filenames:
            p = Path(dirpath) / fn
            if p.is_symlink() or not p.is_file():
                continue
            h = hashlib.sha1()
            with p.open("rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            out[p.relative_to(root).as_posix()] = h.hexdigest()
    return out


def run(project: str, cmd: str, timeout: float) -> dict:
    src = REPOS / project
    if not (src / ".git").is_dir():
        return {"error": f"no project {project}"}
    base = Path(tempfile.mkdtemp(prefix="run-", dir=TMP))
    work, home = base / "work", base / "home"
    try:
        shutil.copytree(src, work, symlinks=True, ignore=lambda d, names: [".git"] if Path(d) == src else [])
        home.mkdir()
        before = snapshot(work)
        env = {"HOME": str(home), "PATH": "/usr/local/bin:/usr/bin:/bin", "MPLCONFIGDIR": str(home),
               "MPLBACKEND": "Agg", "PYTHONDONTWRITEBYTECODE": "1", "LANG": "C.UTF-8", "TMPDIR": str(home)}  # fmt: skip
        proc = subprocess.Popen(
            ["sh", "-c", cmd], cwd=work, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, start_new_session=True,
        )  # fmt: skip
        timed_out = False
        try:
            out, _ = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            os.killpg(proc.pid, signal.SIGKILL)
            out, _ = proc.communicate()
        text = out.decode("utf-8", "replace")
        if len(text) > MAX_OUTPUT:
            text = text[: MAX_OUTPUT // 2] + f"\n… [{len(text) - MAX_OUTPUT} chars cut] …\n" + text[-MAX_OUTPUT // 2 :]
        after = snapshot(work)
        files, skipped, total = [], [], 0
        for path, sha in sorted(after.items()):
            if before.get(path) == sha:
                continue
            size = (work / path).stat().st_size
            if size > MAX_FILE or total + size > MAX_TOTAL:
                skipped.append({"path": path, "reason": f"too large ({size} bytes)"})
                continue
            total += size
            files.append({"path": path, "data": base64.b64encode((work / path).read_bytes()).decode()})
        deleted = sorted(p for p in before if p not in after)
        return {"exit_code": proc.returncode, "output": text, "timed_out": timed_out, "files": files,
                "deleted": deleted, "skipped": skipped}  # fmt: skip
    finally:
        shutil.rmtree(base, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, obj: dict | list) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        auth = self.headers.get("Authorization", "")
        if not TOKEN or not secrets.compare_digest(auth, f"Bearer {TOKEN}"):
            self._send(401, {"error": "bad token"})
            return False
        return True

    def _body(self) -> dict:
        req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        if not isinstance(req, dict):
            raise ValueError("body must be an object")
        return req

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True})
        if not self.path.startswith("/nb"):
            return self._send(404, {"error": "not found"})
        if self._authorized():
            self._notebooks("GET")

    def do_POST(self):
        if self.path.startswith("/nb"):
            if self._authorized():
                self._notebooks("POST")
            return
        if self.path != "/run":
            return self._send(404, {"error": "not found"})
        if not self._authorized():
            return
        try:
            req = self._body()
            project, cmd = req["project"], req["cmd"]
            timeout = min(float(req.get("timeout") or 60), MAX_TIMEOUT)
        except (ValueError, KeyError, TypeError):
            return self._send(400, {"error": "body: {project, cmd, timeout?}"})
        if not isinstance(project, str) or not PROJECT.match(project) or not isinstance(cmd, str):
            return self._send(400, {"error": "bad project or cmd"})
        if not SLOTS.acquire(timeout=30):
            return self._send(503, {"error": "busy"})
        try:
            res = run(project, cmd, timeout)
        except Exception as e:  # never die on one command
            res = {"error": f"{type(e).__name__}: {e}"}
        finally:
            SLOTS.release()
        self._send(400 if "error" in res else 200, res)

    def do_DELETE(self):
        if self.path.startswith("/nb/") and self._authorized():
            self._notebooks("DELETE")
        elif not self.path.startswith("/nb/"):
            self._send(404, {"error": "not found"})

    def _notebooks(self, method: str) -> None:
        """Notebook sessions and headless runs (notebooks.py); see the module docstring for the routes."""
        parts = [p for p in self.path.split("?", 1)[0].split("/") if p][1:]  # after "nb"
        if NB is None:
            return self._send(503, {"error": "notebooks are not available in this sandbox (no data volume)"})
        try:
            req = self._body() if method == "POST" else {}
            if method == "GET" and not parts:
                return self._send(200, {"sessions": NB.list()})
            if method == "POST" and parts == ["start"]:
                return self._send(200, NB.start(req.get("session"), req.get("project"), req.get("notebook"),
                                                req.get("base_url")))  # fmt: skip
            if method == "POST" and parts == ["run"]:
                return self._send(200, NB.run(req.get("project"), req.get("notebook"), req.get("timeout") or 300))
            if not parts:
                return self._send(404, {"error": "not found"})
            if method == "DELETE" and len(parts) == 1:
                NB.remove(parts[0])
                return self._send(200, {"ok": True})
            s = NB.get(parts[0])
            action = parts[1] if len(parts) == 2 else None
            if method == "GET" and len(parts) == 1:
                return self._send(200, s.status())
            if method == "POST" and action == "touch":
                s.last_active = time.time()
                return self._send(200, s.status())
            if method == "GET" and action == "changes":
                return self._send(200, {**s.changes(), "state": s.state, "reason": s.reason})
            if method == "POST" and action == "ack":
                s.ack(req.get("paths") or {})
                return self._send(200, {"ok": True})
            if method == "POST" and action == "files":
                if s.state == "stopped":
                    return self._send(409, {"error": "session stopped"})
                return self._send(200, s.put_files(req.get("files") or [], req.get("deleted") or []))
            return self._send(404, {"error": "not found"})
        except NotebookError as e:
            return self._send(e.status, {"error": e.message})
        except (ValueError, KeyError, TypeError) as e:
            return self._send(400, {"error": f"bad request: {e}"})
        except Exception as e:  # never die on one request
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})

    def log_message(self, fmt, *args):
        sys.stderr.write("runner: " + fmt % args + "\n")


def main() -> None:
    global NB
    try:
        NB = Notebooks(REPOS)
    except OSError as e:  # the bash tool works without the notebooks volume
        print(f"runner: notebooks disabled ({e})", file=sys.stderr)
    if not TOKEN:
        print("runner: LEARNHUB_SANDBOX_TOKEN is not set; every request will be refused", file=sys.stderr)

    def stop(_sig, _frame):
        if NB is not None:
            NB.shutdown()
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
