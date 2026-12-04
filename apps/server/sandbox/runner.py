"""learnhub sandbox runner: runs the tutor's `bash` commands inside the gVisor `sandbox` service (decision 0009).

POST /run  (Authorization: Bearer $LEARNHUB_SANDBOX_TOKEN)
  {project, cmd, timeout?}
  -> {exit_code, output, timed_out, files: [{path, data (base64)}], deleted: [path], skipped: [{path, reason}]}
GET /health -> {ok}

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
    def _send(self, code: int, obj: dict) -> None:
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"ok": True})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/run":
            return self._send(404, {"error": "not found"})
        auth = self.headers.get("Authorization", "")
        if not TOKEN or not secrets.compare_digest(auth, f"Bearer {TOKEN}"):
            return self._send(401, {"error": "bad token"})
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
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

    def log_message(self, fmt, *args):
        sys.stderr.write("runner: " + fmt % args + "\n")


def main() -> None:
    if not TOKEN:
        print("runner: LEARNHUB_SANDBOX_TOKEN is not set; every request will be refused", file=sys.stderr)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
