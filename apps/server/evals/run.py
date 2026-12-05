"""Scenario evals for the tutor: a local server with a copy of the study project, the real web app in a headless
browser as the reading device, scripted turns, full traces and screenshots.

Setup (once): copy the project and its PDF into $LH_EVAL_HOME/data (default /home/processing/lh-evals; never inside
the repo, never committed), then build the fixture:

    docker compose -f <deploy>/compose.yaml exec -T api tar -C /data/repos -c system-design \
        | tar -x -C $LH_EVAL_HOME/data/repos
    # and the PDF blob into $LH_EVAL_HOME/data/blobs/<sha[:2]>/<sha> (fs blob store layout)
    uv run --frozen --with playwright python -m evals.run fixture
    (cd ../web && npm ci && npm run build)          # the app the server serves from apps/web/dist

Run (from apps/server):

    uv run --frozen --with playwright python -m evals.run run --label baseline \
        --models moonshotai/kimi-k3.1-pro,deepseek/deepseek-v4.1-flash [--only explain-ch1,quiz] [--parallel 4]

Output: $LH_EVAL_HOME/runs/<label>/<model>/<scenario>/result.json plus screenshots; traces in .../traces. Then
`python -m evals.report <label> [<label> …]` scores them (checks.py) and writes the tables.

Per model run: one server process (evals/serve.py, the trace hook), one sandbox container (the real runner image
under gVisor, the run's repos mounted read-only), one project per scenario (a fresh copy of the fixture), one browser
context per scenario. OPENROUTER_API_KEY is read from the deploy .env (LH_EVAL_ENV_FILE) into the server's
environment only. The run stops before starting if the total spend of all eval runs reaches --budget.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pyotp

from .scenarios import BY_ID, SCENARIOS, SRC

HOME = Path(os.environ.get("LH_EVAL_HOME", "/home/processing/lh-evals"))
ENV_FILE = Path(os.environ.get("LH_EVAL_ENV_FILE", "/home/processing/learnhub-deploy/.env"))
SERVER_DIR = Path(__file__).resolve().parents[1]
WEB_DIST = SERVER_DIR.parent / "web" / "dist"
FIXTURE = HOME / "fixture"
PROJECT_SRC = "system-design"
PASSWORD = "eval run password"
TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
CLIENT_TOOLS = {"get_view_state", "navigate", "highlight", "annotate", "clear_annotations"}
SHOT_TOOLS = {"navigate", "highlight", "annotate"}
TURN_TIMEOUT = 480
GIT_ENV = {"GIT_AUTHOR_NAME": "eval", "GIT_AUTHOR_EMAIL": "", "GIT_COMMITTER_NAME": "eval", "GIT_COMMITTER_EMAIL": ""}


# local services are reached directly, never through an HTTP proxy from the environment
for _k in ("NO_PROXY", "no_proxy"):
    os.environ[_k] = ",".join(x for x in (os.environ.get(_k, ""), "127.0.0.1", "localhost") if x)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def slug(model: str) -> str:
    return model.replace("/", "__")


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True, env={**os.environ, **GIT_ENV}
    ).stdout


def read_key(name: str = "OPENROUTER_API_KEY", required: bool = True) -> str:
    for line in ENV_FILE.read_text().splitlines():
        k, sep, v = line.partition("=")
        if sep and k.strip() == name:
            return v.strip().strip('"').strip("'")
    if required:
        raise SystemExit(f"{name} not found in {ENV_FILE}")
    return ""


def total_spend() -> float:
    tot = 0.0
    for f in [*(HOME / "runs").glob("**/data/server/costs.jsonl"), *(HOME / "runs").glob("*/judge-costs.jsonl")]:
        for ln in f.read_text().splitlines():
            with contextlib.suppress(ValueError):
                tot += float(json.loads(ln).get("cost") or 0)
    return tot


# ------------------------------------------------------------------------------------------------ fixture
def make_fixture() -> None:
    src = HOME / "data" / "repos" / PROJECT_SRC
    if not (src / ".git").is_dir():
        raise SystemExit(f"copy the project to {src} first (see the module docstring)")
    if FIXTURE.exists():
        shutil.rmtree(FIXTURE)
    dst = FIXTURE / "repos" / PROJECT_SRC
    shutil.copytree(src, dst, symlinks=True)
    shutil.rmtree(dst / "chats", ignore_errors=True)
    git(dst, "add", "-A")
    git(dst, "commit", "-q", "--allow-empty", "-m", "eval fixture: no chats")
    shutil.copytree(HOME / "data" / "blobs", FIXTURE / "blobs")
    log("fixture ready:", dst)


def prepare_project(repos: Path, scen: dict) -> Path:
    dst = repos / scen["id"]
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(FIXTURE / "repos" / PROJECT_SRC, dst, symlinks=True)
    setup = scen.get("setup") or {}
    for p in setup.get("remove") or []:
        t = dst / p
        if t.is_dir():
            shutil.rmtree(t)
        elif t.exists():
            t.unlink()
    if setup.get("memory"):
        (dst / "MEMORY.md").write_text(setup["memory"])
    hl = (scen.get("view") or {}).get("highlight")
    if hl:
        rec = {
            "id": "ann_eval_active",
            "kind": "highlight",
            "color": "yellow",
            "anchor": {"page": hl["page"], "quote": hl["quote"]},
            "created": "2026-12-04T12:00:00Z",
            "author": "you",
        }
        if hl.get("comment"):
            rec["comment"] = hl["comment"]
        f = dst / "annotations" / f"{SRC}.jsonl"
        f.parent.mkdir(exist_ok=True)
        with f.open("a") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    git(dst, "add", "-A")
    git(dst, "commit", "-q", "--allow-empty", "-m", f"eval setup: {scen['id']}")
    return dst


# ------------------------------------------------------------------------------------------------ processes
def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Services:
    """The sandbox container and the server process for one model run."""

    def __init__(self, root: Path, model: str, budget_left: float, reasoning: str = ""):
        self.root, self.model = root, model
        self.data = root / "data"
        self.port = free_port()
        self.sb_port = free_port()
        self.sb_name = f"lh-evals-sandbox-{secrets.token_hex(3)}"
        self.token = secrets.token_hex(16)
        self.budget_left = budget_left
        self.reasoning = reasoning
        self.proc: subprocess.Popen | None = None

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> None:
        repos = self.data / "repos"
        subprocess.run(
            [
                "docker",
                "run",
                "-d",
                "--rm",
                "--name",
                self.sb_name,
                "--runtime",
                "runsc",
                "--user",
                "1000:1000",
                "--read-only",
                "--tmpfs",
                "/tmp:size=768m,mode=1777",
                "--cap-drop",
                "ALL",
                "--security-opt",
                "no-new-privileges:true",
                "--memory",
                "1536m",
                "--cpus",
                "1.0",
                "--pids-limit",
                "256",
                "-e",
                f"LEARNHUB_SANDBOX_TOKEN={self.token}",
                "--mount",  # not -v: the run directory has the model id in it, and venice:<id> has a colon
                f"type=bind,source={repos},target=/repos,readonly",
                "-p",
                f"127.0.0.1:{self.sb_port}:8080",
                "learnhub-sandbox:latest",
            ],
            check=True,
            capture_output=True,
        )
        env = {
            **{k: v for k, v in os.environ.items() if not k.startswith("LEARNHUB_")},
            "LEARNHUB_DATA_DIR": str(self.data / "server"),
            "LEARNHUB_REPOS_DIR": str(repos),
            "LEARNHUB_BLOB_BACKEND": "fs",
            "LEARNHUB_BLOB_DIR": str(self.data / "blobs"),
            "LEARNHUB_COOKIE_SECURE": "false",
            "LEARNHUB_COMMIT_QUIET_SECONDS": "0",
            "LEARNHUB_WEB_DIST": str(WEB_DIST),
            "LEARNHUB_BOOTSTRAP_PASSWORD": PASSWORD,
            "LEARNHUB_BOOTSTRAP_TOTP_SECRET": TOTP_SECRET,
            "LEARNHUB_LOGIN_MAX_FAILURES_PER_IP": "50",
            "LEARNHUB_LOGIN_MAX_FAILURES_TOTAL": "100",
            "LEARNHUB_TUTOR_MODEL": self.model,
            "LEARNHUB_TUTOR_MEMORY_MODEL": "deepseek/deepseek-v4.1-flash",
            "LEARNHUB_MEMORY_IDLE_SECONDS": "0",
            "LEARNHUB_COST_CAP_DAILY_USD": f"{max(0.01, self.budget_left):.2f}",
            "LEARNHUB_COST_CAP_MONTHLY_USD": f"{max(0.01, self.budget_left):.2f}",
            "LEARNHUB_SANDBOX_URL": f"http://127.0.0.1:{self.sb_port}",
            "LEARNHUB_SANDBOX_TOKEN": self.token,
            "LEARNHUB_TUTOR_REASONING": self.reasoning,
            "OPENROUTER_API_KEY": read_key(),
            "VENICE_API_KEY": read_key("VENICE_API_KEY", required=False),  # venice:<id> models
        }
        self.logf = (self.root / "server.log").open("w")
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "evals.serve", "--port", str(self.port), "--trace-dir", str(self.root / "traces")],
            cwd=SERVER_DIR,
            env=env,
            stdout=self.logf,
            stderr=subprocess.STDOUT,
        )
        for _ in range(120):
            with contextlib.suppress(httpx.HTTPError):
                if httpx.get(self.base + "/api/health", timeout=2).status_code == 200:
                    return
            if self.proc.poll() is not None:
                raise SystemExit(f"server exited, see {self.root / 'server.log'}")
            time.sleep(0.5)
        raise SystemExit("server did not start")

    def login_cookies(self) -> list[dict]:
        code = pyotp.TOTP(TOTP_SECRET).now()
        r = httpx.post(self.base + "/api/auth/login", json={"password": PASSWORD, "totp": code, "name": "evals"})
        r.raise_for_status()
        return [{"name": k, "value": v, "domain": "127.0.0.1", "path": "/"} for k, v in r.cookies.items()]

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            with contextlib.suppress(subprocess.TimeoutExpired):
                self.proc.wait(10)
        subprocess.run(["docker", "rm", "-f", self.sb_name], capture_output=True)


# ------------------------------------------------------------------------------------------------ the browser side
SELECT_JS = """({pageNo, phrase, mode}) => {
  const tl = document.querySelector(`.textLayer[data-page="${pageNo}"]`);
  if (!tl) return false;
  const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT);
  const map = []; let flat = "";
  while (w.nextNode()) {
    const t = w.currentNode;
    for (let i = 0; i < t.data.length; i++) { flat += t.data[i]; map.push([t, i]); }
  }
  const norm = (s) => s.replace(/\\s+/g, " ");
  let i = flat.indexOf(phrase);
  if (i < 0) { const f2 = norm(flat); const j = f2.indexOf(norm(phrase)); if (j < 0) return false; i = j; }
  const r = document.createRange();
  r.setStart(map[i][0], map[i][1]);
  const end = map[Math.min(map.length - 1, i + phrase.length - 1)];
  r.setEnd(end[0], end[1] + 1);
  if (mode === "select") { const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; }
  const sc = document.querySelector("[data-viewer]");
  const rr = r.getBoundingClientRect(), sr = sc.getBoundingClientRect();
  sc.scrollTop += rr.top - sr.top - 12;
  return true;
}"""


class Scenario:
    def __init__(self, browser, svc: Services, cookies, scen: dict, out: Path):
        self.browser, self.svc, self.cookies, self.scen, self.out = browser, svc, cookies, scen, out
        self.project = scen["id"]
        self.events: list[dict] = []  # everything seen on the WebSocket, with times
        self.pending_send: dict[str, float] = {}
        self.turn_ids: dict[str, dict] = {}  # turn_id -> turn record
        self.requests: dict[str, dict] = {}
        self.shots: list[str] = []
        self.done = asyncio.Event()
        self.tool_started = asyncio.Event()
        self.cur: dict | None = None
        self.tasks: set = set()
        self.t0 = time.monotonic()

    def now(self) -> float:
        return round(time.monotonic() - self.t0, 3)

    # WebSocket frames ----------------------------------------------------------------------------------------
    def on_ws(self, ws) -> None:
        if not ws.url.endswith("/ws"):
            return
        ws.on("framesent", lambda p: self.frame("out", p))
        ws.on("framereceived", lambda p: self.frame("in", p))

    def frame(self, direction: str, payload) -> None:
        try:
            m = json.loads(payload if isinstance(payload, str) else payload.decode())
        except (ValueError, AttributeError):
            return
        t = self.now()
        typ, mid = m.get("type"), m.get("id")
        if direction == "out" and typ == "chat_send":
            self.pending_send[mid] = t
            self.events.append({"t": t, "dir": "out", "type": "chat_send", "payload": m.get("payload")})
            return
        if direction == "in" and mid and mid in self.pending_send and "ok" in m:
            res = m.get("result") or {}
            if self.cur is not None and res.get("steer"):  # a send while the turn runs steers it (11 §Steering)
                self.cur.setdefault("steers", []).append({"t": t, "msg_id": res["steer"]})
                return
            if self.cur is not None and res.get("turn_id"):
                self.cur["turn_id"], self.cur["chat_id"] = res["turn_id"], res.get("chat_id")
                self.turn_ids[res["turn_id"]] = self.cur
            if not m.get("ok") and self.cur is not None:
                self.cur["send_error"] = m.get("error")
                self.done.set()
            return
        if direction == "in" and typ in CLIENT_TOOLS and mid:
            self.requests[mid] = {"t": t, "type": typ, "payload": m.get("payload")}
            return
        if direction == "out" and mid in self.requests and "ok" in m:
            rq = self.requests.pop(mid)
            rec = {
                "t": rq["t"],
                "t_reply": t,
                "type": rq["type"],
                "payload": rq["payload"],
                "ok": m.get("ok"),
                "result": m.get("result"),
                "error": m.get("error"),
            }
            if self.cur is not None:
                self.cur.setdefault("client_calls", []).append(rec)
                if rq["type"] in SHOT_TOOLS and m.get("ok"):
                    n = len(self.cur["client_calls"])
                    task = asyncio.get_running_loop().create_task(
                        self.shot(f"t{self.cur['index']}-{n:02d}-{rq['type']}", 1.6)
                    )
                    self.tasks.add(task)
                    task.add_done_callback(self.tasks.discard)
            return
        if direction != "in" or not typ or not typ.startswith("chat_"):
            return
        p = m.get("payload") or {}
        turn = self.turn_ids.get(p.get("turn_id"))
        if turn is None:
            return
        if typ == "chat_delta":
            turn.setdefault("t_first_delta", t)
            turn["n_deltas"] = turn.get("n_deltas", 0) + 1
        elif typ == "chat_tool":
            turn.setdefault("ws_tools", []).append({"t": t, **{k: p.get(k) for k in ("name", "status", "summary")}})
            if turn is self.cur and p.get("status") == "started":
                self.tool_started.set()
        elif typ == "chat_steer":
            turn.setdefault("steer_read", []).append(t)
        elif typ == "chat_error":
            turn["error"] = {"code": p.get("code"), "message": p.get("message")}
        elif typ == "chat_done":
            turn["t_done"] = t
            turn["message"] = p.get("message")
            if turn is self.cur:
                self.done.set()

    async def shot(self, name: str, delay: float = 0.0, page=None) -> None:
        if delay:
            await asyncio.sleep(delay)
        path = self.out / f"{name}.png"
        with contextlib.suppress(Exception):
            await (page or self.page).screenshot(path=str(path))
            self.shots.append(path.name)

    # reader state --------------------------------------------------------------------------------------------
    async def set_view(self, view: dict) -> None:
        page = self.page
        pg = int(view.get("page") or 1)
        url = f"{self.svc.base}/p/{self.project}/read/{SRC}?page={pg}"
        if not page.url.startswith(url.split("?")[0]):
            await page.goto(url)
        await page.wait_for_selector("#tutor-input", timeout=60_000)
        tl = f'.textLayer[data-page="{pg}"][data-ready="1"]'
        try:
            await page.wait_for_selector(tl, timeout=60_000)
        except Exception:
            await page.locator("[data-page-input]").fill(str(pg))
            await page.keyboard.press("Enter")
            await page.wait_for_selector(tl, timeout=60_000)
        await asyncio.sleep(0.8)
        if view.get("top"):
            ok = await page.evaluate(SELECT_JS, {"pageNo": pg, "phrase": view["top"], "mode": "scroll"})
            if not ok:
                log(self.project, "top phrase not found:", view["top"])
            await asyncio.sleep(1.0)
        if view.get("highlight"):
            sel = '[data-hl="ann_eval_active"]'
            await page.wait_for_selector(sel, timeout=30_000)
            await page.locator(sel).first.scroll_into_view_if_needed()
            box = await page.locator(sel).first.bounding_box()
            await page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            await asyncio.sleep(0.8)
        if view.get("select"):
            ok = await page.evaluate(SELECT_JS, {"pageNo": pg, "phrase": view["select"], "mode": "select"})
            if not ok:
                raise RuntimeError(f"selection phrase not found on p.{pg}")
            await asyncio.sleep(0.6)
            with contextlib.suppress(Exception):
                await page.click("#sel-ask", timeout=5000)  # the real "Ask tutor" path: the quote is attached
        await asyncio.sleep(1.2)  # the web app reports view_state every few seconds; get_view_state is live anyway

    async def send(self, turn: dict, index: int) -> dict:
        rec = {"index": index, "say": turn.get("say"), "next": bool(turn.get("next"))}
        self.cur = rec
        self.done.clear()
        if turn.get("view"):
            await self.set_view(turn["view"])
        rec["t_send"] = self.now()
        if turn.get("next"):
            try:
                await self.page.click("#walk-next", timeout=5_000)
            except Exception:  # the step controls are gone (no walkthrough_step last turn): type it, as a user would
                rec["no_step_controls"] = True
                await self.page.fill("#tutor-input", "Next")
                await self.page.press("#tutor-input", "Enter")
        else:
            await self.page.fill("#tutor-input", turn["say"])
            await self.page.press("#tutor-input", "Enter")
        if turn.get("steer"):
            # steering: once the turn's first tool call has started, type a correction and send it mid-answer
            self.tool_started.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.tool_started.wait(), 120)
            if not self.done.is_set():
                rec["t_steer"] = self.now()
                await self.page.fill("#tutor-input", turn["steer"])
                await self.page.press("#tutor-input", "Enter")
        try:
            await asyncio.wait_for(self.done.wait(), TURN_TIMEOUT)
        except TimeoutError:
            rec["timeout"] = True
        await asyncio.sleep(1.8)
        await self.shot(f"t{index}-end")
        with contextlib.suppress(Exception):
            rec["chat_html_words"] = len((await self.page.locator('[data-role="assistant"]').last.inner_text()).split())
        return rec

    async def run(self) -> dict:
        self.out.mkdir(parents=True, exist_ok=True)
        ctx = await self.browser.new_context(viewport={"width": 1440, "height": 900})
        await ctx.add_cookies(self.cookies)
        self.page = await ctx.new_page()
        self.page.on("websocket", self.on_ws)
        result = {"scenario": self.scen["id"], "model": self.svc.model, "turns": []}
        try:
            await self.set_view(self.scen.get("view") or {"page": 1})
            await self.shot("t0-before")
            for i, turn in enumerate(self.scen["turns"]):
                rec = await self.send(turn, i)
                result["turns"].append(rec)
                if rec.get("timeout") or rec.get("send_error") or (rec.get("error") or {}).get("code") == "cost_cap":
                    break
            await asyncio.gather(*self.tasks, return_exceptions=True)
            result["artifacts"] = await self.artifacts(ctx)
        except Exception as e:  # keep what we have
            result["runner_error"] = f"{type(e).__name__}: {e}"
            log(self.project, "runner error:", result["runner_error"])
        finally:
            result["screenshots"] = sorted(self.shots)
            await ctx.close()
        return result

    async def artifacts(self, ctx) -> list[dict]:
        """Files the turns changed (from git), with a screenshot of each new or changed note and map."""
        proj = self.svc.data / "repos" / self.project
        out = []
        logtxt = git(proj, "log", "--format=@@%H%x1f%an%x1f%s", "--name-status", "HEAD")
        for block in logtxt.split("@@")[1:]:
            head, *files = [ln for ln in block.strip().split("\n") if ln.strip()]
            sha, author, subject = head.split("\x1f")
            if subject.startswith("eval "):
                break
            out.append(
                {
                    "commit": sha[:10],
                    "author": author,
                    "subject": subject,
                    "files": [f.split("\t", 1)[::-1] for f in files],
                }
            )
        seen = set()
        for c in out:
            for path, status in c["files"]:
                if status == "D" or path in seen:
                    continue
                seen.add(path)
                if path.startswith("notes/") and path.endswith(".md"):
                    route = f"/p/{self.project}/notes/{path.removeprefix('notes/')}"
                elif path.startswith("maps/") and path.endswith(".excalidraw"):
                    route = f"/p/{self.project}/maps/{path.removeprefix('maps/')}"
                else:
                    continue
                pg = await ctx.new_page()
                with contextlib.suppress(Exception):
                    await pg.goto(self.svc.base + route)
                    await asyncio.sleep(4.0)
                    if route.startswith(f"/p/{self.project}/maps/"):  # Excalidraw loads lazily
                        with contextlib.suppress(Exception):
                            await pg.wait_for_selector("canvas", timeout=20_000)
                        await asyncio.sleep(4.0)
                    name = "art-" + path.replace("/", "_")
                    await self.shot(name, page=pg)
                await pg.close()
        return out


async def run_model(model: str, label: str, scen_ids: list[str], parallel: int, budget: float, reasoning="") -> None:
    from playwright.async_api import async_playwright

    root = HOME / "runs" / label / slug(model)
    data = root / "data"
    spent = total_spend()
    if spent >= budget:
        raise SystemExit(f"eval spend ${spent:.2f} has reached the budget ${budget:.2f}")
    (data / "repos").mkdir(parents=True, exist_ok=True)
    if not (data / "blobs").exists():
        (data / "blobs").symlink_to(FIXTURE / "blobs")
    for sid in scen_ids:
        prepare_project(data / "repos", BY_ID[sid])
    svc = Services(root, model, budget - spent, reasoning)
    log(f"{model}: server on {svc.base}, {len(scen_ids)} scenarios, spent so far ${spent:.2f}")
    try:
        svc.start()
        cookies = svc.login_cookies()
        async with async_playwright() as pw:
            browser = await pw.chromium.launch()
            sem = asyncio.Semaphore(parallel)

            async def one(sid: str):
                async with sem:
                    t = time.monotonic()
                    sc = Scenario(browser, svc, cookies, BY_ID[sid], root / sid)
                    res = await sc.run()
                    res["wall"] = round(time.monotonic() - t, 1)
                    (root / sid / "result.json").write_text(json.dumps(res, ensure_ascii=False, indent=1))
                    log(
                        f"{model} {sid}: {len(res['turns'])} turns, {res['wall']} s"
                        + (f" ERROR {res['runner_error']}" if res.get("runner_error") else "")
                    )

            await asyncio.gather(*(one(s) for s in scen_ids))
            await browser.close()
    finally:
        svc.stop()
    log(f"{model}: done; total eval spend ${total_spend():.2f}")


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("fixture")
    r = sub.add_parser("run")
    r.add_argument("--label", required=True)
    r.add_argument("--models", default="moonshotai/kimi-k3.1-pro,deepseek/deepseek-v4.1-flash")
    r.add_argument("--only", default="")
    r.add_argument("--parallel", type=int, default=4)
    r.add_argument("--budget", type=float, default=19.0)
    r.add_argument("--reasoning", default="", help="LEARNHUB_TUTOR_REASONING for the server, e.g. low")
    sub.add_parser("spend")
    a = ap.parse_args()
    if a.cmd == "fixture":
        make_fixture()
        return
    if a.cmd == "spend":
        print(f"${total_spend():.4f}")
        return
    ids = [s for s in a.only.split(",") if s] or [s["id"] for s in SCENARIOS]
    for s in ids:
        if s not in BY_ID:
            raise SystemExit(f"no scenario {s!r}")
    if not (WEB_DIST / "index.html").is_file():
        raise SystemExit("build the web app first: cd apps/web && npm ci && npm run build")
    for m in [m for m in a.models.split(",") if m]:
        if m.split("/")[0] in ("anthropic", "openai", "google"):
            raise SystemExit(f"{m}: not available on this account")
        asyncio.run(run_model(m, a.label, ids, a.parallel, a.budget, a.reasoning))


if __name__ == "__main__":
    main()
