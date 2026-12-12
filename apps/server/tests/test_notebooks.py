"""Notebooks with the sandbox mocked: the session API, the proxy's header handling, outputs parsing, trimming."""

import base64
import importlib.util
import json
from pathlib import Path

import httpx
import pytest
from conftest import NB_ORIGIN, nb_open

from learnhub.notebooks import NbSession, parse_session
from learnhub.workspace import describe

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 20


def load_sandbox_module():
    path = Path(__file__).resolve().parents[1] / "sandbox" / "notebooks.py"
    spec = importlib.util.spec_from_file_location("sandbox_notebooks", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class FakeRunner:
    """The runner's /nb routes, in memory: one session's files and the api's baseline."""

    def __init__(self):
        self.calls: list[tuple[str, str, dict | None]] = []
        self.files: dict[str, dict] = {}  # session -> {path: bytes}
        self.base: dict[str, dict] = {}
        self.state = "running"

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        path = request.url.path
        self.calls.append((request.method, path, body))
        assert request.headers["authorization"] == "Bearer tok"
        if path == "/nb/start":
            self.files[body["session"]], self.base[body["session"]] = {}, {}
            return httpx.Response(200, json={"session": body["session"], "port": 8100, "token": "marimo-tok",
                                             "state": "running"})  # fmt: skip
        if path == "/nb":
            return httpx.Response(200, json={"sessions": []})
        sid = path.split("/")[2]
        if sid not in self.files:
            return httpx.Response(404, json={"error": "no such session"})
        if request.method == "DELETE":
            del self.files[sid]
            return httpx.Response(200, json={"ok": True})
        action = path.split("/")[3] if path.count("/") >= 3 else None
        if action == "touch":
            return httpx.Response(200, json={})
        if action == "changes":
            files = [{"path": p, "sha": f"s{len(d)}", "data": base64.b64encode(d).decode()}
                     for p, d in self.files[sid].items() if self.base[sid].get(p) != f"s{len(d)}"]  # fmt: skip
            return httpx.Response(200, json={"files": files, "deleted": [], "skipped": [], "state": self.state,
                                             "reason": "memory limit: …" if self.state == "stopped" else None})  # fmt: skip
        if action == "ack":
            self.base[sid].update(body["paths"])
            return httpx.Response(200, json={"ok": True})
        if action == "files":
            for f in body["files"]:
                d = base64.b64decode(f["data"])
                self.files[sid][f["path"]] = d
                self.base[sid][f["path"]] = f"s{len(d)}"
            return httpx.Response(200, json={"written": [f["path"] for f in body["files"]], "deleted": [],
                                             "conflicts": []})  # fmt: skip
        return httpx.Response(404, json={"error": "not found"})


@pytest.fixture
def fake(client):
    st = client.app.state.lh
    st.s.sandbox_token, st.s.sandbox_url = "tok", "http://sandbox:8080"
    st.s.notebook_sync_seconds = 3600
    runner = FakeRunner()
    st.notebooks.runner.client = httpx.AsyncClient(transport=httpx.MockTransport(runner))
    return runner


def test_create_list_and_validation(client, project):
    r = client.post(f"/api/p/{project}/notebooks", json={"title": "Graph Nets: intro"})
    assert r.status_code == 201 and r.json()["notebook"] == "graph_nets_intro", r.text
    src = client.get(f"/api/p/{project}/file/notebooks/graph_nets_intro.py").text
    assert "app_title='Graph Nets: intro'" in src and "import marimo as mo" in src
    assert client.post(f"/api/p/{project}/notebooks", json={"title": "Graph Nets: intro"}).json()["notebook"] == \
        "graph_nets_intro_2"  # fmt: skip
    assert client.post(f"/api/p/{project}/notebooks", json={"title": "x", "notebook": "graph_nets_intro"}).status_code \
        == 409  # fmt: skip
    assert client.post(f"/api/p/{project}/notebooks", json={"title": "x", "notebook": "Bad Slug"}).status_code == 400
    listed = client.get(f"/api/p/{project}/notebooks").json()
    assert [n["notebook"] for n in listed] == ["graph_nets_intro", "graph_nets_intro_2"]
    assert listed[0]["title"] == "Graph Nets: intro" and listed[0]["outputs"] is False and listed[0]["session"] is None
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert commits[0]["message"] == "you: new notebook graph_nets_intro_2"
    assert client.post(f"/api/p/{project}/notebooks/nope/session").status_code in (404, 503)
    assert client.post(f"/api/p/{project}/notebooks/Bad/session").status_code == 400


def test_sandbox_unavailable(client, project):
    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    client.app.state.lh.s.sandbox_token = None
    r = client.post(f"/api/p/{project}/notebooks/a/session")
    assert r.status_code == 503 and "LEARNHUB_SANDBOX_TOKEN" in r.json()["detail"]


def test_session_lifecycle_and_sync_with_a_fake_runner(client, project, fake):
    st = client.app.state.lh
    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    r = client.post(f"/api/p/{project}/notebooks/a/session", json={"client": "t1"})
    assert r.status_code == 200, r.text
    s = r.json()
    sid = s["session"]
    start = next(c for c in fake.calls if c[1] == "/nb/start")[2]
    assert start == {"session": sid, "project": project, "notebook": "notebooks/a.py",
                     "base_url": f"/api/p/{project}/nb/{sid}"}  # fmt: skip
    assert st.notebooks.get(project, sid).token == "marimo-tok" and "token" not in s
    # the editor saved: written into the workspace, acked to the runner
    fake.files[sid]["notebooks/a.py"] = b"# edited\n"
    r = client.post(f"/api/p/{project}/notebooks/a/session/sync").json()
    assert r["written"] == ["notebooks/a.py"] and r["pushed"] == []
    assert client.get(f"/api/p/{project}/file/notebooks/a.py").text == "# edited\n"
    assert ("POST", f"/nb/{sid}/ack", {"paths": {"notebooks/a.py": "s9"}}) in fake.calls
    # a workspace change is pushed
    sha = client.get(f"/api/p/{project}/file/notebooks/a.py").headers["etag"]
    client.put(f"/api/p/{project}/file/notebooks/a.py", content=b"# tutor\n", headers={"If-Match": sha})
    r = client.post(f"/api/p/{project}/notebooks/a/session/sync").json()
    assert r["pushed"] == ["notebooks/a.py"] and fake.files[sid]["notebooks/a.py"] == b"# tutor\n"
    # the sandbox stopped it (memory): the next round syncs, then the session is gone
    fake.files[sid]["notebooks/a.py"] = b"# last edit\n"
    fake.state = "stopped"
    client.post(f"/api/p/{project}/notebooks/a/session/sync")
    assert client.get(f"/api/p/{project}/file/notebooks/a.py").text == "# last edit\n"
    assert client.get(f"/api/p/{project}/notebooks/a/session").status_code == 404
    assert client.get(f"/api/p/{project}/nb/{sid}/").status_code == 404


def test_proxy_strips_credentials_and_cookies(client, project, fake):
    st = client.app.state.lh
    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    sid = client.post(f"/api/p/{project}/notebooks/a/session").json()["session"]
    seen = []

    def marimo(request: httpx.Request) -> httpx.Response:
        request.read()
        seen.append(request)
        return httpx.Response(200, stream=httpx.ByteStream(b"<html><head></head>marimo</html>"), headers={
            "content-type": "text/html", "set-cookie": "session_x=abc; path=/", "x-marimo": "1"})  # fmt: skip

    st.nbproxy.client = httpx.AsyncClient(transport=httpx.MockTransport(marimo))
    url = nb_open(client, project, "a")
    assert url == f"{NB_ORIGIN}/api/p/{project}/nb/{sid}/"
    r = client.post(url + "api/kernel/run?x=1", content=b'{"a":1}',
                    headers={"Origin": NB_ORIGIN, "Referer": NB_ORIGIN + "/x", "Marimo-Session-Id": "s_1"})  # fmt: skip
    assert r.status_code == 200 and r.text.endswith("marimo</html>")
    assert "set-cookie" not in r.headers and r.headers["x-marimo"] == "1"
    assert r.headers["content-security-policy"] == "frame-ancestors https://testserver"
    up = seen[0]
    assert str(up.url) == f"http://sandbox:8100/api/p/{project}/nb/{sid}/api/kernel/run?x=1"
    assert up.headers["authorization"] == "Bearer marimo-tok" and up.headers["marimo-session-id"] == "s_1"
    assert "cookie" not in up.headers and "origin" not in up.headers and up.content == b'{"a":1}'
    # the editor page gets learnhub's CSS (marimo's install prompt and file name hidden), uncompressed
    page = client.get(url, headers={"Accept-Encoding": "gzip"})
    assert 'id="learnhub-nb"' in page.text and seen[-1].headers["accept-encoding"] == "identity"
    # another project's path, no notebook cookie: refused
    other = client.post("/api/projects", json={"title": "Other"}).json()["id"]
    assert client.get(f"{NB_ORIGIN}/api/p/{other}/nb/{sid}/").status_code == 401
    client.cookies.delete("lh_nb")
    assert client.get(url).status_code == 401


def test_proxy_websocket_requires_the_notebook_cookie(client, project, fake):
    from starlette.websockets import WebSocketDisconnect

    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    sid = client.post(f"/api/p/{project}/notebooks/a/session").json()["session"]
    login = client.cookies.get("lh_session")
    with pytest.raises(WebSocketDisconnect) as e, client.websocket_connect(
            f"wss://nb.testserver/api/p/{project}/nb/{sid}/ws", headers={"cookie": f"lh_session={login}"}) as w:  # fmt: skip
        w.receive_json()
    assert e.value.code == 4401


def test_parse_session_outputs():
    bundle = json.dumps({"image/png": "data:image/png;base64," + base64.b64encode(PNG).decode()})
    doc = {"version": "1", "metadata": {"marimo_version": "0.26.1"}, "cells": [
        {"id": "a", "code_hash": "h1", "outputs": [{"type": "data", "data": {"text/plain": ""}}], "console": []},
        {"id": "b", "code_hash": "h2", "outputs": [{"type": "data", "data": {
            "application/vnd.marimo+mimebundle": bundle}}],
         "console": [{"type": "stream", "name": "stdout", "text": "hi\n", "mimetype": "text/plain"}]},
        {"id": "c", "code_hash": "h3", "outputs": [{"type": "data", "data": {
            "text/html": '<div><img src="data:image/svg+xml;base64,' + base64.b64encode(b"<svg/>").decode()
                         + '"/></div>'}}], "console": []},
        {"id": "d", "code_hash": "h4", "outputs": [{"type": "error", "ename": "ValueError", "evalue": "bad",
                                                   "traceback": ["<span>Traceback</span> line &lt;1&gt;"]}],
         "console": [{"type": "stream", "name": "stderr", "text": "<b>tb</b>",
                      "mimetype": "application/vnd.marimo+traceback"}]},
        {"id": "e", "code_hash": "h5", "outputs": [{"type": "data", "data": {
            "text/markdown": "<span class='markdown'><h1>Title</h1> &amp; more</span>"}}], "console": []},
    ]}  # fmt: skip
    cells = parse_session(doc)
    assert [c["status"] for c in cells] == ["empty", "ok", "ok", "error", "ok"]
    assert cells[1]["outputs"] == [{"kind": "image", "mimetype": "image/png", "data": PNG}]
    assert cells[1]["console"] == [{"stream": "stdout", "text": "hi\n"}]
    assert cells[2]["outputs"][0] == {"kind": "image", "mimetype": "image/svg+xml", "data": b"<svg/>"}
    assert cells[3]["errors"] == [{"name": "ValueError", "message": "bad", "traceback": "Traceback line <1>"}]
    assert cells[3]["console"] == [{"stream": "stderr", "text": "tb"}]
    assert cells[4]["outputs"][0]["kind"] == "markdown" and cells[4]["outputs"][0]["text"] == "Title & more"


def test_outputs_endpoint_encodes_images(client, project):
    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    doc = {
        "version": "1",
        "metadata": {},
        "cells": [
            {
                "id": "x",
                "code_hash": "h",
                "console": [],
                "outputs": [
                    {"type": "data", "data": {"image/png": "data:image/png;base64," + base64.b64encode(PNG).decode()}}
                ],
            }
        ],
    }
    client.put(f"/api/p/{project}/file/notebooks/__marimo__/session/a.py.json", content=json.dumps(doc).encode(),
               headers={"If-None-Match": "*"})  # fmt: skip
    out = client.get(f"/api/p/{project}/notebooks/a/outputs").json()
    assert out["path"] == "notebooks/__marimo__/session/a.py.json"
    assert base64.b64decode(out["cells"][0]["outputs"][0]["data"]) == PNG
    client.post(f"/api/p/{project}/commit")
    assert client.get(f"/api/p/{project}/history").json()["commits"][0]["message"] == "you: notebook a"


def test_commit_labels():
    assert describe("notebooks/a.py") == "notebook a"
    assert describe("notebooks/__marimo__/session/a.py.json") == "notebook a"
    assert describe("notebooks/a.py", "delete") == "notebook a deleted"
    assert describe("notebooks/data/x.csv") == "edit notebooks/data/x.csv"


def test_trim_session_json_and_sync_scope():
    sb = load_sandbox_module()
    big = "data:image/png;base64," + "A" * (6 * 2**20)
    doc = {"cells": [{"id": "a", "outputs": [{"type": "data", "data": {"image/png": big}}],
                      "console": [{"name": "stdout", "text": "x" * (2 * 2**20)}]}]}  # fmt: skip
    data, why = sb.trim_session_json(json.dumps(doc).encode())
    assert why is None and len(data) < 2 * 2**20
    small = json.loads(data)["cells"][0]
    assert small["outputs"][0]["data"]["text/plain"].startswith("[output not kept: image/png")
    assert len(small["console"][0]["text"]) < 2**20
    assert sb.synced("notebooks/a.py") and sb.synced("notebooks/__marimo__/session/a.py.json")
    assert not sb.synced("notebooks/__marimo__/cache/x") and not sb.synced("notes/a.md")
    assert not sb.synced("notebooks/__pycache__/a.pyc") and not sb.synced("notebooks/../x")


def test_nbsession_public_has_no_token():
    s = NbSession("0" * 32, "p", "a", 8100, "secret")
    assert "secret" not in json.dumps(s.public(900))


def test_a_blank_session_json_from_the_editor_keeps_the_stored_outputs(client, project, fake):
    from learnhub.notebooks import blank_session

    path = "notebooks/__marimo__/session/a.py.json"
    empty_out = {"type": "data", "data": {"text/plain": ""}}
    blank = {"version": "1", "cells": [{"id": "Hbol", "code_hash": "x", "outputs": [empty_out], "console": []},
                                       {"id": "MJUe", "code_hash": "y", "outputs": [], "console": []}]}  # fmt: skip
    out = {"type": "data", "data": {"text/plain": "42"}}
    ran = {"version": "1", "cells": [{"id": "Hbol", "code_hash": "x", "outputs": [out], "console": []}]}
    assert blank_session(path, json.dumps(blank).encode()) and not blank_session(path, json.dumps(ran).encode())
    assert not blank_session("notebooks/a.py", json.dumps(blank).encode())
    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    client.put(f"/api/p/{project}/file/{path}", content=json.dumps(ran).encode(), headers={"If-None-Match": "*"})
    sid = client.post(f"/api/p/{project}/notebooks/a/session").json()["session"]
    # the editor opened without running anything (or shut down): its empty session json is not written
    fake.files[sid][path] = json.dumps(blank).encode()
    r = client.post(f"/api/p/{project}/notebooks/a/session/sync").json()
    assert path not in r["written"] and json.loads(client.get(f"/api/p/{project}/file/{path}").text) == ran
    assert any(c[1] == f"/nb/{sid}/ack" and path in c[2]["paths"] for c in fake.calls)
    # cells ran in the editor: written as usual
    fake.files[sid][path] = json.dumps(ran | {"cells": ran["cells"] * 2}).encode()
    assert path in client.post(f"/api/p/{project}/notebooks/a/session/sync").json()["written"]
