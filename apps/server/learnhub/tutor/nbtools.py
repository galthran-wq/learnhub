"""The tutor's notebook and background-job tools (contract 13 §Stage 2).

Kept apart from tools.py: `start_notebook` (a `notebook_build` job, nbbuild.py), `list_jobs`, `job_status`,
`cancel_job`, `read_notebook`, `view_notebook_output` (a cell's figures, to the vision model) and `edit_notebook`
(targeted cell edits or a whole file, written in the chat turn and pushed to an open editor at once).

No `from __future__ import annotations` here: pydantic-ai reads the signatures to build the tool schemas.
"""

import contextlib
import json
from typing import Literal

from pydantic import BaseModel, Field
from pydantic_ai import BinaryContent, RunContext, Tool, ToolReturn

from .. import nbcells
from ..jobs import JobError
from ..notebooks import SHADOWING, NotebookError, notebook_path, notebook_title
from ..util import slugify
from . import nbcommon
from .tools import Deps, Out, ToolFailure, fence, tool

CONTEXT_MESSAGES = 10  # recent chat messages handed to a build
CONTEXT_CHARS = 12_000


def _slug(path: str) -> str:
    try:
        return nbcommon.slug_of(path)
    except ValueError as e:
        raise ToolFailure(str(e)) from e


def _new_slug(d: Deps, title: str) -> str:
    """A free notebook name from the title: not a file, not the target of a running build, not a package name."""
    base = slugify(title, "notebook").replace("-", "_")[:56]
    if base in SHADOWING:
        base += "_notebook"
    taken = {str((j.params or {}).get("notebook")) for j in d.tutor.st.jobs.jobs.values()
             if j.project == d.project and j.kind == "notebook_build"
             and j.status in ("queued", "running")}  # fmt: skip
    slug, n = base, 2
    while d.ws.read(notebook_path(slug)) is not None or slug in taken or notebook_path(slug) in d.turn.paths:
        slug, n = f"{base}_{n}", n + 1
    return slug


def _chat_context(d: Deps) -> str:
    """The chat for a build: the latest compaction summary and the recent messages (clipped)."""
    parts = []
    summ = d.chat.latest("summary")
    if summ and summ.get("text"):
        parts.append("Summary of the earlier chat:\n" + summ["text"][:4000])
    lines = []
    for m in d.chat.messages[-CONTEXT_MESSAGES:]:
        t = " ".join((m.get("text") or "").split())
        if t:
            lines.append(f"{m.get('role', '?').upper()}: {t[:2000]}")
    if lines:
        parts.append("Recent messages:\n" + "\n".join(lines))
    return "\n\n".join(parts)[-CONTEXT_CHARS:]


@tool
async def start_notebook(
    ctx: RunContext[Deps],
    goal: str,
    title: str,
    notebook: str | None = None,
    context: str | None = None,
    gpu: str | None = None,
) -> dict:
    """Start a background job that builds a marimo notebook (or reworks an existing one): an AI writes it, runs it,
    looks at its outputs and fixes it until it runs cleanly, without the learner waiting. A job card appears in your
    answer and updates as it runs; you are told when it ends. Use it for a new notebook or a big change (several
    cells, a new analysis); small changes go through `edit_notebook` now.

    Args:
        goal: what the notebook must show or do, concretely (data, methods, plots, what to compare)
        title: the notebook's title (also gives its file name)
        notebook: an existing notebook to rework (e.g. "notebooks/pagerank.py"); omit for a new one
        context: what the builder should know beyond the chat (book passages, formulas, the learner's level,
            file paths of relevant notes or sources)
        gpu: train on a rented GPU (RunPod): "any", or a GPU name ("RTX A4000"). Only for training that is too slow
            on a CPU (a neural network over thousands of examples, several minutes of CPU); it costs money (about
            $0.2-0.3 an hour, capped at $3 per build). The notebook then trains once on the GPU and saves its weights
            and metrics, and opens later on CPU showing the results. Omit it for everything else, also for reworks
            that don't retrain.
    """
    d = ctx.deps
    jobs = d.tutor.st.jobs
    if notebook:
        slug = _slug(notebook)
        if d.ws.read(notebook_path(slug)) is None:
            raise ToolFailure(f"no notebook {notebook_path(slug)}; omit `notebook` to build a new one")
    else:
        slug = _new_slug(d, title)
    ctx_text = _chat_context(d)
    if context:
        ctx_text = f"{ctx_text}\n\nFrom the tutor:\n{context[:8000]}"
    params = {"notebook": slug, "path": notebook_path(slug), "title": " ".join(title.split())[:200],
              "goal": goal[:4000], "context": ctx_text, "model": d.model_id or d.chat.model,
              "rework": bool(notebook)}  # fmt: skip
    if gpu and str(gpu).strip().lower() not in ("none", "false", "no", "cpu"):
        reason = d.tutor.st.gpu.disabled_reason()
        if reason:
            raise ToolFailure(f"no GPU: {reason}; build it for the CPU (omit gpu) or tell the learner")
        params["gpu"] = str(gpu).strip()[:80]
    try:
        job = await jobs.submit(d.project, "notebook_build", f"Build notebook: {params['title']}"[:200], params,
                                chat_id=d.chat.id)  # fmt: skip
    except JobError as e:
        raise ToolFailure(e.message) from e
    card = nbcommon.job_card(job)
    out = {"job_id": job.id, "status": job.status, "notebook": notebook_path(slug), "link": nbcommon.link(slug),
           "cost_cap_usd": job.cost_cap_usd, **({"gpu": params["gpu"]} if "gpu" in params else {}),
           "note": "the learner sees its job card in your answer; don't wait for it: say what it will build "
                   "and end"}  # fmt: skip
    return Out(out, f"{job.id}: {params['title']}"[:120], record={"card": card})


def _brief(j: dict) -> dict:
    out = {k: j.get(k) for k in ("id", "kind", "title", "status", "progress", "cost_usd", "created", "finished")}
    if j.get("error"):
        out["error"] = j["error"]
    r = j.get("result") or {}
    if r.get("notebook"):
        out["notebook"] = r["notebook"]
    if "ok" in r:
        out["ok"] = r["ok"]
    return out


@tool
async def list_jobs(ctx: RunContext[Deps], status: str | None = None) -> dict:
    """The project's background jobs, newest first (notebook builds, notebook runs).

    Args:
        status: only these: queued, running, done, failed or cancelled
    """
    d = ctx.deps
    items = d.tutor.st.jobs.list(d.project, status, 15)
    return Out({"jobs": [_brief(j) for j in items]}, f"{len(items)} jobs")


@tool
async def job_status(ctx: RunContext[Deps], job_id: str) -> dict:
    """A background job: status, progress, cost so far, result, and the last lines of its log.

    Args:
        job_id: the id (job_…)
    """
    d = ctx.deps
    jobs = d.tutor.st.jobs
    try:
        job = jobs.get(d.project, job_id)
    except JobError as e:
        raise ToolFailure(e.message) from e
    log = jobs.read_log(d.project, job.id, tail=15)
    j = job.public()
    out = {**_brief(j), "cost_cap_usd": j["cost_cap_usd"], "result": j.get("result") or {},
           "log": [f"{x['level']}: {x['msg'][:400]}" for x in log["lines"]]}  # fmt: skip
    return Out(out, f"{job.status}" + (f" · {job.progress}" if job.progress else ""))


@tool
async def cancel_job(ctx: RunContext[Deps], job_id: str) -> dict:
    """Stop a background job (what it wrote so far is kept).

    Args:
        job_id: the id (job_…)
    """
    d = ctx.deps
    try:
        job = await d.tutor.st.jobs.cancel(d.project, job_id)
    except JobError as e:
        raise ToolFailure(e.message) from e
    return Out({"id": job.id, "status": job.status}, job.status)


async def _pull(d: Deps, slug: str) -> None:
    """Take the open editor's latest edits into the workspace first (no-op without a session)."""
    with contextlib.suppress(Exception):
        await d.tutor.st.notebooks.sync_project(d.project, slug)


def _session_note(d: Deps, slug: str) -> str | None:
    if d.tutor.st.notebooks.find(d.project, slug) is not None:
        return "the learner has this notebook open in the editor"
    return None


async def _run(d: Deps, slug: str) -> dict:
    """A headless run of the workspace's version, its outputs kept in this turn and pushed to an open editor."""
    nb = d.tutor.st.notebooks
    try:
        run = await nb.run(d.project, slug)
    except NotebookError as e:
        raise ToolFailure(f"could not run it: {e.message}") from e
    await nb.write_run(d.turn, run)
    out: dict = {"ok": bool(run["ok"]) and not nbcommon.errors_of(run["cells"])}
    if run["timed_out"]:
        out["timed_out"] = True
    if run["killed"]:
        out["killed"] = run["killed"]
    return out


@tool
async def read_notebook(ctx: RunContext[Deps], path: str, run: bool = False) -> dict:
    """Read a marimo notebook: each cell's number, code, status (ok, error, not run, stale: the code changed since
    its outputs), text outputs, errors with tracebacks, console output, and how many figures it drew (look at them
    with `view_notebook_output`).

    Args:
        path: e.g. "notebooks/pagerank.py"
        run: run it first (headless, takes seconds to a few minutes), for fresh outputs
    """
    d = ctx.deps
    slug = _slug(path)
    await _pull(d, slug)
    ran = await _run(d, slug) if run else None
    try:
        src, cells, matched, outs = nbcommon.stored(d.ws, slug)
    except nbcells.NotebookFormatError as e:
        got = d.ws.read(notebook_path(slug))
        body = got[0].decode("utf-8", "replace")[:30_000] if got else ""
        return Out({"path": notebook_path(slug), "error": str(e), "source": fence(body, kind="notebook")}, "unparsable")
    title = notebook_title(src, slug)
    cells_out = [nbcommon.describe_cell(c, o, s) for c, (o, s) in zip(cells, matched, strict=True)]
    res: dict = {"path": notebook_path(slug), "title": title, "link": nbcommon.link(slug),
                 "outputs_from": (outs or {}).get("updated"),
                 "cells": fence(_json(cells_out), kind="notebook", path=notebook_path(slug))}  # fmt: skip
    if ran is not None:
        res["run"] = ran
    if note := _session_note(d, slug):
        res["editor"] = note
    errs = sum(1 for c in cells_out if c.get("errors"))
    return Out(res, f"{notebook_path(slug)}: {len(cells)} cells" + (f", {errs} with errors" if errs else ""))


def _json(v) -> str:
    return json.dumps(v, ensure_ascii=False, indent=1)


@tool
async def view_notebook_output(ctx: RunContext[Deps], path: str, cell: int):
    """Look at the figures (plots, images) a notebook cell drew in its last run, as images.

    Args:
        path: e.g. "notebooks/pagerank.py"
        cell: the cell's number, as `read_notebook` shows it
    """
    d = ctx.deps
    slug = _slug(path)
    await _pull(d, slug)
    _, cells, matched, outs = nbcommon.stored(d.ws, slug)
    if outs is None:
        raise ToolFailure("the notebook has no stored outputs: run it (read_notebook with run=true)")
    if not 0 <= cell < len(cells):
        raise ToolFailure(f"no cell {cell} (cells 0-{len(cells) - 1})")
    out, stale = matched[cell]
    imgs = nbcommon.cell_images(out)
    if not imgs:
        kinds = sorted({o["kind"] for o in (out or {}).get("outputs") or []})
        raise ToolFailure(f"cell {cell} has no figure in its stored outputs (outputs: {', '.join(kinds) or 'none'})")
    meta = {"path": notebook_path(slug), "cell": cell, "figures": len(imgs), "outputs_from": outs.get("updated")}
    if stale:
        meta["stale"] = "the cell's code changed since this run"
    summary = f"looked at cell {cell} of {slug}"
    if not d.tutor.sees_images(d.model_id):
        descs = []
        for png, mime in imgs[:4]:
            entry = {"project": d.project, "chat": d.chat.id, "turn": d.turn_id}
            text, _ = await nbcommon.describe_figure(d.tutor, png, mime, cells[cell].code, entry)
            descs.append(text)
        return Out({**meta, "descriptions": descs, "described_by": d.tutor.s.tutor_vision_model}, summary)
    content: list = []
    for i, (png, mime) in enumerate(imgs[:4], 1):
        content += [f"Cell {cell}, figure {i} of {len(imgs)}:", BinaryContent(data=png, media_type=mime)]
        d.images += 1
    return Out(ToolReturn(return_value=meta, content=content), summary)


class NotebookEdit(BaseModel):
    op: Literal["replace", "insert_after", "delete"]
    cell: int = Field(description="the cell's number before these edits (insert_after: -1 = at the top)")
    code: str | None = Field(default=None, description="the cell's code: its body only, as typed in the editor "
                                                       "(no @app.cell / def / return around it)")  # fmt: skip


@tool
async def edit_notebook(
    ctx: RunContext[Deps],
    path: str,
    edits: list[NotebookEdit] | None = None,
    source: str | None = None,
    run: bool = True,
) -> dict:
    """Change a marimo notebook now, in this turn: replace a cell's code, insert a cell after one, delete one, or
    write the whole file. An open editor reloads it at once. Then it runs headless (unless run=false) so you see the
    result. For a big change or a new notebook use `start_notebook` instead.

    Args:
        path: e.g. "notebooks/pagerank.py"
        edits: [{op: replace|insert_after|delete, cell, code?}], cell numbers as `read_notebook` shows them
        source: the whole file instead (marimo's format), for changes too big for edits
        run: run it after the change and report the cells' status (default true)
    """
    d = ctx.deps
    slug = _slug(path)
    nbpath = notebook_path(slug)
    if (edits is None) == (source is None):
        raise ToolFailure("pass either `edits` or `source`")
    await _pull(d, slug)
    got = d.ws.read(nbpath)
    if got is None:
        raise ToolFailure(f"no notebook {nbpath}; `start_notebook` builds a new one")
    old = got[0].decode("utf-8", "replace")
    try:
        if source is not None:
            nbcells.check_notebook(source)
            new, notes = source, ["rewrote the file"]
        else:
            new, notes = nbcells.apply_edits(old, [nbcells.CellEditSpec(e.op, e.cell, e.code) for e in edits or []])
    except nbcells.NotebookFormatError as e:
        raise ToolFailure(str(e)) from e
    if new == old:
        return Out({"path": nbpath, "changed": False}, "no change")
    await d.turn.put(nbpath, new.encode())
    synced = await d.tutor.st.notebooks.sync_project(d.project, slug)
    conflict = next((c for r in synced for c in r.get("conflicts") or [] if c.get("path") == nbpath), None)
    card = {"type": "notebook", "path": nbpath, "link": nbcommon.link(slug), "edits": notes}
    if conflict is not None:
        # the learner's editor changed the notebook at the same moment: their version is the one kept
        d.turn.paths.discard(nbpath)
        card["applied"] = False
        res = {"path": nbpath, "applied": False, "conflict": conflict["message"], "not_applied": notes,
               "tell_the_learner": "Their open notebook edits took precedence: say so plainly and list what of your "
                                   "change was not applied; offer to apply it again on top of their version "
                                   "(read_notebook first). Don't retry silently."}  # fmt: skip
        return Out(res, "not applied: the open editor's edits won", record={"card": card})
    card["applied"] = True
    res = {"path": nbpath, "applied": True, "done": notes, "link": nbcommon.link(slug)}
    if note := _session_note(d, slug):
        res["editor"] = note + ": it reloaded the file; changed cells show as stale there until they run"
    if run:
        res["run"] = await _run(d, slug)
        await d.tutor.st.notebooks.sync_project(d.project, slug)
        src, cells, matched, _ = nbcommon.stored(d.ws, slug)
        failing = [nbcommon.describe_cell(c, o, s, code_clip=200) for c, (o, s) in zip(cells, matched, strict=True)
                   if o and o.get("errors")]  # fmt: skip
        res["cells"] = len(cells)
        if failing:
            res["failing"] = fence(_json(failing), kind="notebook", path=nbpath)
        figs = [c.index for c, (o, _) in zip(cells, matched, strict=True) if nbcommon.cell_images(o)]
        if figs:
            res["cells_with_figures"] = figs
        card["ok"] = res["run"]["ok"]
    return Out(res, f"{nbpath}: {', '.join(notes)}"[:120], f"notebook {slug}", record={"card": card})


NB = [start_notebook, list_jobs, job_status, cancel_job, read_notebook, view_notebook_output, edit_notebook]
NOTEBOOK_TOOLS = [Tool(f, takes_ctx=True) for f in NB]
