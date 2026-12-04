import asyncio
import subprocess

import pytest
from conftest import ws_connect

from learnhub.workspace import Workspace


def put(client, project, path, body, sha=None):
    h = {"If-Match": sha} if sha else {"If-None-Match": "*"}
    r = client.put(f"/api/p/{project}/file/{path}", content=body, headers=h)
    assert r.status_code in (200, 201), r.text
    return r.json()["sha"]


def test_undo_reverts_a_commit(client, project):
    sha = put(client, project, "notes/a.md", b"one\n")
    put(client, project, "notes/a.md", b"two\n", sha)
    hist = client.get(f"/api/p/{project}/history").json()["commits"]
    edit = hist[0]
    assert edit["files"] == ["notes/a.md"]
    r = client.post(f"/api/p/{project}/undo", json={"commit": edit["commit"]})
    assert r.status_code == 200, r.text
    assert r.json()["message"] == f"undo: {edit['message']} ({edit['commit'][:7]})"
    assert client.get(f"/api/p/{project}/file/notes/a.md").content == b"one\n"
    # undoing the creation removes the file
    create = client.get(f"/api/p/{project}/history").json()["commits"][2]
    assert client.post(f"/api/p/{project}/undo", json={"commit": create["commit"]}).status_code == 200
    assert client.get(f"/api/p/{project}/file/notes/a.md").status_code == 404
    # errors
    assert client.post(f"/api/p/{project}/undo", json={"commit": "f" * 40}).status_code == 404
    first = client.get(f"/api/p/{project}/history?limit=100").json()["commits"][-1]
    assert client.post(f"/api/p/{project}/undo", json={"commit": first["commit"]}).status_code == 400
    assert client.post(f"/api/p/{project}/undo", json={"commit": "../x"}).status_code == 400


def test_undo_conflict(client, project):
    sha = put(client, project, "notes/a.md", b"one\n")
    sha = put(client, project, "notes/a.md", b"two\n", sha)
    target = client.get(f"/api/p/{project}/history").json()["commits"][0]["commit"]
    put(client, project, "notes/a.md", b"three\n", sha)
    r = client.post(f"/api/p/{project}/undo", json={"commit": target})
    assert r.status_code == 409
    assert client.get(f"/api/p/{project}/file/notes/a.md").content == b"three\n"
    st = subprocess.run(["git", "status", "--porcelain"], cwd=client.app.state.lh.s.repos_dir / project,
                        capture_output=True, text=True).stdout  # fmt: skip
    assert st == ""


def test_undo_notifies_clients(client, project):
    put(client, project, "notes/a.md", b"one\n")
    target = client.get(f"/api/p/{project}/history").json()["commits"][0]["commit"]
    with ws_connect(client, f"/api/p/{project}/ws") as ws:
        client.post(f"/api/p/{project}/undo", json={"commit": target})
        while (m := ws.receive_json())["type"] != "file_changed":
            pass
        assert m["payload"] == {"path": "notes/a.md", "sha": None, "by": "undo"}


def test_history_filter_by_path(client, project):
    put(client, project, "notes/a.md", b"a")
    put(client, project, "notes/b.md", b"b")
    h = client.get(f"/api/p/{project}/history?path=notes/a.md").json()["commits"]
    assert [c["files"] for c in h] == [["notes/a.md"]]


# --- the workspace directly: batching and AI turns --------------------------------------------------------------
def run(coro):
    return asyncio.run(coro)


def log(root):
    return subprocess.run(["git", "-C", str(root), "log", "--format=%an|%s"], capture_output=True, text=True).stdout


@pytest.fixture
def make_ws(tmp_path):
    async def make(quiet):
        events = []

        async def emit(t, p):
            events.append((t, p))

        ws = await Workspace.create(tmp_path / "p", "p", "P", quiet, emit)
        return ws, events

    return make


def test_your_edits_are_batched_after_quiet(make_ws, tmp_path):
    async def go():
        ws, events = await make_ws(0.3)
        await ws.put("notes/a.md", b"a", None, "*")
        await ws.records("annotations/s.jsonl", [{"op": "add", "id": "1", "record": {}}])
        await asyncio.sleep(0.15)
        await ws.put("ink/s/0143.pkdrawing", b"\x00ink", None, "*")
        await ws.put("ink/s/0143.ink.png", b"png", None, "*")
        await ws.put("notes/a.md", b"a2", ws.sha("notes/a.md"))
        await asyncio.sleep(0.15)
        assert log(ws.root).count("\n") == 1  # quiet period restarted by each edit: nothing committed yet
        assert set(ws.pending) == {"notes/a.md", "annotations/s.jsonl", "ink/s/0143.pkdrawing", "ink/s/0143.ink.png"}
        await asyncio.sleep(0.4)
        assert log(ws.root).splitlines()[0] == "you|you: note a, annotation added, ink p.143"
        assert ws.pending == {}
        assert [t for t, _ in events].count("commit") == 1

    run(go())


def test_ai_turn_is_one_commit(make_ws):
    async def go():
        ws, events = await make_ws(60)
        await ws.put("notes/mine.md", b"mine", None, "*")  # your pending edit stays out of the AI commit
        async with ws.ai_turn("highlighted 2 passages") as turn:
            await turn.records("annotations/s.jsonl", [{"op": "add", "id": "a1", "record": {"author": "ai"}}])
            await turn.records("annotations/s.jsonl", [{"op": "add", "id": "a2", "record": {"author": "ai"}}])
            await turn.put("notes/ai.md", b"ai note")
        assert turn.commit and log(ws.root).splitlines()[0] == "ai|ai: highlighted 2 passages"
        files = subprocess.run(["git", "-C", str(ws.root), "show", "--name-only", "--format=", turn.commit],
                               capture_output=True, text=True).stdout.split()  # fmt: skip
        assert sorted(files) == ["annotations/s.jsonl", "notes/ai.md"]
        assert list(ws.pending) == ["notes/mine.md"]
        assert ("file_changed", {"path": "notes/ai.md", "sha": ws.sha("notes/ai.md"), "by": "ai"}) in events
        # undo the AI turn
        await ws.undo(turn.commit)
        assert ws.read("notes/ai.md") is None and ws.read("annotations/s.jsonl") is None
        assert ws.read("notes/mine.md")[0] == b"mine"
        msgs = log(ws.root).splitlines()
        assert msgs[0].startswith("you|undo: ai: highlighted 2 passages") and msgs[1] == "you|you: note mine"

    run(go())


def test_ai_turn_without_changes_makes_no_commit(make_ws):
    async def go():
        ws, _ = await make_ws(0)
        async with ws.ai_turn("nothing") as turn:
            pass
        assert turn.commit is None and log(ws.root).count("\n") == 1

    run(go())
