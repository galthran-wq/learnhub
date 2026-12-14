"""Background jobs: long work that runs without the learner (the AI building a notebook, on CPU or on a GPU pod).

A job is a record plus an append-only log, both plain files under `<data_dir>/jobs/<project>/` (never in git):
`<id>.json` and `<id>.log.jsonl`. A handler registered per `kind` does the work; it gets a JobContext to log, report
cost (a job stops at its cost cap), check for cancellation and write into the workspace (one `ai: …` commit per
`ctx.turn()`). Each project runs at most `per_project` jobs at a time; the rest wait in order. Every change of a job
goes to the project's live channel as a `job` event, every log line as `job_log` (docs/spec/13-notebooks-contract.md).

A restart of the api ends the jobs it was running: queued and running jobs are marked failed ("server restarted").
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import secrets
import threading
import time
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .util import now_iso, write_json

log = logging.getLogger("learnhub.jobs")

JOB_ID = re.compile(r"^job_[0-9a-f]{8,32}$")
STATUSES = ("queued", "running", "done", "failed", "cancelled")
ACTIVE = ("queued", "running")
MAX_LOG_LINE = 4000

Emit = Callable[[str, str, dict], Awaitable[None]]  # (project, event type, payload) -> broadcast


class JobCancelled(Exception):
    """Raised by ctx.check_cancelled() once the job was cancelled."""


class CostCapExceeded(Exception):
    """Raised by ctx.add_cost() when the job's cost reaches its cap; the job ends failed."""


class JobError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


@dataclass
class Job:
    id: str
    project: str
    kind: str
    title: str
    status: str = "queued"
    chat_id: str | None = None
    params: dict = field(default_factory=dict)
    created: str = field(default_factory=now_iso)
    started: str | None = None
    finished: str | None = None
    cost_usd: float = 0.0
    cost_cap_usd: float = 1.0
    progress: str | None = None
    result: dict = field(default_factory=dict)
    error: str | None = None
    log_lines: int = 0
    gpu: dict | None = None  # a GPU job's pod (gpu.Pod.public() + tail, run): docs/spec/14-gpu-notebooks.md

    def public(self) -> dict:
        return asdict(self)


@dataclass
class JobContext:
    """What a handler gets. `state` is the api's State (workspaces, tutor, notebooks, hub)."""

    job: Job
    jobs: Jobs
    state: Any = None
    cancel_requested: bool = False

    @property
    def cancelled(self) -> bool:
        return self.cancel_requested

    def check_cancelled(self) -> None:
        if self.cancel_requested:
            raise JobCancelled()

    @property
    def ws(self):
        """The project's Workspace (needs `state`)."""
        return self.state.workspace(self.job.project)

    def turn(self, summary: str | None = None):
        """`async with ctx.turn("built notebook x") as turn:` writes become one `ai: …` commit."""
        return self.ws.ai_turn(summary)

    async def log(self, message: str, level: str = "info") -> None:
        await self.jobs.append_log(self.job, message, level)

    async def set_progress(self, text: str | None) -> None:
        self.job.progress = (text or None) and text[:200]
        await self.jobs.save(self.job)

    async def add_cost(self, usd: float) -> None:
        """Count model spend against the job's cap (the global ledger is the handler's: record runs there too)."""
        self.job.cost_usd = round(self.job.cost_usd + max(0.0, float(usd)), 6)
        await self.jobs.save(self.job)
        if self.job.cost_cap_usd > 0 and self.job.cost_usd >= self.job.cost_cap_usd:
            raise CostCapExceeded(f"cost cap reached (${self.job.cost_usd:.2f} of ${self.job.cost_cap_usd:.2f})")

    def remaining_usd(self) -> float:
        return max(0.0, self.job.cost_cap_usd - self.job.cost_usd) if self.job.cost_cap_usd > 0 else float("inf")

    async def set_result(self, **result) -> None:
        """Merge into job.result (e.g. paths=[...]) while running; the handler's return value is merged too."""
        self.job.result.update(result)
        await self.jobs.save(self.job)


Handler = Callable[[JobContext, dict], Awaitable[dict | None]]


class Jobs:
    def __init__(self, root: Path, emit: Emit | None = None, state: Any = None, per_project: int = 2,
                 default_cap_usd: float = 1.0):  # fmt: skip
        self.root = root
        self.emit = emit
        self.state = state
        self.per_project = max(1, per_project)
        self.default_cap_usd = default_cap_usd
        self.handlers: dict[str, Handler] = {}
        self.jobs: dict[str, Job] = {}  # every job of every project, by id
        self.contexts: dict[str, JobContext] = {}
        self.tasks: dict[str, asyncio.Task] = {}
        self.file_lock = threading.Lock()
        self.loaded = False
        self.stopping = False

    # registry ------------------------------------------------------------------------------------------------
    def register(self, kind: str, handler: Handler) -> None:
        """Register the async handler for a kind: `async def handler(ctx: JobContext, params: dict) -> dict|None`."""
        self.handlers[kind] = handler

    # storage --------------------------------------------------------------------------------------------------
    def _dir(self, project: str) -> Path:
        return self.root / project

    def _write(self, job: Job) -> None:
        with self.file_lock:
            write_json(self._dir(job.project) / f"{job.id}.json", job.public())

    async def save(self, job: Job) -> None:
        await asyncio.to_thread(self._write, job)
        await self._emit(job.project, "job", {"job": job.public()})

    async def _emit(self, project: str, type_: str, payload: dict) -> None:
        if self.emit is not None:
            try:
                await self.emit(project, type_, payload)
            except Exception:
                log.exception("job event failed")

    def load(self) -> None:
        """Read every job; the ones a restart cut short (queued or running) end failed."""
        self.loaded = True
        if not self.root.is_dir():
            return
        fields = set(Job.__dataclass_fields__)
        for f in sorted(self.root.glob("*/job_*.json")):
            try:
                job = Job(**{k: v for k, v in json.loads(f.read_text()).items() if k in fields})
            except (ValueError, TypeError, OSError):
                log.warning("unreadable job record %s", f)
                continue
            if job.status in ACTIVE:
                job.status, job.error, job.finished = "failed", "server restarted", now_iso()
                self._write(job)
                self._append_line(job, "job failed: server restarted", "error")
            self.jobs[job.id] = job

    def _append_line(self, job: Job, message: str, level: str) -> dict:
        with self.file_lock:
            job.log_lines += 1
            line = {"n": job.log_lines, "t": now_iso(), "level": level, "msg": message[:MAX_LOG_LINE]}
            p = self._dir(job.project) / f"{job.id}.log.jsonl"
            p.parent.mkdir(parents=True, exist_ok=True)
            with p.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(line, ensure_ascii=False) + "\n")
        return line

    async def append_log(self, job: Job, message: str, level: str = "info") -> dict:
        line = await asyncio.to_thread(self._append_line, job, str(message), level)
        await asyncio.to_thread(self._write, job)  # log_lines
        await self._emit(job.project, "job_log", {"job_id": job.id, "line": line})
        return line

    def read_log(self, project: str, job_id: str, after: int = 0, tail: int = 200) -> dict:
        """Lines with n > after (all of them from `after`), else the last `tail` lines."""
        job = self.get(project, job_id)
        p = self._dir(project) / f"{job.id}.log.jsonl"
        lines: list[dict] = []
        with contextlib.suppress(FileNotFoundError), p.open(encoding="utf-8") as fh:
            for raw in fh:
                with contextlib.suppress(ValueError):
                    line = json.loads(raw)
                    if line.get("n", 0) > after:
                        lines.append(line)
        lines = lines[-max(1, min(tail, 5000)) :] if after <= 0 else lines[:5000]
        return {"job_id": job.id, "status": job.status, "lines": lines, "last": job.log_lines}

    # queries --------------------------------------------------------------------------------------------------
    def get(self, project: str, job_id: str) -> Job:
        job = self.jobs.get(job_id) if JOB_ID.match(job_id or "") else None
        if job is None or job.project != project:
            raise JobError(404, "no such job")
        return job

    def list(self, project: str, status: str | None = None, limit: int = 50) -> list[dict]:
        items = [j for j in self.jobs.values() if j.project == project and (status is None or j.status == status)]
        items.sort(key=lambda j: (j.created, j.id), reverse=True)
        return [j.public() for j in items[: max(1, min(limit, 500))]]

    # lifecycle ------------------------------------------------------------------------------------------------
    async def submit(self, project: str, kind: str, title: str, params: dict | None = None,
                     chat_id: str | None = None, cost_cap_usd: float | None = None) -> Job:  # fmt: skip
        if kind not in self.handlers:
            raise JobError(400, f"unknown job kind {kind!r}")
        job = Job(
            id=f"job_{int(time.time() * 1000):012x}{secrets.token_hex(3)}", project=project, kind=kind,
            title=(title or kind).strip()[:200], chat_id=chat_id, params=dict(params or {}),
            cost_cap_usd=self.default_cap_usd if cost_cap_usd is None else float(cost_cap_usd),
        )  # fmt: skip
        self.jobs[job.id] = job
        await self.save(job)
        await self.append_log(job, f"queued: {job.title}")
        self._pump(project)
        return job

    async def cancel(self, project: str, job_id: str) -> Job:
        job = self.get(project, job_id)
        if job.status == "queued":
            job.status, job.finished = "cancelled", now_iso()
            await self.save(job)
            await self.append_log(job, "cancelled before it started")
        elif job.status == "running":
            ctx = self.contexts.get(job.id)
            if ctx is not None:
                ctx.cancel_requested = True
            t = self.tasks.get(job.id)
            if t is not None and not t.done():
                t.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await asyncio.wait_for(asyncio.shield(t), 30)
        return job

    def _pump(self, project: str) -> None:
        if self.stopping:
            return
        running = sum(1 for j in self.jobs.values() if j.project == project and j.status == "running")
        queued = sorted((j for j in self.jobs.values() if j.project == project and j.status == "queued"),
                        key=lambda j: (j.created, j.id))  # fmt: skip
        for job in queued[: max(0, self.per_project - running)]:
            job.status = "running"  # claimed now, so a second pump doesn't start it twice
            self.tasks[job.id] = asyncio.create_task(self._run(job))

    async def _run(self, job: Job) -> None:
        ctx = JobContext(job, self, self.state)
        self.contexts[job.id] = ctx
        job.started = now_iso()
        try:
            await self.save(job)
            await self.append_log(job, "started")
            out = await self.handlers[job.kind](ctx, dict(job.params))
            if isinstance(out, dict):
                job.result.update(out)
            job.status = "done"
        except (asyncio.CancelledError, JobCancelled):
            if self.stopping:
                job.status, job.error = "failed", "server restarted"
            else:
                job.status, job.error = "cancelled", None
        except CostCapExceeded as e:
            job.status, job.error = "failed", str(e)
        except Exception as e:
            log.exception("job %s failed", job.id)
            job.status, job.error = "failed", f"{type(e).__name__}: {e}"[:2000]
        finally:
            job.finished = now_iso()
            job.progress = None
            self.contexts.pop(job.id, None)
            self.tasks.pop(job.id, None)
            end = {"done": "done", "cancelled": "cancelled"}.get(job.status, f"failed: {job.error}")
            # shielded: a cancelled job still records how it ended
            await asyncio.shield(self._finish(job, end))
            self._pump(job.project)

    async def _finish(self, job: Job, end: str) -> None:
        await self.append_log(job, end, "error" if job.status == "failed" else "info")
        await self.save(job)

    async def shutdown(self) -> None:
        self.stopping = True
        for t in list(self.tasks.values()):
            t.cancel()
        with contextlib.suppress(Exception):
            await asyncio.gather(*self.tasks.values(), return_exceptions=True)
