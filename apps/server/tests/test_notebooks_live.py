"""Notebooks against the real sandbox runner and a real marimo (a dev dependency), started here as processes.

In production the runner is the `sandbox` Compose service under gVisor; test_sandbox_image.py runs this flow
against the built image. Here marimo runs on 127.0.0.1 and the runner's data dir is a temp dir.
"""

import asyncio
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest
from conftest import ws_connect

pytest.importorskip("marimo")

RUNNER = Path(__file__).resolve().parents[1] / "sandbox" / "runner.py"
TOKEN = "test-token-nb"

NOTEBOOK = """import marimo

__generated_with = "0.26.1"
app = marimo.App()


@app.cell
def _():
    import marimo as mo
    return (mo,)


@app.cell
def _(mo):
    @mo.persistent_cache
    def square(x):
        return x * x

    print("stdout line")
    mo.md(f"**value {square(7)}**")
    return


@app.cell
def _():
    1 / 0
    return


if __name__ == "__main__":
    app.run()
"""


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def start_runner(client, tmp_path):
    st = client.app.state.lh
    procs = []

    def start(_no_loop=False, **env_extra):
        no_loop = _no_loop
        port, nb_port = free_port(), free_port()
        data = tmp_path / f"sbx-{len(procs)}"
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "SANDBOX_REPOS": str(st.s.repos_dir),
               "SANDBOX_TMP": str(tmp_path), "SANDBOX_PORT": str(port), "LEARNHUB_SANDBOX_TOKEN": TOKEN,
               "SANDBOX_DATA": str(data), "SANDBOX_NB_HOST": "127.0.0.1", "SANDBOX_NB_PORT_MIN": str(nb_port),
               **env_extra}  # fmt: skip
        proc = subprocess.Popen([sys.executable, "-I", str(RUNNER)], env=env, stderr=subprocess.DEVNULL)
        procs.append(proc)
        url = f"http://127.0.0.1:{port}"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(200):
            try:
                opener.open(url + "/health", timeout=1)
                break
            except OSError:
                time.sleep(0.05)
        st.s.sandbox_url, st.s.sandbox_token = url, TOKEN
        st.s.notebook_host, st.nbproxy.host = "127.0.0.1", "127.0.0.1"
        st.s.notebook_sync_seconds = 3600 if no_loop else 0.2
        return data

    yield start
    for p in procs:
        p.terminate()
        p.wait(10)


def make_notebook(client, project, src=NOTEBOOK) -> str:
    r = client.post(f"/api/p/{project}/notebooks", json={"title": "Demo"})
    assert r.status_code == 201, r.text
    slug = r.json()["notebook"]
    assert slug == "demo" and r.json()["path"] == "notebooks/demo.py"
    sha = client.get(f"/api/p/{project}/file/notebooks/demo.py").headers["etag"]
    assert client.put(f"/api/p/{project}/file/notebooks/demo.py", content=src.encode(),
                      headers={"If-Match": sha}).status_code == 200  # fmt: skip
    return slug


def wait_for(fn, timeout=15.0, every=0.1):
    end = time.time() + timeout
    while time.time() < end:
        got = fn()
        if got:
            return got
        time.sleep(every)
    raise AssertionError("timed out")


def test_session_proxy_and_sync(client, project, start_runner):
    data = start_runner(_no_loop=True)  # explicit syncs only (the loop would race the steps below)
    make_notebook(client, project)
    r = client.post(f"/api/p/{project}/notebooks/demo/session", json={"client": "tab1"})
    assert r.status_code == 200, r.text
    sess = r.json()
    sid = sess["session"]
    assert sess["url"] == f"/api/p/{project}/nb/{sid}/" and sess["state"] == "running" and sess["clients"] == 1
    # the same notebook again: the same session (a second tab)
    assert client.post(f"/api/p/{project}/notebooks/demo/session", json={"client": "tab2"}).json()["session"] == sid
    listed = client.get(f"/api/p/{project}/notebooks").json()
    assert listed[0]["notebook"] == "demo" and listed[0]["session"]["session"] == sid and listed[0]["title"] == "demo"

    # the editor through the proxy: marimo's page under the base path, no cookies either way
    page = client.get(sess["url"])
    assert page.status_code == 200 and "<marimo-server-token" in page.text
    assert "set-cookie" not in page.headers and page.headers["content-security-policy"] == "frame-ancestors 'self'"
    asset = client.get(sess["url"] + "favicon.ico")
    assert asset.status_code == 200
    r = client.get(sess["url"].rstrip("/"), follow_redirects=False)
    assert r.status_code == 307 and r.headers["location"] == sess["url"]
    # the WebSocket: marimo sends the notebook on connect
    with ws_connect(client, sess["url"] + "ws?session_id=s_test01") as w:
        first = w.receive_json()
        assert isinstance(first, dict) and first
    # without a login: refused
    client.cookies.clear()
    assert client.get(sess["url"]).status_code == 401
    return_login(client)

    work = data / "sessions" / sid / "work"
    assert (work / "notebooks" / "demo.py").read_text() == NOTEBOOK
    assert not (work / ".git").exists()
    assert (work / "notebooks" / "__marimo__" / "cache").is_symlink()

    # an edit in the editor (marimo autosaves the file) reaches the workspace as your edit
    (work / "notebooks" / "demo.py").write_text(NOTEBOOK.replace("1 / 0", "2 + 2"))
    r = client.post(f"/api/p/{project}/notebooks/demo/session/sync")
    assert "notebooks/demo.py" in r.json()["written"] and r.json()["conflicts"] == []
    assert "2 + 2" in client.get(f"/api/p/{project}/file/notebooks/demo.py").text
    client.post(f"/api/p/{project}/commit")
    assert client.get(f"/api/p/{project}/history").json()["commits"][0]["message"] == "you: notebook demo"

    # a change in the workspace (the tutor's edit) is pushed into the session
    sha = client.get(f"/api/p/{project}/file/notebooks/demo.py").headers["etag"]
    client.put(f"/api/p/{project}/file/notebooks/demo.py", content=NOTEBOOK.replace("1 / 0", "3 + 3").encode(),
               headers={"If-Match": sha})  # fmt: skip
    r = client.post(f"/api/p/{project}/notebooks/demo/session/sync").json()
    assert r["pushed"] == ["notebooks/demo.py"] and r["written"] == []
    assert "3 + 3" in (work / "notebooks" / "demo.py").read_text()

    # both changed: the editor wins, the workspace's version is reported
    (work / "notebooks" / "demo.py").write_text(NOTEBOOK.replace("1 / 0", "'editor'"))
    sha = client.get(f"/api/p/{project}/file/notebooks/demo.py").headers["etag"]
    client.put(f"/api/p/{project}/file/notebooks/demo.py", content=NOTEBOOK.replace("1 / 0", "'tutor'").encode(),
               headers={"If-Match": sha})  # fmt: skip
    r = client.post(f"/api/p/{project}/notebooks/demo/session/sync").json()
    assert r["written"] == ["notebooks/demo.py"] and [c["path"] for c in r["conflicts"]] == ["notebooks/demo.py"]
    assert r["conflicts"][0]["kept"] == "editor"
    st = client.app.state.lh
    lost = client.portal.call(st.notebooks.discarded, st.workspace(project), r["conflicts"][0]["discarded_sha"])
    assert b"'tutor'" in lost
    assert "'editor'" in client.get(f"/api/p/{project}/file/notebooks/demo.py").text
    assert "'editor'" in (work / "notebooks" / "demo.py").read_text()
    s = client.get(f"/api/p/{project}/notebooks/demo/session").json()
    assert len(s["conflicts"]) == 1

    # the background loop syncs too
    st = client.app.state.lh
    st.s.notebook_sync_seconds = 0.2
    st.notebooks.loop_task.cancel()
    client.portal.call(asyncio.sleep, 0.05)
    client.portal.call(st.notebooks.ensure_loop)
    (work / "notebooks" / "demo.py").write_text(NOTEBOOK.replace("1 / 0", "'loop'"))
    wait_for(lambda: "'loop'" in client.get(f"/api/p/{project}/file/notebooks/demo.py").text)

    # one tab leaves: the other keeps it; the last one stops it (after a final sync)
    assert client.post(f"/api/p/{project}/notebooks/demo/session/heartbeat", json={"client": "tab2"}).status_code == 200
    r = client.delete(f"/api/p/{project}/notebooks/demo/session", params={"client": "tab1"})
    assert r.json()["state"] == "running"
    (work / "notebooks" / "demo.py").write_text(NOTEBOOK.replace("1 / 0", "'last'"))
    r = client.delete(f"/api/p/{project}/notebooks/demo/session", params={"client": "tab2"})
    assert r.json()["state"] == "stopped"
    assert "'last'" in client.get(f"/api/p/{project}/file/notebooks/demo.py").text
    assert client.get(sess["url"]).status_code == 404
    assert not (data / "sessions" / sid).exists()
    assert client.get(f"/api/p/{project}/notebooks/demo/session").status_code == 404


def return_login(client):
    from conftest import PASSWORD, Codes

    r = client.post("/api/auth/login", json={"password": PASSWORD, "totp": Codes().next()})
    if r.status_code != 200:  # the code of this time step was used already
        time.sleep(31 - time.time() % 30)
        r = client.post("/api/auth/login", json={"password": PASSWORD, "totp": Codes().next()})
    assert r.status_code == 200, r.text


def test_idle_and_memory_limit_stop_sessions(client, project, start_runner):
    st = client.app.state.lh
    start_runner(SANDBOX_NB_MEMORY_MB="30")  # below what marimo itself needs: the watchdog stops it at once
    make_notebook(client, project)
    with ws_connect(client, f"/api/p/{project}/ws") as w:
        w.send_json({"id": "1", "type": "hello", "payload": {"device": "mac"}})
        r = client.post(f"/api/p/{project}/notebooks/demo/session")
        assert r.status_code == 200, r.text
        sess = r.json()

        def stopped():
            m = w.receive_json()
            return m if m.get("type") == "notebook_session" and m["payload"]["session"]["state"] == "stopped" else None

        m = wait_for(stopped, timeout=20, every=0)
    assert m["payload"]["session"]["session"] == sess["session"]
    assert m["payload"]["session"]["reason"].startswith("memory limit")
    assert client.get(f"/api/p/{project}/notebooks/demo/session").status_code == 404

    start_runner()
    st.s.notebook_idle_seconds = 0.5
    sess = client.post(f"/api/p/{project}/notebooks/demo/session").json()
    wait_for(lambda: client.get(f"/api/p/{project}/notebooks/demo/session").status_code == 404, timeout=20)
    assert sess["session"] not in st.notebooks.sessions


def test_headless_run_job_outputs_and_cache(client, project, start_runner):
    data = start_runner()
    make_notebook(client, project)
    r = client.post(f"/api/p/{project}/notebooks/demo/run")
    assert r.status_code == 202, r.text
    job = r.json()
    assert job["kind"] == "notebook_run" and job["params"] == {"notebook": "demo"}
    end = time.time() + 120
    while time.time() < end:
        job = client.get(f"/api/p/{project}/jobs/{job['id']}").json()
        if job["status"] not in ("queued", "running"):
            break
        time.sleep(0.2)
    assert job["status"] == "done", job
    assert job["result"]["paths"] == ["notebooks/__marimo__/session/demo.py.json"]
    assert job["result"]["errors"] == 1 and job["result"]["exit_code"] != 0
    log = [x["msg"] for x in client.get(f"/api/p/{project}/jobs/{job['id']}/log").json()["lines"]]
    assert any("ZeroDivisionError" in x for x in log), log
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert commits[0]["message"] == "ai: ran notebook demo"

    out = client.get(f"/api/p/{project}/notebooks/demo/outputs").json()
    cells = out["cells"]
    assert [c["status"] for c in cells] == ["empty", "ok", "error"], cells
    assert cells[1]["outputs"][0]["kind"] == "markdown" and "value 49" in cells[1]["outputs"][0]["text"]
    assert cells[1]["console"] == [{"stream": "stdout", "text": "stdout line\n"}]
    assert cells[2]["errors"][0]["name"] == "ZeroDivisionError" and "1 / 0" in cells[2]["errors"][0]["traceback"]
    assert client.get(f"/api/p/{project}/notebooks").json()[0]["outputs"] is True

    # mo.persistent_cache went to the sandbox's volume, not into the workspace
    assert list((data / "cache" / project / "demo").rglob("*"))
    files = [f["path"] for f in client.get(f"/api/p/{project}/tree", params={"prefix": "notebooks"}).json()]
    assert not [f for f in files if "/cache/" in f], files
    assert client.get(f"/api/p/{project}/notebooks/nope/outputs").status_code == 404
    assert client.post(f"/api/p/{project}/notebooks/nope/run").status_code == 404


def test_headless_run_memory_limit_and_timeout(client, project, start_runner):
    st = client.app.state.lh
    start_runner(SANDBOX_NB_MEMORY_MB="400")
    hog = NOTEBOOK.replace("1 / 0", "import time\n    b = bytearray(b'x' * (900 * 2**20))\n    time.sleep(30)")
    make_notebook(client, project, hog)
    res = client.portal.call(st.notebooks.run, project, "demo")
    assert res["killed"] and res["killed"].startswith("memory limit") and not res["ok"]
    st.s.notebook_run_timeout = 2
    slow = NOTEBOOK.replace("1 / 0", "import time\n    time.sleep(30)")
    sha = client.get(f"/api/p/{project}/file/notebooks/demo.py").headers["etag"]
    client.put(f"/api/p/{project}/file/notebooks/demo.py", content=slow.encode(), headers={"If-Match": sha})
    t = time.time()
    res = client.portal.call(st.notebooks.run, project, "demo")
    assert res["timed_out"] and not res["ok"] and time.time() - t < 20
