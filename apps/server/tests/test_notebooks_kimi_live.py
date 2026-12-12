"""Live end to end: the tutor on Kimi (OpenRouter) starts a notebook build, the build job writes and runs a marimo
notebook in the real sandbox image, then the tutor looks at the plot and edits it. Real money (cents) and a few
minutes. Skipped unless LH_LIVE_KIMI=1; the key comes from OPENROUTER_API_KEY or the env file named by
LH_KIMI_ENV_FILE (never printed). Needs Docker and the sandbox image (`learnhub-sandbox:pytest`, built by
test_sandbox_image.py or `docker build -t learnhub-sandbox:pytest apps/server/sandbox`).

    LH_LIVE_KIMI=1 LH_KIMI_ENV_FILE=/path/to/.env uv run pytest tests/test_notebooks_kimi_live.py -s
"""

import json
import os
import shutil
import subprocess
import time
import urllib.request

import pytest
from test_sandbox_image import IMAGE, free_port, runtime
from tutor_util import Device, done, tool_events

pytestmark = pytest.mark.skipif(
    os.environ.get("LH_LIVE_KIMI") != "1" or not shutil.which("docker"), reason="live Kimi test (LH_LIVE_KIMI=1)"
)
MODEL = os.environ.get("LH_LIVE_KIMI_MODEL", "moonshotai/kimi-k3.1-pro")
TOKEN = "kimi-live-token"


def _key() -> str:
    if os.environ.get("OPENROUTER_API_KEY"):
        return os.environ["OPENROUTER_API_KEY"]
    path = os.environ.get("LH_KIMI_ENV_FILE", "")
    if path:
        with open(path) as f:
            for line in f:
                if line.startswith("OPENROUTER_API_KEY="):
                    return line.split("=", 1)[1].strip()
    pytest.skip("no OPENROUTER_API_KEY")


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={
        "openrouter_api_key": _key(), "tutor_model": MODEL, "tutor_models": MODEL, "cost_cap_daily_usd": 0,
        "cost_cap_monthly_usd": 0, "tutor_intake": False,
    })  # fmt: skip


@pytest.fixture
def sandbox(client):
    if subprocess.run(["docker", "image", "inspect", IMAGE], capture_output=True).returncode != 0:
        pytest.skip(f"no {IMAGE} image")
    st = client.app.state.lh
    port, nb_port = free_port(), free_port()
    name = f"lh-sbx-kimi-{port}"
    subprocess.run([
        "docker", "run", "-d", "--rm", "--name", name, f"--runtime={runtime()}", "--user", "1000:1000", "--read-only",
        "--tmpfs", "/tmp:size=512m,mode=1777", "--tmpfs", "/data:size=2g,mode=1777", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges:true", "--memory", "6g", "--pids-limit", "1024",
        "-e", f"LEARNHUB_SANDBOX_TOKEN={TOKEN}", "-e", f"SANDBOX_NB_PORT_MIN={nb_port}",
        "-v", f"{st.s.repos_dir}:/repos:ro", "-p", f"127.0.0.1:{port}:8080", "-p", f"127.0.0.1:{nb_port}:{nb_port}",
        IMAGE,
    ], check=True, capture_output=True)  # fmt: skip
    url = f"http://127.0.0.1:{port}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(120):
        try:
            opener.open(url + "/health", timeout=2)
            break
        except OSError:
            time.sleep(0.5)
    st.s.sandbox_url, st.s.sandbox_token, st.s.notebook_sync_seconds = url, TOKEN, 3600
    st.s.notebook_host = st.nbproxy.host = "127.0.0.1"
    yield name
    subprocess.run(["docker", "rm", "-f", name], capture_output=True)


def _ledger(client) -> list[dict]:
    p = client.app.state.lh.s.data_dir / "costs.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


def test_live_build_and_edit(client, project, sandbox):
    st = client.app.state.lh
    print("\nmodel:", st.tutor.models.info(MODEL))
    with Device(client, project, view={}) as dev:
        reply, events = dev.chat(
            "Make me a small notebook comparing PageRank and eigenvector centrality on a karate-club graph with a "
            "bar plot.", chat_id="c20261212-000000-abcd", model=MODEL,
        )  # fmt: skip
        assert reply["ok"], reply
        assert not [e for e in events if e["type"] == "chat_error"]
        print("tools:", [e["name"] for e in tool_events(events) if e["status"] != "started"])
        print("answer:", done(events)["text"][:500])
        card = next(e["card"] for e in tool_events(events, "start_notebook") if e.get("card"))
        print("card:", card)
        job_id = card["job_id"]
        seen, end = 0, time.time() + 1200
        while time.time() < end:
            log = client.get(f"/api/p/{project}/jobs/{job_id}/log?after={seen}").json()
            for x in log["lines"]:
                print(f"  [{x['level']}] {x['msg'][:300]}")
                seen = x["n"]
            if log["status"] in ("done", "failed", "cancelled"):
                break
            time.sleep(2)
        job = client.get(f"/api/p/{project}/jobs/{job_id}").json()
        print("job:", {k: job[k] for k in ("status", "cost_usd", "error")}, job["result"].get("summary"))
        assert job["status"] == "done" and job["result"]["ok"], job
        slug = job["result"]["notebook"].removeprefix("notebooks/").removesuffix(".py")
        print(client.get(f"/api/p/{project}/file/notebooks/{slug}.py").text)

        # it runs headless on its own, with a PNG figure
        run = client.portal.call(st.notebooks.run, project, slug)
        assert run["ok"], run["output"][-2000:]
        assert any(o["kind"] == "image" and o["mimetype"] == "image/png" for c in run["cells"] for o in c["outputs"])

        # the tutor hears about the job, looks at the plot and switches it to a log scale
        reply, events = dev.chat("Look at the plot and change it to a log scale.", chat_id="c20261212-000000-abcd",
                                 model=MODEL)  # fmt: skip
        assert reply["ok"], reply
        names = [e["name"] for e in tool_events(events) if e["status"] == "done"]
        print("tools:", names)
        print("answer:", done(events)["text"][:800])
        assert "edit_notebook" in names and ("view_notebook_output" in names or "read_notebook" in names)
        src = client.get(f"/api/p/{project}/file/notebooks/{slug}.py").text
        assert "log" in src.split("def _", 2)[-1] or "yscale" in src, src
        print(src)
        run = client.portal.call(st.notebooks.run, project, slug)
        assert run["ok"], run["output"][-2000:]
    chat = client.get(f"/api/p/{project}/chats/c20261212-000000-abcd").json()
    users = [m for m in chat["messages"] if m["role"] == "user"]
    assert users[1].get("job_notes"), users[1]
    entries = _ledger(client)
    by_kind: dict[str, float] = {}
    for e in entries:
        by_kind[e["kind"]] = by_kind.get(e["kind"], 0) + float(e.get("cost") or 0)
    print("costs by kind:", {k: round(v, 4) for k, v in by_kind.items()}, "total:", round(sum(by_kind.values()), 4),
          "job:", job["cost_usd"])  # fmt: skip
