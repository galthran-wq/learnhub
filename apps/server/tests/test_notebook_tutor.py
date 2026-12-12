"""Notebooks in the tutor (contract 13 §Stage 2): the `notebook_build` job (models scripted with FunctionModel, the
sandbox's headless run faked), the tutor's notebook and job tools, job cards and the notes about finished jobs,
editor conflicts, the open notebook in the context, and the cell editing underneath (checked against marimo)."""

import asyncio
import base64
import io
import json
import shutil
import subprocess
import sys
import threading
import time

import pytest
from PIL import Image
from pydantic_ai.messages import BinaryContent, ModelRequest, ModelResponse, TextPart, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from test_notebooks import FakeRunner
from tutor_util import Device, Script, done, tool_events, tool_returns, use_model, user_texts

from learnhub import nbcells
from learnhub.notebooks import TEMPLATE, parse_session, session_json_path
from learnhub.tutor import nbbuild


def png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), (200, 30, 30)).save(buf, "PNG")
    return buf.getvalue()


PNG = png_bytes()

NOTEBOOK = '''import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium", app_title="Centrality")


@app.cell
def _():
    import marimo as mo
    return (mo,)


@app.cell
def _(mo):
    mo.md(r"""
    # Centrality
    """)
    return


@app.cell
def _():
    scores = [3, 1, 2]
    return (scores,)


@app.cell
def _(scores):
    import matplotlib.pyplot as plt
    _fig, _ax = plt.subplots()
    _ax.bar(range(3), scores)
    _fig
    return


if __name__ == "__main__":
    app.run()
'''

BROKEN = NOTEBOOK.replace("scores = [3, 1, 2]", "scores = [3, 1, 2]\n    1 / 0")


def fake_run(st, calls: list | None = None):
    """notebooks.run without a sandbox: `1 / 0` fails its cell (later cells: "Ancestor raised"), a cell using plt
    draws a PNG, others print ok. Session json as marimo writes it, code hashes from the file."""

    async def run(project, slug, timeout=None):
        src = st.workspace(project).read(f"notebooks/{slug}.py")[0].decode()
        if calls is not None:
            calls.append(src)
        doc = {"version": "1", "metadata": {"marimo_version": "0.26.1"}, "cells": []}
        failed = False
        for c in nbcells.parse(src):
            if failed:
                outs = [{"type": "error", "ename": "Ancestor raised", "evalue": "An ancestor raised", "traceback": []}]
            elif "1 / 0" in c.code:
                failed = True
                outs = [{"type": "error", "ename": "ZeroDivisionError", "evalue": "division by zero",
                         "traceback": ["<pre>Traceback: 1 / 0</pre>"]}]  # fmt: skip
            elif "plt" in c.code:
                outs = [
                    {"type": "data", "data": {"image/png": "data:image/png;base64," + base64.b64encode(PNG).decode()}}
                ]
            else:
                outs = [{"type": "data", "data": {"text/plain": f"ok {c.index}"}}]
            doc["cells"].append({"id": f"c{c.index}", "code_hash": c.code_hash, "outputs": outs, "console": []})
        data = json.dumps(doc).encode()
        return {"exit_code": 1 if failed else 0, "ok": not failed, "timed_out": False, "killed": None, "output": "",
                "files": {session_json_path(slug): data}, "deleted": [], "skipped": [], "session": doc,
                "cells": parse_session(doc)}  # fmt: skip

    return run


def put_file(client, project, path, data):
    data = data.encode() if isinstance(data, str) else data
    cur = client.get(f"/api/p/{project}/file/{path}")
    headers = {"If-Match": cur.headers["etag"]} if cur.status_code == 200 else {"If-None-Match": "*"}
    r = client.put(f"/api/p/{project}/file/{path}", content=data, headers=headers)
    assert r.status_code in (200, 201), r.text


def wait_job(client, project, job_id, statuses=("done", "failed", "cancelled"), timeout=10.0):
    end = time.time() + timeout
    while time.time() < end:
        j = client.get(f"/api/p/{project}/jobs/{job_id}").json()
        if j["status"] in statuses:
            return j
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} is still {j['status']}")


def job_log(client, project, job_id) -> list[str]:
    return [x["msg"] for x in client.get(f"/api/p/{project}/jobs/{job_id}/log").json()["lines"]]


def ledger(client) -> list[dict]:
    p = client.app.state.lh.s.data_dir / "costs.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


class BuildScript:
    """A FunctionModel `function` for the build agent: steps are lists of (tool, args) or a final text; every
    request's messages are kept."""

    def __init__(self, *steps, gate: threading.Event | None = None, block_at: int | None = None):
        self.steps, self.seen = list(steps), []
        self.gate, self.block_at = gate, block_at

    async def __call__(self, messages, info: AgentInfo) -> ModelResponse:
        self.seen.append(messages)
        if self.block_at is not None and len(self.seen) == self.block_at:
            while not self.gate.is_set():
                await asyncio.sleep(0.01)
        step = self.steps.pop(0) if self.steps else "Done."
        if isinstance(step, str):
            return ModelResponse(parts=[TextPart(step)])
        return ModelResponse(parts=[ToolCallPart(n, json.dumps(a), tool_call_id=f"t{len(self.seen)}_{i}")
                                    for i, (n, a) in enumerate(step)])  # fmt: skip


def images_in(messages) -> list[BinaryContent]:
    out = []
    for m in messages:
        if isinstance(m, ModelRequest):
            for p in m.parts:
                if isinstance(getattr(p, "content", None), list):
                    out += [c for c in p.content if isinstance(c, BinaryContent)]
    return out


def returns_of(messages, name) -> list:
    return [p.content for m in messages if isinstance(m, ModelRequest) for p in m.parts
            if isinstance(p, ToolReturnPart) and p.tool_name == name]  # fmt: skip


def submit_build(client, project, **params):
    body = {
        "kind": "notebook_build",
        "title": "Build notebook: centrality",
        "params": {"notebook": "centrality", "title": "Centrality", "goal": "compare centralities", **params},
    }
    r = client.post(f"/api/p/{project}/jobs", json=body)
    assert r.status_code == 201, r.text
    return r.json()


# ------------------------------------------------------------------------------------------------ the build job
def test_build_writes_runs_sees_the_error_and_fixes_it(client, project):
    st = client.app.state.lh
    runs: list[str] = []
    st.notebooks.run = fake_run(st, runs)
    script = BuildScript(
        [("write_notebook", {"source": BROKEN})],
        [("run_notebook", {})],
        [("edit_cells", {"edits": [{"op": "replace", "cell": 2, "code": "scores = [3, 1, 2]"}]})],
        [("run_notebook", {})],
        "The notebook compares three scores in a bar chart.",
    )
    st.tutor.model_override = FunctionModel(function=script)
    put_file(client, project, "PROJECT.md", b"# Graph learning\nGNNs for molecules.\n")
    job = submit_build(client, project, context="LEARNER: compare pagerank and eigenvector centrality")
    j = wait_job(client, project, job["id"])
    assert j["status"] == "done", j
    r = j["result"]
    assert r["ok"] is True and r["runs"] == 2 and r["errors"] == []
    assert r["notebook"] == "notebooks/centrality.py" and r["link"] == "lh://notebook/notebooks/centrality.py"
    assert r["paths"] == ["notebooks/centrality.py", session_json_path("centrality")]
    assert "bar chart" in r["summary"]
    # the first run saw the failing cell, the second the fixed file
    assert "1 / 0" in runs[0] and "1 / 0" not in runs[1]
    first = returns_of(script.seen[2], "run_notebook")[0]
    assert first["ok"] is False and first["cells"][2]["errors"][0]["name"] == "ZeroDivisionError"
    assert first["cells"][3]["errors"][0]["name"] == "Ancestor raised"
    # the fixed run's figure went to the model as an image
    assert images_in(script.seen[4]) and images_in(script.seen[4])[-1].data == PNG
    # the prompt carried the goal, the chat context and PROJECT.md (as data)
    prompt = script.seen[0][0].parts[-1].content
    assert "compare centralities" in prompt and "pagerank and eigenvector" in prompt and "GNNs for molecules" in prompt
    # one commit with the notebook and its outputs
    src = client.get(f"/api/p/{project}/file/notebooks/centrality.py").text
    assert "1 / 0" not in src and "scores = [3, 1, 2]" in src
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert commits[0]["message"] == "ai: notebook centrality"
    assert set(commits[0]["files"]) == {"notebooks/centrality.py", session_json_path("centrality")}
    out = client.get(f"/api/p/{project}/notebooks/centrality/outputs").json()
    assert [c["status"] for c in out["cells"]] == ["ok", "ok", "ok", "ok"]
    # the log tells the story
    lines = job_log(client, project, job["id"])
    assert any(x.startswith("writing the notebook (4 cells)") for x in lines)
    assert any(x.startswith("error in cell 2: ZeroDivisionError") for x in lines)
    assert not any("cell 3: Ancestor" in x for x in lines)  # the root cause only
    assert "replaced cell 2 (of 4)" in lines and "ran cleanly" in lines and lines[-1] == "done"
    # every model response is in the ledger and on the job
    entries = [e for e in ledger(client) if e.get("job") == job["id"]]
    assert len(entries) == 5 and {e["kind"] for e in entries} == {"job"}
    assert j["cost_usd"] == pytest.approx(sum(e["cost"] for e in entries), abs=1e-5) and j["cost_usd"] > 0


def test_build_stops_at_the_cost_cap_and_keeps_what_it_wrote(client, project, monkeypatch):
    st = client.app.state.lh
    st.notebooks.run = fake_run(st)
    monkeypatch.setattr(nbbuild, "run_cost", lambda *a, **k: (0.4, "estimate"))
    script = BuildScript(
        [("write_notebook", {"source": BROKEN})],
        [("run_notebook", {})],
        [("edit_cells", {"edits": [{"op": "replace", "cell": 2, "code": "scores = [3, 1, 2]"}]})],
    )
    st.tutor.model_override = FunctionModel(function=script)
    r = client.post(f"/api/p/{project}/jobs", json={"kind": "notebook_build", "title": "Build", "cost_cap_usd": 1.0,
                                                   "params": {"notebook": "centrality", "title": "Centrality",
                                                              "goal": "g"}})  # fmt: skip
    j = wait_job(client, project, r.json()["id"])
    assert j["status"] == "failed" and j["error"] == "cost cap reached ($1.20 of $1.00)", j
    # the third response hit the cap before its edit ran: the written (broken) notebook and its outputs are kept
    src = client.get(f"/api/p/{project}/file/notebooks/centrality.py").text
    assert "1 / 0" in src
    assert client.get(f"/api/p/{project}/notebooks/centrality/outputs").status_code == 200
    assert client.get(f"/api/p/{project}/history").json()["commits"][0]["message"] == "ai: notebook centrality"
    assert len([e for e in ledger(client) if e.get("job") == j["id"]]) == 3
    assert "stopped at the cost cap; keeping what is written" in job_log(client, project, j["id"])


def test_build_cancel_keeps_the_written_notebook(client, project):
    st = client.app.state.lh
    st.notebooks.run = fake_run(st)
    gate = threading.Event()
    script = BuildScript([("write_notebook", {"source": NOTEBOOK})], "never", gate=gate, block_at=2)
    st.tutor.model_override = FunctionModel(function=script)
    job = submit_build(client, project)
    end = time.time() + 5
    while len(script.seen) < 2 and time.time() < end:
        time.sleep(0.02)
    j = client.post(f"/api/p/{project}/jobs/{job['id']}/cancel").json()
    assert j["status"] == "cancelled"
    assert client.get(f"/api/p/{project}/file/notebooks/centrality.py").text == NOTEBOOK
    assert client.get(f"/api/p/{project}/history").json()["commits"][0]["message"] == "ai: notebook centrality"
    gate.set()


def test_build_reworks_an_existing_notebook_and_reruns_after_a_last_edit(client, project):
    st = client.app.state.lh
    runs: list[str] = []
    st.notebooks.run = fake_run(st, runs)
    put_file(client, project, "notebooks/centrality.py", NOTEBOOK.encode())
    script = BuildScript(
        [("edit_cells", {"edits": [{"op": "insert_after", "cell": 3, "code": "total = sum(scores)\ntotal"}]})],
        "Added the total.",
    )
    st.tutor.model_override = FunctionModel(function=script)
    job = submit_build(client, project, rework=True)
    j = wait_job(client, project, job["id"])
    assert j["status"] == "done" and j["result"]["ok"] is True and j["result"]["runs"] == 1  # run by the job itself
    assert (
        "The notebook exists" in script.seen[0][0].parts[-1].content
        and "app_title=" in script.seen[0][0].parts[-1].content
    )
    src = client.get(f"/api/p/{project}/file/notebooks/centrality.py").text
    assert "def _(scores):\n    total = sum(scores)\n    total\n    return (total,)" in src
    assert runs and "total = sum(scores)" in runs[-1]


# ------------------------------------------------------------------------------------------------ tutor tools
def notebook_with_outputs(client, project, src=NOTEBOOK, slug="centrality"):
    """A notebook in the workspace with the session json of a (fake) run."""
    st = client.app.state.lh
    put_file(client, project, f"notebooks/{slug}.py", src.encode())
    run = asyncio.run(fake_run(st)(project, slug))
    put_file(client, project, f"{session_json_path(slug)}", run["files"][session_json_path(slug)])


def test_start_notebook_card_job_note_and_card_refresh(client, project):
    st = client.app.state.lh
    gate = threading.Event()

    async def fake_build(ctx, params):  # the build itself is tested above
        while not gate.is_set():
            await asyncio.sleep(0.01)
        await ctx.add_cost(0.07)
        return {"notebook": params["path"], "paths": [params["path"]], "ok": True, "summary": "Bars of two scores."}

    st.jobs.register("notebook_build", fake_build)
    script = Script(
        [
            (
                "start_notebook",
                {
                    "goal": "PageRank vs eigenvector centrality on the karate club",
                    "title": "Karate centrality",
                    "context": "the learner reads chapter 2",
                },
            )
        ],
        "Building it in the background.",
        "Ok.",  # second turn
        "Fine.",  # third turn
    )
    use_model(client, script)
    with Device(client, project) as dev:
        _, events = dev.chat("make me a notebook comparing pagerank and eigenvector centrality")
        call = tool_events(events, "start_notebook")[-1]
        card = call["card"]
        assert card["type"] == "job" and card["kind"] == "notebook_build" and card["status"] in ("queued", "running")
        assert card["notebook"] == "notebooks/karate_centrality.py"
        assert card["link"] == "lh://notebook/notebooks/karate_centrality.py"
        chat_id = events[0]["payload"]["chat_id"]
        job = st.jobs.get(project, card["job_id"])
        assert job.chat_id == chat_id and job.params["model"] and "pagerank" in job.params["context"]
        assert "the learner reads chapter 2" in job.params["context"]
        ret = tool_returns(script.seen[1][0])["start_notebook"][0]
        assert ret["job_id"] == job.id and ret["link"] == card["link"]
        # the stored record has the card; GET shows it as the job is now
        gate.set()
        j = wait_job(client, project, job.id)
        assert j["status"] == "done"
        got = client.get(f"/api/p/{project}/chats/{chat_id}").json()
        tc = next(t for m in got["messages"] for t in m.get("tools") or [] if t["name"] == "start_notebook")
        assert tc["card"]["status"] == "done" and tc["card"]["ok"] is True and tc["card"]["cost_usd"] == 0.07
        # the next message tells the tutor, once
        dev.chat("is it ready?", chat_id=chat_id)
        prompt = user_texts(script.seen[2][0])[-1]
        assert f"Background job {job.id}" in prompt and "ended done" in prompt and "runs cleanly" in prompt
        assert "Bars of two scores." in prompt and "lh://notebook/notebooks/karate_centrality.py" in prompt
        dev.chat("thanks", chat_id=chat_id)
        assert f"Background job {job.id}" not in user_texts(script.seen[3][0])[-1]
        assert any(f"Background job {job.id}" in t for t in user_texts(script.seen[3][0])[:-1])  # in the history
    raw = client.get(f"/api/p/{project}/file/chats/{chat_id}.jsonl").text
    lines = [json.loads(x) for x in raw.splitlines()]
    noted = [m for m in lines if m.get("job_notes")]
    assert len(noted) == 1 and noted[0]["text"] == "is it ready?"
    stored = next(t for m in lines for t in m.get("tools") or [] if t["name"] == "start_notebook")
    assert stored["card"]["status"] == "done"  # refreshed when the next turn saved the chat


def test_job_tools(client, project):
    st = client.app.state.lh
    gate = threading.Event()

    async def slow(ctx, params):
        await ctx.log("step one")
        await ctx.set_progress("half way")
        while not gate.is_set():
            await asyncio.sleep(0.01)
        return {}

    st.jobs.register("notebook_build", slow)
    job = submit_build(client, project)
    time.sleep(0.1)
    script = Script(
        [("list_jobs", {})],
        [("job_status", {"job_id": job["id"]})],
        [("cancel_job", {"job_id": job["id"]})],
        [("job_status", {"job_id": "job_00000000ffff"})],
        "Done.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("what's running?")
    listed = tool_returns(script.seen[1][0])["list_jobs"][0]["jobs"]
    assert listed[0]["id"] == job["id"] and listed[0]["status"] == "running" and listed[0]["progress"] == "half way"
    status = tool_returns(script.seen[2][0])["job_status"][0]
    assert status["status"] == "running" and "info: step one" in status["log"] and status["cost_cap_usd"] == 1.0
    assert tool_returns(script.seen[3][0])["cancel_job"][0]["status"] == "cancelled"
    assert "no such job" in tool_returns(script.seen[4][0])["job_status"][0]["error"]
    gate.set()


def test_read_view_and_edit_notebook(client, project):
    st = client.app.state.lh
    runs: list[str] = []
    st.notebooks.run = fake_run(st, runs)
    notebook_with_outputs(client, project)
    script = Script(
        [("read_notebook", {"path": "notebooks/centrality.py"})],
        [("view_notebook_output", {"path": "centrality", "cell": 3})],
        [("view_notebook_output", {"path": "centrality", "cell": 2})],
        [
            (
                "edit_notebook",
                {
                    "path": "lh://notebook/notebooks/centrality.py",
                    "edits": [
                        {
                            "op": "replace",
                            "cell": 3,
                            "code": "import matplotlib.pyplot as plt\n"
                            "_fig, _ax = plt.subplots()\n_ax.bar(range(3), scores)\n_ax.set_yscale('log')\n_fig",
                        }
                    ],
                },
            )
        ],
        [("read_notebook", {"path": "notebooks/centrality.py"})],
        [("edit_notebook", {"path": "notebooks/centrality.py", "edits": [{"op": "replace", "cell": 9, "code": "x"}]})],
        [("edit_notebook", {"path": "notebooks/centrality.py", "source": "print('not a notebook')"})],
        "Switched the bars to a log scale: [Centrality](lh://notebook/notebooks/centrality.py).",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        _, events = dev.chat("look at the plot and make it log scale")
    read = tool_returns(script.seen[1][0])["read_notebook"][0]
    assert read["title"] == "Centrality" and read["link"] == "lh://notebook/notebooks/centrality.py"
    cells = json.loads(read["cells"].split("\n", 1)[1].rsplit("\n", 1)[0])
    assert [c["status"] for c in cells] == ["ok", "ok", "ok", "ok"] and cells[3]["figures"] == 1
    assert not any(c.get("stale") for c in cells) and cells[2]["output"] == ["ok 2"]
    assert images_in(script.seen[2][0])[-1].data == PNG
    assert tool_returns(script.seen[2][0])["view_notebook_output"][0]["figures"] == 1
    assert "no figure" in tool_returns(script.seen[3][0])["view_notebook_output"][0]["error"]
    edit = tool_returns(script.seen[4][0])["edit_notebook"][0]
    assert edit["applied"] is True and edit["done"] == ["replaced cell 3"] and edit["run"] == {"ok": True}
    assert edit["cells_with_figures"] == [3]
    src = client.get(f"/api/p/{project}/file/notebooks/centrality.py").text
    assert "_ax.set_yscale('log')" in src and "def _(scores):" in src and src.count("@app.cell") == 4
    assert "set_yscale" in runs[-1]
    # after the run, the outputs match the new code: nothing stale
    cells = json.loads(
        tool_returns(script.seen[5][0])["read_notebook"][0]["cells"].split("\n", 1)[1].rsplit("\n", 1)[0]
    )
    assert not any(c.get("stale") for c in cells)
    assert "no cell 9" in tool_returns(script.seen[6][0])["edit_notebook"][0]["error"]
    assert "not a marimo notebook" in tool_returns(script.seen[7][0])["edit_notebook"][0]["error"]
    card = next(e for e in tool_events(events, "edit_notebook") if e["status"] == "done")["card"]
    assert card == {
        "type": "notebook",
        "path": "notebooks/centrality.py",
        "link": "lh://notebook/notebooks/centrality.py",
        "edits": ["replaced cell 3"],
        "applied": True,
        "ok": True,
    }
    ai = [c for c in client.get(f"/api/p/{project}/history").json()["commits"] if c["author"] == "ai"][0]
    assert "notebooks/centrality.py" in ai["files"] and session_json_path("centrality") in ai["files"]
    assert "notebook centrality" in ai["message"]


def test_stale_outputs_are_flagged(client, project):
    notebook_with_outputs(client, project)
    put_file(client, project, "notebooks/centrality.py", NOTEBOOK.replace("scores = [3, 1, 2]", "scores = [5, 1, 2]"))
    script = Script([("read_notebook", {"path": "notebooks/centrality.py"})], "ok")
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("what's in it?")
    cells = json.loads(
        tool_returns(script.seen[1][0])["read_notebook"][0]["cells"].split("\n", 1)[1].rsplit("\n", 1)[0]
    )
    assert [bool(c.get("stale")) for c in cells] == [False, False, True, False]


def test_edit_conflict_with_the_open_editor_is_reported(client, project, monkeypatch):
    st = client.app.state.lh
    st.s.sandbox_token, st.s.sandbox_url = "tok", "http://sandbox:8080"
    st.s.notebook_sync_seconds = 3600
    import httpx

    runner = FakeRunner()
    st.notebooks.runner.client = httpx.AsyncClient(transport=httpx.MockTransport(runner))
    put_file(client, project, "notebooks/centrality.py", NOTEBOOK.encode())
    sid = client.post(f"/api/p/{project}/notebooks/centrality/session", json={"client": "t1"}).json()["session"]
    learner = NOTEBOOK.replace("scores = [3, 1, 2]", "scores = [9, 9, 9]  # mine")
    real_sync = st.notebooks.sync_project
    calls = {"n": 0}

    async def sync_project(project_, slug=None):
        calls["n"] += 1
        if calls["n"] == 2:  # the learner typed between the tutor's pull and its push
            runner.files[sid]["notebooks/centrality.py"] = learner.encode()
        return await real_sync(project_, slug)

    monkeypatch.setattr(st.notebooks, "sync_project", sync_project)
    script = Script(
        [
            (
                "edit_notebook",
                {
                    "path": "notebooks/centrality.py",
                    "edits": [{"op": "replace", "cell": 2, "code": "scores = [1, 2, 3]"}],
                },
            )
        ],
        "Your open edits took precedence; my change to cell 2 was not applied.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        _, events = dev.chat("sort the scores")
    res = tool_returns(script.seen[1][0])["edit_notebook"][0]
    assert res["applied"] is False and res["not_applied"] == ["replaced cell 2"]
    assert "editor's version was kept" in res["conflict"] and "took precedence" in res["tell_the_learner"]
    assert "run" not in res
    assert client.get(f"/api/p/{project}/file/notebooks/centrality.py").text == learner
    card = next(e for e in tool_events(events, "edit_notebook") if e["status"] == "done")["card"]
    assert card["applied"] is False
    assert "took precedence" in done(events)["text"]
    # the learner's version is not labelled as the tutor's
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert not any(c["author"] == "ai" and "notebooks/centrality.py" in c["files"] for c in commits)


def test_open_notebook_in_the_context_and_the_notebook_list(client, project):
    notebook_with_outputs(client, project)
    script = Script("It draws the bars.")
    use_model(client, script)
    with Device(client, project, view={"notebook": {"path": "notebooks/centrality.py", "cell": 3}}) as dev:
        dev.chat("what does this cell do?")
    prompt = user_texts(script.seen[0][0])[-1]
    assert 'The learner has the notebook notebooks/centrality.py ("Centrality", 4 cells' in prompt
    assert "They are in cell 3" in prompt and "_ax.bar(range(3), scores)" in prompt and '"figures": 1' in prompt
    system = script.seen[0][1].instructions or ""
    assert "## Notebooks in this project (marimo)\n- notebooks/centrality.py: Centrality" in system
    assert "edit_notebook" in system and "start_notebook" in system
    # a marimo cell id works too
    script2 = Script("ok")
    use_model(client, script2)
    with Device(client, project, view={"notebook": {"path": "centrality", "cell": "c2"}}) as dev:
        dev.chat("and this?")
    assert "They are in cell 2" in user_texts(script2.seen[0][0])[-1]
    # the web app's form: chat_send carries `notebook: {path}` (no cell); used when the view state has no notebook
    script3 = Script("ok")
    use_model(client, script3)
    with Device(client, project, view={"source": None, "page": None, "visible_pages": []}) as dev:
        dev.chat("what is in it?", notebook={"path": "notebooks/centrality.py"})
    prompt = user_texts(script3.seen[0][0])[-1]
    assert 'The learner has the notebook notebooks/centrality.py ("Centrality", 4 cells' in prompt
    assert "They are in cell" not in prompt


# ------------------------------------------------------------------------------------------------ cells
def test_cell_parsing_and_edits_match_marimo(tmp_path):
    """Code hashes as marimo computes them, and edited files that marimo still runs."""
    src = TEMPLATE.format(title="T", md_title="T").replace(
        "if __name__",
        "@app.cell\ndef _():\n    # a comment\n    x = 41\n    y = x + 1\n    return (y,)\n\n\n"
        "@app.cell(hide_code=True)\ndef _(y):\n    print(y)\n    y * 2\n    return\n\n\nif __name__",
    )
    cells = nbcells.parse(src)
    assert [c.code for c in cells][2:] == ["# a comment\nx = 41\ny = x + 1", "print(y)\ny * 2"]
    assert cells[3].hidden and cells[1].code.startswith('mo.md(r"""\n# T')
    new, notes = nbcells.apply_edits(src, [
        nbcells.CellEditSpec("replace", 2, "x = 1\ny = x + 2\n_z = 3"),
        nbcells.CellEditSpec("insert_after", 3, "w = y * 3\nw"),
        nbcells.CellEditSpec("insert_after", -1, "import math"),
        nbcells.CellEditSpec("delete", 1),
    ])  # fmt: skip
    assert notes == ["inserted a cell at the top", "deleted cell 1", "replaced cell 2", "inserted a cell after cell 3"]
    after = nbcells.parse(new)
    assert [c.code for c in after] == ["import math", "import marimo as mo", "x = 1\ny = x + 2\n_z = 3",
                                       "print(y)\ny * 2", "w = y * 3\nw"]  # fmt: skip
    assert "def _(y):\n    w = y * 3\n    w\n    return (w,)" in new and "return (x, y)" in new
    assert after[3].hidden
    with pytest.raises(nbcells.NotebookFormatError, match="body"):
        nbcells.apply_edits(src, [nbcells.CellEditSpec("replace", 2, "@app.cell\ndef _():\n    return")])
    with pytest.raises(nbcells.NotebookFormatError, match="not valid Python"):
        nbcells.apply_edits(src, [nbcells.CellEditSpec("replace", 2, "x = (")])
    if shutil.which("git") is None:
        return
    try:
        import marimo  # noqa: F401
    except ImportError:
        pytest.skip("marimo is a dev dependency")
    nbdir = tmp_path / "notebooks"
    nbdir.mkdir()
    (nbdir / "t.py").write_text(new)
    p = subprocess.run([sys.executable, "-m", "marimo", "-q", "export", "session", "notebooks/t.py",
                        "--force-overwrite", "--no-sandbox"], cwd=tmp_path, capture_output=True, text=True, timeout=120)  # fmt: skip
    assert p.returncode == 0, p.stdout + p.stderr
    doc = json.loads((nbdir / "__marimo__" / "session" / "t.py.json").read_text())
    assert [c["code_hash"] for c in doc["cells"]] == [c.code_hash for c in after]
    out = parse_session(doc)
    assert out[3]["console"][0]["text"] == "3\n" and out[4]["outputs"][0]["text"] == "9"
