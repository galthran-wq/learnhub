"""The `bash` tool. In production it needs gVisor's runsc registered with Docker (deploy/enable-gvisor.md); here the
same code path runs with runc (`LEARNHUB_SANDBOX_RUNTIME=runc`, test-only). Skipped when Docker isn't reachable."""

import os
import subprocess

import pytest
from tutor_util import Device, Script, tool_returns, use_model

SOCK = "/var/run/docker.sock"
IMAGE = os.environ.get("LEARNHUB_TEST_SANDBOX_IMAGE", "busybox:1.37")


def docker_ok() -> bool:
    if not os.path.exists(SOCK):
        return False
    try:
        return subprocess.run(["docker", "info"], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def test_sandbox_unavailable_without_the_runtime(client, project):
    st = client.app.state.lh
    st.s.sandbox_runtime = "runsc-not-registered"
    st.s.sandbox_docker_socket = SOCK if os.path.exists(SOCK) else "/nonexistent/docker.sock"
    script = Script([("bash", {"cmd": "echo hi"})], "ok")
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("run it")
    res = tool_returns(script.seen[1][0])["bash"][0]
    assert res["error"].startswith("sandbox unavailable:")


@pytest.mark.skipif(not docker_ok(), reason="Docker not reachable")
def test_bash_in_a_container_with_runc(client, project):
    st = client.app.state.lh
    st.s.sandbox_runtime = "runc"  # test-only: production uses runsc
    st.s.sandbox_image = IMAGE
    st.s.sandbox_user = f"{os.getuid()}:{os.getgid()}"
    script = Script(
        [("bash", {"cmd": "mkdir -p notes/a.assets && echo '<svg/>' > notes/a.assets/d.svg && ls /work && "
                          "cat PROJECT.md && env && (wget -q -T 3 -O- http://example.com || echo NO_NET) && "
                          "(touch .git/x 2>/dev/null || echo GIT_RO) && (touch ink.pkdrawing; echo made)"})],
        [("bash", {"cmd": "exit 3"})],
        "Done.",
    )  # fmt: skip
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("draw an svg")
    r = tool_returns(script.seen[1][0])["bash"][0]
    assert r["exit_code"] == 0, r
    out = r["output"]
    assert out.startswith('<untrusted kind="command-output">')
    assert "PROJECT.md" in out and "# Test Project" in out
    assert "NO_NET" in out and "GIT_RO" in out
    assert "OPENROUTER" not in out and "LEARNHUB" not in out  # no secrets in the environment
    assert "notes/a.assets/d.svg" in r["changed"]
    assert tool_returns(script.seen[2][0])["bash"][0]["exit_code"] == 3
    # the files the command wrote are part of the turn's commit
    ai = [c for c in client.get(f"/api/p/{project}/history").json()["commits"] if c["author"] == "ai"]
    assert len(ai) == 1 and "notes/a.assets/d.svg" in ai[0]["files"] and "ink.pkdrawing" not in ai[0]["files"]
    assert "ink" in r["refused"] and not (st.s.repos_dir / project / "ink.pkdrawing").exists()
    assert client.get(f"/api/p/{project}/file/notes/a.assets/d.svg").text == "<svg/>\n"
