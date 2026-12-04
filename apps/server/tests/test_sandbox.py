"""The `bash` tool against the real sandbox runner (apps/server/sandbox/runner.py), started here as a process.

In production the runner is the `sandbox` Compose service under gVisor on an internal network; the image itself
(matplotlib, runc) is smoke-tested in the CI image job.
"""

import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest
from tutor_util import Device, Script, tool_returns, use_model

RUNNER = Path(__file__).resolve().parents[1] / "sandbox" / "runner.py"
TOKEN = "test-token-123"


@pytest.fixture
def runner(client, tmp_path):
    st = client.app.state.lh
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "SANDBOX_REPOS": str(st.s.repos_dir),
           "SANDBOX_TMP": str(tmp_path), "SANDBOX_PORT": str(port), "LEARNHUB_SANDBOX_TOKEN": TOKEN,
           "SECRET_SHOULD_NOT_LEAK": "x"}  # fmt: skip
    proc = subprocess.Popen([sys.executable, "-I", str(RUNNER)], env=env, stderr=subprocess.DEVNULL)
    url = f"http://127.0.0.1:{port}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(100):
        try:
            opener.open(url + "/health", timeout=1)
            break
        except OSError:
            time.sleep(0.05)
    st.s.sandbox_url, st.s.sandbox_token, st.s.sandbox_timeout = url, TOKEN, 5
    yield proc
    proc.terminate()
    proc.wait(5)


def test_sandbox_unavailable_without_token_or_service(client, project):
    st = client.app.state.lh
    st.s.sandbox_token = None
    script = Script([("bash", {"cmd": "echo hi"})], "ok", [("bash", {"cmd": "echo hi"})], "ok")
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("run it")
        r1 = tool_returns(script.seen[1][0])["bash"][0]
        st.s.sandbox_token, st.s.sandbox_url = "t", "http://127.0.0.1:9"
        dev.chat("again")
        r2 = tool_returns(script.seen[3][0])["bash"][0]
    assert r1["error"] == "sandbox unavailable: LEARNHUB_SANDBOX_TOKEN is not set"
    assert r2["error"].startswith("sandbox unavailable: the sandbox service is not reachable")


def test_bash_writes_back_into_the_turn(client, project, runner):
    st = client.app.state.lh
    client.put(f"/api/p/{project}/file/notes/old.md", content=b"old", headers={"If-None-Match": "*"})
    cmd = (
        "mkdir -p notes/a.assets && printf '<svg/>' > notes/a.assets/d.svg && rm notes/old.md && cat PROJECT.md"
        " && env && (test -e .git && echo HAS_GIT || echo NO_GIT) && touch ink.pkdrawing && echo made"
    )
    script = Script(
        [("bash", {"cmd": cmd})],
        [("bash", {"cmd": "sleep 30 & sleep 30; echo never"})],
        [("bash", {"cmd": "exit 3"})],
        "Done.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("draw an svg")
    r = tool_returns(script.seen[1][0])["bash"][0]
    assert r["exit_code"] == 0, r
    out = r["output"]
    assert out.startswith('<untrusted kind="command-output">') and "# Test Project" in out and "made" in out
    assert "NO_GIT" in out
    assert TOKEN not in out and "SECRET_SHOULD_NOT_LEAK" not in out  # empty environment
    assert sorted(r["changed"]) == ["notes/a.assets/d.svg", "notes/old.md"]
    assert "ink.pkdrawing" in r["refused"]
    t = tool_returns(script.seen[2][0])["bash"][0]
    assert t["timed_out"] is True and "never" not in t["output"]  # the whole process group was killed
    assert tool_returns(script.seen[3][0])["bash"][0]["exit_code"] == 3
    # written through the workspace: one ai commit with the new and the deleted file
    ai = [c for c in client.get(f"/api/p/{project}/history").json()["commits"] if c["author"] == "ai"]
    assert len(ai) == 1 and {"notes/a.assets/d.svg", "notes/old.md"} <= set(ai[0]["files"])
    assert client.get(f"/api/p/{project}/file/notes/a.assets/d.svg").text == "<svg/>"
    assert client.get(f"/api/p/{project}/file/notes/old.md").status_code == 404
    assert not (st.s.repos_dir / project / "ink.pkdrawing").exists()


def test_runner_rejects_bad_requests(client, project, runner):
    st = client.app.state.lh
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def post(body: bytes, token=TOKEN):
        req = urllib.request.Request(st.s.sandbox_url + "/run", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {token}"})  # fmt: skip
        try:
            return opener.open(req, timeout=10).status
        except urllib.error.HTTPError as e:
            return e.code

    assert post(b'{"project": "x", "cmd": "true"}', token="wrong") == 401
    assert post(b'{"project": "../etc", "cmd": "true"}') == 400
    assert post(b'{"project": "nope", "cmd": "true"}') == 400
    assert post(f'{{"project": "{project}", "cmd": "true"}}'.encode()) == 200
