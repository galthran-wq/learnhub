"""GPU notebooks on RunPod (docs/spec/14-gpu-notebooks.md): pods as a second compute target.

A pod runs the sandbox's own runner (apps/server/sandbox/runner.py + notebooks.py, started by pod.sh from a gzip
tarball in its env), so the api talks to it like to the sandbox runner: bearer token, same routes, at
`https://<pod>-<port>.proxy.runpod.net`. One pod per GPU session or GPU job, terminated after use (never stopped).

- `RunPodApi`: the few GraphQL calls (deploy, pod, terminate, the account's pods, GPU prices).
- `Gpu` (state.gpu): starts pods (walking the fallback list), keeps their cost (elapsed × costPerHr from the deploy),
  enforces the caps and the monthly budget, pings every pod (the pod's watchdog terminates it when the api stops
  calling), terminates orphans (pods named `learnhub-<instance>-…` it doesn't know) at start and every few minutes,
  and books what each pod cost in `<data_dir>/gpu/spend.jsonl`.
- `wanted_gpus(src)` (notebooks.py): what a notebook's PEP 723 header asks for (`[tool.learnhub] gpu = …`).

RUNPOD_API_KEY lives in the api's env only; a pod gets a one-time runner token and the code.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import io
import json
import logging
import secrets
import tarfile
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from .jobs import CostCapExceeded
from .notebooks import NotebookError, Runner, normalize_wanted, wanted_gpus, workspace_state
from .util import iso

log = logging.getLogger("learnhub.gpu")

CODE_DIR = Path(__file__).resolve().parents[1] / "sandbox"  # apps/server/sandbox; /app/sandbox in the image
CODE_FILES = ("runner.py", "notebooks.py", "pod.sh")
PING_SECONDS = 60.0  # every live pod hears from the api at least this often (its watchdog)
OVER_GRACE = 120.0  # a pod over its cap whose owner didn't end it is terminated after this long
PRICE_TTL = 120.0
CLOUDS = ("COMMUNITY", "SECURE")


class GpuError(NotebookError):
    """A GPU could not be had or was lost (status like NotebookError: 503 not set up, 403 budget, 502 boot)."""


class GpuCapExceeded(CostCapExceeded):
    """A pod reached its cost cap (or the month's budget): the job ends failed, the session ends."""


# ------------------------------------------------------------------------------------------- GPU choice
def default_types(setting: str) -> list[tuple[str, str]]:
    out = []
    for item in setting.split(","):
        gpu, _, cloud = item.strip().rpartition(":")
        if gpu and cloud.upper() in CLOUDS:
            out.append((gpu.strip(), cloud.upper()))
    return out


def candidates(wanted: list[str] | None, setting: str, catalog: list[dict]) -> list[tuple[str, str]]:
    """The (gpu type id, cloud) list a deploy walks: each wanted name (matched against RunPod's ids and display
    names, case-insensitive) on community, then secure; "any" (or nothing) is the default list."""
    defaults = default_types(setting)
    out: list[tuple[str, str]] = []
    for name in wanted or ["any"]:
        if name.lower() == "any":
            out += defaults
            continue
        n = name.lower()
        ids = [g["id"] for g in catalog if n == g["id"].lower() or n == (g.get("displayName") or "").lower()]
        ids = ids or [g["id"] for g in catalog if n in g["id"].lower() or n in (g.get("displayName") or "").lower()]
        if not ids and not catalog:
            ids = [name]  # no catalog (RunPod unreachable): try the name as an id
        for gid in sorted(ids, key=len)[:2]:
            out += [(gid, c) for c in CLOUDS]
    seen, uniq = set(), []
    for c in out:
        if c not in seen:
            seen.add(c)
            uniq.append(c)
    return uniq


def code_bundle() -> str:
    """runner.py, notebooks.py and pod.sh as a base64 gzip tarball (the pod's `LH_CODE`)."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=9) as tar:
        for name in CODE_FILES:
            data = (CODE_DIR / name).read_bytes()
            info = tarfile.TarInfo(name)
            info.size, info.mode, info.mtime = len(data), 0o755 if name.endswith(".sh") else 0o644, 0
            tar.addfile(info, io.BytesIO(data))
    return base64.b64encode(buf.getvalue()).decode()


DOCKER_ARGS = ("bash -c 'R=${LH_ROOT:-/lh}; mkdir -p $R/code && echo \"$LH_CODE\" | base64 -d | tar -xz -C $R/code "
               "&& exec bash $R/code/pod.sh'")  # fmt: skip


# ------------------------------------------------------------------------------------------- RunPod GraphQL
class RunPodApi:
    def __init__(self, s):
        self.s = s
        self.client = httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(30.0, connect=10.0))
        self._types: tuple[float, list[dict]] | None = None

    @property
    def configured(self) -> bool:
        return bool((self.s.runpod_api_key or "").strip())

    async def gql(self, query: str, variables: dict | None = None) -> dict:
        """The whole answer {data, errors?}; raises GpuError when RunPod can't be reached or refuses the key."""
        if not self.configured:
            raise GpuError(503, "GPUs are not set up on this server (no RUNPOD_API_KEY)")
        try:
            r = await self.client.post(self.s.runpod_api_url, json={"query": query, "variables": variables or {}},
                                       headers={"Authorization": f"Bearer {self.s.runpod_api_key.strip()}",
                                                "User-Agent": "learnhub"})  # fmt: skip
        except httpx.HTTPError as e:
            raise GpuError(503, f"RunPod is not reachable ({type(e).__name__})") from e
        if r.status_code in (401, 403):
            raise GpuError(503, "RunPod refused the API key")
        try:
            out = r.json()
        except ValueError as e:
            raise GpuError(502, f"bad answer from RunPod ({r.status_code})") from e
        return out if isinstance(out, dict) else {}

    async def deploy(self, inp: dict) -> tuple[dict | None, str]:
        """(pod {id, costPerHr, machine}, "") or (None, the error code/message: SUPPLY_CONSTRAINT, …)."""
        out = await self.gql("""mutation($i: PodFindAndDeployOnDemandInput) { podFindAndDeployOnDemand(input: $i) {
            id costPerHr machine { gpuDisplayName location } } }""", {"i": inp})  # fmt: skip
        pod = (out.get("data") or {}).get("podFindAndDeployOnDemand")
        if pod and pod.get("id"):
            return pod, ""
        err = (out.get("errors") or [{}])[0]
        code = (err.get("extensions") or {}).get("code") or ""
        return None, f"{code}: {err.get('message', '')}".strip(": ")[:300] or "no pod"

    async def pod(self, pod_id: str) -> dict | None:
        q = "query($i: PodFilter) { pod(input: $i) { id name desiredStatus runtime { uptimeInSeconds } } }"
        out = await self.gql(q, {"i": {"podId": pod_id}})
        return (out.get("data") or {}).get("pod")

    async def terminate(self, pod_id: str) -> bool:
        out = await self.gql("mutation($i: PodTerminateInput!) { podTerminate(input: $i) }", {"i": {"podId": pod_id}})
        errs = out.get("errors") or []
        return not errs or any((e.get("extensions") or {}).get("code") == "POD_NOT_FOUND" for e in errs)

    async def pods(self) -> list[dict]:
        out = await self.gql("query { myself { pods { id name desiredStatus } } }")
        me = (out.get("data") or {}).get("myself")
        if me is None:
            raise GpuError(502, "RunPod did not list the account's pods")
        return list(me.get("pods") or [])

    async def gpu_types(self) -> list[dict]:
        """[{id, displayName, memoryInGb, community: {price, stock}, secure: {price, stock}}], cached PRICE_TTL."""
        if self._types and time.time() - self._types[0] < PRICE_TTL:
            return self._types[1]
        out = await self.gql("""query { gpuTypes { id displayName memoryInGb communityPrice securePrice
            community: lowestPrice(input: {gpuCount: 1, secureCloud: false}) { stockStatus uninterruptablePrice }
            secure: lowestPrice(input: {gpuCount: 1, secureCloud: true}) { stockStatus uninterruptablePrice } } }""")
        items = []
        for g in (out.get("data") or {}).get("gpuTypes") or []:
            item = {"id": g.get("id"), "displayName": g.get("displayName"), "memoryInGb": g.get("memoryInGb")}
            for cloud, key, price in (("COMMUNITY", "community", "communityPrice"),
                                      ("SECURE", "secure", "securePrice")):  # fmt: skip
                lp = g.get(key) or {}
                item[cloud] = {"price": lp.get("uninterruptablePrice") or g.get(price) or None,
                               "stock": lp.get("stockStatus")}  # fmt: skip
            if item["id"]:
                items.append(item)
        self._types = (time.time(), items)
        return items

    async def close(self) -> None:
        await self.client.aclose()


# ------------------------------------------------------------------------------------------- pods
@dataclass
class Pod:
    id: str  # ours (hex)
    kind: str  # session | job
    project: str
    ref: str  # the session's or job's id
    cap_usd: float
    name: str
    token: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    pod: str | None = None  # RunPod's id
    gpu: str | None = None
    cloud: str | None = None
    cost_per_hr: float = 0.0
    status: str = "deploying"  # deploying | booting | ready | ending | ended | failed
    message: str | None = None
    created: float = field(default_factory=time.time)
    deployed: float | None = None  # billing starts here
    ready: float | None = None
    ended: float | None = None
    over: str | None = None  # why it must end (cap, budget, lost); set by the loop or check()
    over_at: float | None = None
    pushed: dict[str, str] = field(default_factory=dict)  # notebooks/ files the pod has: path -> git sha
    runner: Runner | None = None
    last_ping: float = 0.0
    ping_failures: int = 0
    last_answer: str | None = None  # what the pod's runner port answered while booting (diagnostics)
    booked: bool = False  # terminated and its cost written to spend.jsonl
    on_over: Callable[[str], Any] | None = None  # the owner ends itself (a session) when the pod must end

    def cost(self, now: float | None = None) -> float:
        if self.deployed is None:
            return 0.0
        end = self.ended or now or time.time()
        return max(0.0, end - self.deployed) / 3600.0 * self.cost_per_hr

    def public(self) -> dict:
        return {
            "pod": self.pod, "kind": self.kind, "project": self.project, "ref": self.ref, "gpu": self.gpu,
            "cloud": self.cloud, "cost_per_hr": self.cost_per_hr, "status": self.status, "message": self.message,
            "created": iso(self.deployed or self.created), "ready": iso(self.ready) if self.ready else None,
            "ended": iso(self.ended) if self.ended else None, "cost_usd": round(self.cost(), 4),
            "cap_usd": self.cap_usd,
        }  # fmt: skip

    def check(self) -> None:
        """Raises GpuCapExceeded at the cap (or when the loop marked the pod over budget), GpuError when it ended."""
        if self.over is None and self.cap_usd > 0 and self.cost() >= self.cap_usd:
            self.over = f"GPU cost cap reached (${self.cost():.2f} of ${self.cap_usd:.2f})"
            self.over_at = time.time()
        if self.over:
            raise GpuCapExceeded(self.over)
        if self.status in ("ended", "failed"):
            raise GpuError(502, f"the GPU pod ended ({self.message or self.status})")


class Gpu:
    def __init__(self, state):
        self.st = state
        self.s = state.s
        self.api = RunPodApi(self.s)
        self.pods: dict[str, Pod] = {}  # ours, live (not yet ended)
        self.dir = self.s.data_dir / "gpu"
        self.deploying = 0
        self.loop_task: asyncio.Task | None = None
        self.last_sweep = 0.0
        self._code: str | None = None

    # ------------------------------------------------------------------------------------------- status
    @property
    def configured(self) -> bool:
        return self.api.configured

    def _month_lines(self) -> list[dict]:
        p = self.dir / "spend.jsonl"
        month = datetime.now(UTC).strftime("%Y-%m")
        out = []
        with contextlib.suppress(FileNotFoundError), p.open(encoding="utf-8") as f:
            for line in f:
                with contextlib.suppress(ValueError):
                    e = json.loads(line)
                    if str(e.get("ended", "")).startswith(month):
                        out.append(e)
        return out

    def month_spend(self) -> float:
        """Ended pods this month (UTC) + what the live ones cost so far."""
        return sum(float(e.get("cost_usd") or 0) for e in self._month_lines()) + sum(
            p.cost() for p in self.pods.values())  # fmt: skip

    def disabled_reason(self) -> str | None:
        if not self.configured:
            return "GPUs are not set up on this server"
        spent, budget = self.month_spend(), self.s.gpu_monthly_budget_usd
        if budget > 0 and spent >= budget:
            return f"the monthly GPU budget is used (${spent:.2f} of ${budget:.2f})"
        return None

    def status(self) -> dict:
        reason = self.disabled_reason()
        return {"configured": self.configured, "enabled": reason is None, "reason": reason,
                "month_usd": round(self.month_spend(), 4), "budget_usd": self.s.gpu_monthly_budget_usd,
                "pods": [p.public() for p in self.pods.values()]}  # fmt: skip

    async def offer(self, wanted: list[str] | None) -> dict:
        """What "Open on GPU" would get: the first wanted GPU in stock and its price."""
        out = {"wanted": wanted, "available": False, "gpu": None, "cloud": None, "price_per_hr": None,
               "reason": self.disabled_reason(), "session_cap_usd": self.s.gpu_session_cap_usd,
               "idle_seconds": self.s.gpu_idle_seconds}  # fmt: skip
        if out["reason"]:
            return out
        try:
            catalog = await self.api.gpu_types()
        except NotebookError as e:
            out["reason"] = e.message
            return out
        by_id = {g["id"]: g for g in catalog}
        cands = candidates(wanted, self.s.gpu_types, catalog)
        for gid, cloud in cands:
            g = by_id.get(gid) or {}
            info = g.get(cloud) or {}
            if info.get("stock") and info.get("price"):
                out.update(available=True, gpu=gid, cloud=cloud, price_per_hr=float(info["price"]))
                return out
        out["reason"] = "no GPU in stock right now" if cands else f"no RunPod GPU matches {', '.join(wanted or [])}"
        return out

    # ------------------------------------------------------------------------------------------- lifecycle
    def url(self, pod: Pod, port: int) -> str:
        return self.s.gpu_proxy_url.format(pod=pod.pod, port=port).rstrip("/")

    def _code_b64(self) -> str:
        if self._code is None:
            self._code = code_bundle()
        return self._code

    def _save(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        live = [{**p.public(), "id": p.id, "name": p.name, "deployed": p.deployed} for p in self.pods.values()
                if p.pod]  # fmt: skip
        tmp = self.dir / "pods.json.tmp"
        tmp.write_text(json.dumps(live, indent=1))
        tmp.replace(self.dir / "pods.json")

    def _book(self, entry: dict) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        with (self.dir / "spend.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")

    async def start(self, kind: str, project: str, ref: str, wanted: list[str] | None, cap_usd: float,
                    on_status: Callable[[Pod], Any] | None = None) -> Pod:  # fmt: skip
        """Deploy a pod (walking the candidates) and wait until its runner answers. Raises GpuError (the pod, if any,
        is terminated). `on_status(pod)` is awaited on every status change (events, job records)."""
        reason = self.disabled_reason()
        if reason:
            raise GpuError(503 if not self.configured else 403, reason)
        pod = Pod(secrets.token_hex(6), kind, project, ref, cap_usd,
                  f"learnhub-{self.s.gpu_instance}-{kind[0]}-{secrets.token_hex(4)}")  # fmt: skip
        self.pods[pod.id] = pod
        self.ensure_loop()

        async def changed(status: str | None = None, message: str | None = None) -> None:
            if status:
                pod.status = status
            pod.message = message
            if on_status is not None:
                with contextlib.suppress(Exception):
                    await on_status(pod)

        try:
            await changed("deploying", "finding a GPU")
            catalog = []
            with contextlib.suppress(NotebookError):
                catalog = await self.api.gpu_types()
            tried = []
            self.deploying += 1
            try:
                for gid, cloud in candidates(wanted, self.s.gpu_types, catalog):
                    inp = {"cloudType": cloud, "gpuCount": 1, "volumeInGb": 0,
                           "containerDiskInGb": self.s.gpu_container_disk_gb, "gpuTypeId": gid, "name": pod.name,
                           "imageName": self.s.gpu_image, "dockerArgs": DOCKER_ARGS,
                           "ports": f"{self.s.gpu_runner_port}/http,{self.s.gpu_session_port}/http",
                           "env": [{"key": "LH_CODE", "value": self._code_b64()},
                                   {"key": "LH_TOKEN", "value": pod.token},
                                   {"key": "LH_PACKAGES", "value": self.s.gpu_packages},
                                   {"key": "LH_WATCHDOG_SECONDS", "value": str(int(self.s.gpu_watchdog_seconds))},
                                   {"key": "LH_RUNNER_PORT", "value": str(self.s.gpu_runner_port)},
                                   {"key": "LH_SESSION_PORT", "value": str(self.s.gpu_session_port)}]}  # fmt: skip
                    got, err = await self.api.deploy(inp)
                    if got:
                        pod.pod, pod.gpu, pod.cloud = got["id"], gid, cloud
                        pod.cost_per_hr = float(got.get("costPerHr") or 0)
                        pod.deployed = time.time()
                        if pod.ended:  # its owner gave up while RunPod deployed it
                            pod.ended = None
                            raise GpuError(499, "cancelled")
                        break
                    if pod.ended:
                        raise GpuError(499, "cancelled")
                    tried.append(f"{gid} ({cloud.lower()})")
                    log.info("gpu: %s %s: %s", gid, cloud, err)
                    if not err.startswith("SUPPLY_CONSTRAINT") and "no longer any instances" not in err:
                        if "not" in err.lower() and "found" in err.lower():
                            continue  # an unknown gpu type id: the next candidate
                        if err.startswith("UNAUTHORIZED") or "balance" in err.lower():
                            raise GpuError(503, f"RunPod refused the pod: {err}")
            finally:
                self.deploying -= 1
            if not pod.pod:
                raise GpuError(503, "no GPU in stock right now" + (f" (tried {', '.join(tried[:6])})" if tried else ""))
            self._save()
            pod.runner = Runner(url=self.url(pod, self.s.gpu_runner_port), token=pod.token, name="the GPU pod")
            await changed("booting", f"{pod.gpu} ({pod.cloud.lower()}, ${pod.cost_per_hr:.2f}/h): booting")
            await self._wait_ready(pod)
            pod.ready = time.time()
            pod.last_ping = time.time()
            await changed("ready", None)
            return pod
        except BaseException as e:
            msg = e.message if isinstance(e, NotebookError) else f"{type(e).__name__}: {e}"
            with contextlib.suppress(Exception):
                await asyncio.shield(self.end(pod, "failed", msg))
            if isinstance(e, NotebookError) or not isinstance(e, Exception):
                raise
            raise GpuError(502, f"the GPU pod could not start: {msg}") from e

    async def _wait_ready(self, pod: Pod) -> None:
        end = time.time() + self.s.gpu_start_timeout
        last_status = 0.0
        while time.time() < end:
            pod.check()
            try:  # our runner, with our token (RunPod's proxy answers for the port before it listens)
                r = await pod.runner.client.get(pod.runner.url + "/nb", timeout=10,
                                                headers={"Authorization": f"Bearer {pod.token}"})  # fmt: skip
                if r.status_code == 200 and isinstance(r.json().get("sessions"), list):
                    setup = await pod.runner.call("GET", "/pod", timeout=20)
                    if setup.get("setup") == "failed":
                        tail = " ".join((setup.get("log") or "").split())[-400:]
                        raise GpuError(502, f"the GPU pod's setup failed: {tail}")
                    return
                pod.last_answer = f"{r.status_code} {r.text[:120]!r}"
            except (httpx.HTTPError, ValueError, AttributeError) as e:
                pod.last_answer = type(e).__name__
            if time.time() - last_status > 30:  # RunPod may have taken it away (host trouble)
                last_status = time.time()
                with contextlib.suppress(NotebookError):
                    if await self.api.pod(pod.pod) is None:
                        raise GpuError(502, "RunPod ended the pod while it booted")
            await asyncio.sleep(3)
        raise GpuError(504, f"the GPU pod did not start in {self.s.gpu_start_timeout:g}s (last answer: "
                            f"{pod.last_answer})")  # fmt: skip

    async def end(self, pod: Pod, status: str = "ended", message: str | None = None) -> None:
        """Terminate the pod (retried), book its cost, forget it. Safe to call twice, also before RunPod gave the pod
        an id (ended while deploying): the deploy then terminates what it got (start() checks `pod.ended`)."""
        if pod.booked or (pod.ended and not pod.pod):
            return
        pod.status = "ending"
        if pod.pod:
            for attempt in range(5):
                try:
                    if await self.api.terminate(pod.pod):
                        break
                except NotebookError as e:
                    log.warning("gpu: terminate %s: %s", pod.pod, e.message)
                await asyncio.sleep(2 * (attempt + 1))
            else:
                log.error("gpu: could not terminate pod %s; the orphan sweep retries", pod.pod)
        pod.ended = pod.ended or time.time()
        pod.status, pod.message = status, message or pod.message
        self.pods.pop(pod.id, None)
        if pod.runner is not None:
            with contextlib.suppress(Exception):
                await pod.runner.close()
        if pod.pod:
            pod.booked = True
            self._book({"pod": pod.pod, "name": pod.name, "kind": pod.kind, "project": pod.project, "ref": pod.ref,
                        "gpu": pod.gpu, "cloud": pod.cloud, "cost_per_hr": pod.cost_per_hr,
                        "created": iso(pod.deployed or pod.created), "ended": iso(pod.ended),
                        "seconds": round(pod.ended - (pod.deployed or pod.created), 1),
                        "cost_usd": round(pod.cost(), 6), "status": status, "message": message})  # fmt: skip
        self._save()

    async def push_project(self, pod: Pod, ws) -> None:
        """The pod's copy of the project's notebooks/ (synced files only), sending what changed since last time."""
        cur = workspace_state(ws)
        files, deleted = [], [p for p in pod.pushed if p not in cur]
        for path, sha in sorted(cur.items()):
            if pod.pushed.get(path) == sha:
                continue
            got = ws.read(path)
            if got is not None:
                files.append({"path": path, "data": base64.b64encode(got[0]).decode()})
        if not files and not deleted:
            return
        await pod.runner.call("POST", "/project", {"project": ws.project, "files": files, "deleted": deleted},
                              timeout=120)  # fmt: skip
        for p in deleted:
            pod.pushed.pop(p, None)
        pod.pushed.update({f["path"]: cur[f["path"]] for f in files})

    # ------------------------------------------------------------------------------------------- the loop
    def ensure_loop(self) -> None:
        if self.loop_task is None or self.loop_task.done():
            self.loop_task = self.st.spawn(self._loop())

    async def _loop(self) -> None:
        while True:
            await asyncio.sleep(self.s.gpu_loop_seconds)
            try:
                await self.tick()
            except Exception as e:  # never let the guard die
                log.warning("gpu loop: %s: %s", type(e).__name__, e)

    async def tick(self) -> None:
        """Caps, the budget, pings (the pods' watchdogs), lost pods, orphans."""
        now = time.time()
        budget = self.s.gpu_monthly_budget_usd
        over_budget = budget > 0 and self.month_spend() >= budget
        for pod in list(self.pods.values()):
            if pod.status not in ("booting", "ready"):
                continue
            if pod.over is None:
                if over_budget:
                    pod.over = f"the monthly GPU budget is used (${self.month_spend():.2f} of ${budget:.2f})"
                elif pod.cap_usd > 0 and pod.cost(now) >= pod.cap_usd:
                    pod.over = f"GPU cost cap reached (${pod.cost(now):.2f} of ${pod.cap_usd:.2f})"
                if pod.over:
                    pod.over_at = now
                    log.info("gpu: pod %s over: %s", pod.pod, pod.over)
                    if pod.on_over is not None:
                        self.st.spawn(_call(pod.on_over, pod.over))
            elif pod.over_at and now - pod.over_at > OVER_GRACE:
                await self.end(pod, "ended", pod.over)  # its owner didn't end it in time
                continue
            if pod.status == "ready" and now - pod.last_ping >= PING_SECONDS:
                try:
                    await pod.runner.call("GET", "/nb", timeout=20)
                    pod.last_ping, pod.ping_failures = now, 0
                except NotebookError:
                    pod.ping_failures += 1
                    if pod.ping_failures >= 3 and pod.over is None:
                        pod.over, pod.over_at = "the GPU pod stopped answering", now
                        if pod.on_over is not None:
                            self.st.spawn(_call(pod.on_over, pod.over))
        if self.configured and now - self.last_sweep >= self.s.gpu_orphan_seconds:
            self.last_sweep = now
            await self.sweep()

    async def sweep(self) -> list[str]:
        """Terminate pods named learnhub-<instance>-… that no live pod of ours is (orphans of a crash, a lost
        terminate). Skipped while a deploy is in flight (its pod may not be recorded yet)."""
        if self.deploying:
            return []
        try:
            listed = await self.api.pods()
        except NotebookError as e:
            log.warning("gpu: orphan sweep: %s", e.message)
            return []
        prefix = f"learnhub-{self.s.gpu_instance}-"
        done = []
        for item in listed:
            known = {p.pod for p in self.pods.values()}
            if not str(item.get("name") or "").startswith(prefix) or item.get("id") in known or self.deploying:
                continue
            log.warning("gpu: terminating orphan pod %s (%s)", item.get("id"), item.get("name"))
            with contextlib.suppress(NotebookError):
                if await self.api.terminate(item["id"]):
                    done.append(item["id"])
        return done

    async def recover(self) -> None:
        """At startup: pods a previous run left (pods.json) are terminated and their cost booked up to now; then the
        orphan sweep."""
        p = self.dir / "pods.json"
        if p.is_file():
            with contextlib.suppress(ValueError, OSError):
                for e in json.loads(p.read_text()):
                    if not e.get("pod"):
                        continue
                    with contextlib.suppress(NotebookError):
                        await self.api.terminate(e["pod"])
                    deployed = float(e.get("deployed") or time.time())
                    secs = max(0.0, time.time() - deployed)
                    self._book({"pod": e["pod"], "name": e.get("name"), "kind": e.get("kind"),
                                "project": e.get("project"), "ref": e.get("ref"), "gpu": e.get("gpu"),
                                "cloud": e.get("cloud"), "cost_per_hr": e.get("cost_per_hr"),
                                "created": iso(deployed), "ended": iso(time.time()), "seconds": round(secs, 1),
                                "cost_usd": round(secs / 3600 * float(e.get("cost_per_hr") or 0), 6),
                                "status": "ended", "message": "the server restarted"})  # fmt: skip
            p.unlink(missing_ok=True)
        if self.configured:
            self.last_sweep = time.time()
            await self.sweep()
            self.ensure_loop()  # the periodic sweep from now on

    async def shutdown(self) -> None:
        for pod in list(self.pods.values()):
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.end(pod, "ended", "the server stopped"), 30)
        await self.api.close()


async def _call(fn, *args) -> None:
    out = fn(*args)
    if asyncio.iscoroutine(out):
        await out


__all__ = ["Gpu", "GpuCapExceeded", "GpuError", "Pod", "RunPodApi", "candidates", "normalize_wanted", "wanted_gpus"]
