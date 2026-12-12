"""Background jobs (learnhub/jobs.py): lifecycle, log, events, cancel, cost cap, concurrency, restart recovery."""

import asyncio
import json
import threading
import time

from conftest import ws_connect
from fastapi.testclient import TestClient

from learnhub.main import create_app

GATES: dict[str, threading.Event] = {}


async def ok_job(ctx, params):
    await ctx.log("working")
    await ctx.set_progress("half way")
    await ctx.add_cost(0.25)
    async with ctx.turn("job wrote a note") as turn:
        await turn.put("notes/from-job.md", b"# from a job\n")
    await ctx.set_result(paths=["notes/from-job.md"])
    return {"extra": params.get("x")}


async def gated_job(ctx, params):
    gate = GATES.setdefault(params["gate"], threading.Event())
    await ctx.log(f"waiting for {params['gate']}")
    while not gate.is_set():
        await asyncio.sleep(0.01)
        ctx.check_cancelled()
    return {"gate": params["gate"]}


async def spender(ctx, params):
    for _ in range(10):
        await ctx.add_cost(0.3)
    return {}


async def broken(ctx, params):
    await ctx.log("about to fail")
    raise ValueError("nope")


def register(client):
    jobs = client.app.state.lh.jobs
    for kind, fn in (("ok", ok_job), ("gated", gated_job), ("spend", spender), ("broken", broken)):
        jobs.register(kind, fn)
    return jobs


def wait_status(client, project, job_id, statuses, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        j = client.get(f"/api/p/{project}/jobs/{job_id}").json()
        if j["status"] in statuses:
            return j
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} still {j['status']}")


def submit(client, project, kind, **body):
    r = client.post(f"/api/p/{project}/jobs", json={"kind": kind, **body})
    assert r.status_code == 201, r.text
    return r.json()


def test_lifecycle_result_log_and_commit(client, project):
    register(client)
    j = submit(client, project, "ok", title="Build it", params={"x": 7}, chat_id="c1", cost_cap_usd=2)
    assert j["status"] in ("queued", "running") and j["title"] == "Build it" and j["chat_id"] == "c1"
    j = wait_status(client, project, j["id"], {"done"})
    assert j["result"] == {"paths": ["notes/from-job.md"], "extra": 7}
    assert j["cost_usd"] == 0.25 and j["cost_cap_usd"] == 2 and j["error"] is None and j["progress"] is None
    assert j["started"] and j["finished"]
    log = client.get(f"/api/p/{project}/jobs/{j['id']}/log").json()
    msgs = [x["msg"] for x in log["lines"]]
    assert msgs == ["queued: Build it", "started", "working", "done"], msgs
    assert [x["n"] for x in log["lines"]] == [1, 2, 3, 4] and log["last"] == 4
    later = client.get(f"/api/p/{project}/jobs/{j['id']}/log", params={"after": 2}).json()
    assert [x["msg"] for x in later["lines"]] == ["working", "done"]
    tail = client.get(f"/api/p/{project}/jobs/{j['id']}/log", params={"tail": 1}).json()
    assert [x["msg"] for x in tail["lines"]] == ["done"]
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert commits[0]["message"] == "ai: job wrote a note" and "notes/from-job.md" in commits[0]["files"]
    listed = client.get(f"/api/p/{project}/jobs").json()
    assert [x["id"] for x in listed] == [j["id"]]
    # stored as plain files, not in git
    d = client.app.state.lh.s.data_dir / "jobs" / project
    assert (d / f"{j['id']}.json").is_file() and (d / f"{j['id']}.log.jsonl").is_file()


def test_unknown_kind_and_missing_job(client, project):
    register(client)
    assert client.post(f"/api/p/{project}/jobs", json={"kind": "nope"}).status_code == 400
    assert client.get(f"/api/p/{project}/jobs/job_0123456789abcd").status_code == 404
    assert client.get(f"/api/p/{project}/jobs/../x").status_code == 404
    assert client.post(f"/api/p/{project}/jobs/job_0123456789abcd/cancel").status_code == 404


def test_failure_and_cost_cap(client, project):
    register(client)
    b = wait_status(client, project, submit(client, project, "broken")["id"], {"failed"})
    assert b["error"] == "ValueError: nope"
    s = wait_status(client, project, submit(client, project, "spend", cost_cap_usd=1.0)["id"], {"failed"})
    assert s["error"].startswith("cost cap reached") and 1.0 <= s["cost_usd"] < 1.3
    log = client.get(f"/api/p/{project}/jobs/{s['id']}/log").json()["lines"]
    assert log[-1]["level"] == "error" and log[-1]["msg"].startswith("failed: cost cap reached")


def test_cancel_running_and_queued_and_concurrency(client, project):
    register(client)
    a = submit(client, project, "gated", params={"gate": "a"})
    b = submit(client, project, "gated", params={"gate": "b"})
    c = submit(client, project, "gated", params={"gate": "c"})
    wait_status(client, project, a["id"], {"running"})
    wait_status(client, project, b["id"], {"running"})
    time.sleep(0.1)
    assert client.get(f"/api/p/{project}/jobs/{c['id']}").json()["status"] == "queued"  # 2 per project
    assert client.get(f"/api/p/{project}/jobs", params={"status": "running"}).json().__len__() == 2
    # cancel a running job: the third starts
    r = client.post(f"/api/p/{project}/jobs/{a['id']}/cancel")
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    wait_status(client, project, c["id"], {"running"})
    # a queued job is cancelled before it starts
    d = submit(client, project, "gated", params={"gate": "d"})
    assert client.post(f"/api/p/{project}/jobs/{d['id']}/cancel").json()["status"] == "cancelled"
    GATES.setdefault("b", threading.Event()).set()
    GATES.setdefault("c", threading.Event()).set()
    assert wait_status(client, project, b["id"], {"done"})["result"] == {"gate": "b"}
    wait_status(client, project, c["id"], {"done"})
    assert client.get(f"/api/p/{project}/jobs/{d['id']}").json()["started"] is None
    # cancelling a finished job changes nothing
    assert client.post(f"/api/p/{project}/jobs/{b['id']}/cancel").json()["status"] == "done"


def test_events_on_the_live_channel(client, project):
    register(client)
    with ws_connect(client, f"/api/p/{project}/ws") as ws:
        ws.send_json({"id": "1", "type": "hello", "payload": {"device": "mac"}})
        j = submit(client, project, "ok")
        statuses, lines = [], []
        end = time.time() + 5
        while time.time() < end:
            m = ws.receive_json()
            if m.get("type") == "job" and m["payload"]["job"]["id"] == j["id"]:
                statuses.append(m["payload"]["job"]["status"])
                if statuses[-1] == "done":
                    break
            elif m.get("type") == "job_log":
                assert m["payload"]["job_id"] == j["id"]
                lines.append(m["payload"]["line"]["msg"])
    assert statuses[0] == "queued" and statuses[-1] == "done" and "running" in statuses
    assert lines == ["queued: ok", "started", "working", "done"]


def test_restart_marks_unfinished_jobs_failed(settings, codes):
    from conftest import PASSWORD

    with TestClient(create_app(settings), base_url="https://testserver") as c:
        assert c.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()}).status_code == 200
        project = c.post("/api/projects", json={"title": "P"}).json()["id"]
        register(c)
        run = submit(c, project, "gated", params={"gate": "never-1"})
        submit(c, project, "gated", params={"gate": "never-2"})
        queued = submit(c, project, "gated", params={"gate": "never-3"})
        wait_status(c, project, run["id"], {"running"})
    # a record left `running` by a crash (no clean shutdown) is failed on the next start too
    d = settings.data_dir / "jobs" / project
    rec = json.loads((d / f"{queued['id']}.json").read_text())
    rec["status"], rec["error"] = "running", None
    (d / f"{queued['id']}.json").write_text(json.dumps(rec))
    with TestClient(create_app(settings), base_url="https://testserver") as c:
        assert c.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()}).status_code == 200
        jobs = {j["id"]: j for j in c.get(f"/api/p/{project}/jobs").json()}
        assert len(jobs) == 3
        for j in jobs.values():
            assert j["status"] == "failed" and j["error"] == "server restarted", j
        log = c.get(f"/api/p/{project}/jobs/{run['id']}/log").json()["lines"]
        assert log[-1]["msg"] == "failed: server restarted"
