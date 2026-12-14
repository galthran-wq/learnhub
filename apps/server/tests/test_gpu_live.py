"""Live GPU notebooks on RunPod (docs/spec/14-gpu-notebooks.md §Tests): real pods, real money (cents). Skipped unless
LH_LIVE_GPU=1 and a RunPod key (RUNPOD_API_KEY, or the env file named by LH_LIVE_ENV_FILE; never printed). Pods are
named learnhub-livetest-…; every test ends its pods and the module checks that none of ours are left.

    LH_LIVE_GPU=1 LH_LIVE_ENV_FILE=/path/to/.env uv run pytest tests/test_gpu_live.py -s

- test_live_session: a GPU session through the notebook host: the editor page, the WebSocket, a cell run through
  marimo's own api reports CUDA; then it stops as idle (short idle) and the pod is gone.
- test_live_session_cap: a tiny session cap ends the session and its pod.
- test_live_watchdog: a pod nobody calls terminates itself (pod-scoped key).
- test_live_orphans: a pod named like ours that the api doesn't know is terminated by the sweep.
- test_live_build (also LH_LIVE_KIMI=1, OpenRouter key; Docker and the sandbox image): Kimi builds a GCN on Cora that
  trains on a pod and saves checkpoint and metrics as artifacts; the pod ends; the notebook then runs on the CPU
  sandbox (the image) from its artifacts and shows the loss curve.
"""

import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
import uuid

import pytest
from conftest import nb_open, nb_ws_connect
from test_notebook_tutor import job_log, put_file
from test_sandbox_image import free_port, runtime

LIVE = os.environ.get("LH_LIVE_GPU") == "1"
pytestmark = pytest.mark.skipif(not LIVE, reason="live RunPod test (LH_LIVE_GPU=1)")
INSTANCE = "livetest"
SANDBOX_IMAGE = os.environ.get("LH_LIVE_SANDBOX_IMAGE", "learnhub-sandbox:gpu-live")
MODEL = os.environ.get("LH_LIVE_KIMI_MODEL", "moonshotai/kimi-k3.1-pro")
T0 = time.time()


def _env(name: str) -> str | None:
    if os.environ.get(name):
        return os.environ[name]
    path = os.environ.get("LH_LIVE_ENV_FILE", "")
    if path:
        with open(path) as f:
            for line in f:
                if line.startswith(f"{name}="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def log(*a):
    print(f"[{time.time() - T0:6.0f}s]", *a, flush=True)


@pytest.fixture
def settings(settings):
    key = _env("RUNPOD_API_KEY")
    if not key:
        pytest.skip("no RUNPOD_API_KEY")
    return settings.model_copy(update={
        "runpod_api_key": key, "gpu_instance": INSTANCE, "notebook_sync_seconds": 1.0, "gpu_loop_seconds": 5.0,
        "gpu_orphan_seconds": 3600, "openrouter_api_key": _env("OPENROUTER_API_KEY") or "", "tutor_model": MODEL,
        "tutor_models": MODEL, "cost_cap_daily_usd": 0, "cost_cap_monthly_usd": 0, "tutor_intake": False,
    })  # fmt: skip


@pytest.fixture
def gpu(client):
    """The api's Gpu; at the end every pod of this instance is terminated (and must be gone)."""
    st = client.app.state.lh
    yield st.gpu
    for pod in list(st.gpu.pods.values()):
        client.portal.call(st.gpu.end, pod, "ended", "test teardown")
    left = [
        p for p in client.portal.call(st.gpu.api.pods) if str(p.get("name", "")).startswith(f"learnhub-{INSTANCE}-")
    ]
    for p in left:
        client.portal.call(st.gpu.api.terminate, p["id"])
    assert not left, f"pods left behind: {left}"
    spent = [json.loads(x) for x in (st.s.data_dir / "gpu" / "spend.jsonl").read_text().splitlines()] \
        if (st.s.data_dir / "gpu" / "spend.jsonl").exists() else []  # fmt: skip
    log(
        "GPU spend in this test:",
        round(sum(e["cost_usd"] for e in spent), 4),
        [(e["gpu"], e["cloud"], e["cost_per_hr"], e["seconds"], e["message"]) for e in spent],
    )


def wait_until(fn, timeout, every=2.0):
    end = time.time() + timeout
    while time.time() < end:
        got = fn()
        if got:
            return got
        time.sleep(every)
    raise AssertionError("timed out")


HEADER = '# /// script\n# [tool.learnhub]\n# gpu = "any"\n# ///\n'
CUDA_NB = (
    HEADER
    + """import marimo

__generated_with = "0.26.1"
app = marimo.App()


@app.cell
def _():
    import torch
    print("cuda", torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else "-")
    x = torch.randn(512, 512, device="cuda" if torch.cuda.is_available() else "cpu")
    print("matmul on", (x @ x).device)
    return


if __name__ == "__main__":
    app.run()
"""
)


def make(client, project, slug, src):
    r = client.post(f"/api/p/{project}/notebooks", json={"title": slug, "notebook": slug})
    assert r.status_code == 201, r.text
    put_file(client, project, f"notebooks/{slug}.py", src)


def session(client, project, slug):
    r = client.get(f"/api/p/{project}/notebooks/{slug}/session")
    return r.json() if r.status_code == 200 else None


def start_gpu_session(client, project, slug):
    t = time.time()
    r = client.post(f"/api/p/{project}/notebooks/{slug}/session", json={"client": "live", "compute": "gpu"})
    assert r.status_code == 200, r.text
    s = wait_until(lambda: (x := session(client, project, slug)) and x["state"] == "running" and x, 900, 3)
    log(
        f"GPU session running after {time.time() - t:.0f}s on {s['gpu']['gpu']} ({s['gpu']['cloud']}, "
        f"${s['gpu']['cost_per_hr']}/h)"
    )
    return s


def test_live_session(client, project, gpu):
    st = client.app.state.lh
    st.s.gpu_idle_seconds = 45
    make(client, project, "cuda", CUDA_NB)
    s = start_gpu_session(client, project, "cuda")
    pod_id = s["gpu"]["pod"]
    url = nb_open(client, project, "cuda")
    page = client.get(url)
    assert page.status_code == 200 and "<marimo-server-token" in page.text
    server_token = re.search(r'<marimo-server-token[^>]*data-token="([^"]+)"', page.text).group(1)
    log("editor page through the notebook host:", page.status_code, len(page.text), "bytes")
    # the pod's marimo answers nothing useful without its token (its RunPod URL is public)
    import httpx

    sess = next(x for x in st.notebooks.sessions.values() if x.slug == "cuda")
    bare = httpx.get(sess.upstream + s["url"], timeout=30, follow_redirects=True)
    assert "<marimo-server-token" not in bare.text, "marimo served the editor without its token"
    log("pod's marimo without its token:", bare.status_code, "(no editor)")
    # the WebSocket (marimo sends the notebook, then `ready`), and code run in the pod's kernel through marimo's own
    # api, its output coming back on the WebSocket: the editor's path end to end
    sid = f"s_{uuid.uuid4().hex[:6]}"
    with nb_ws_connect(client, url + f"ws?session_id={sid}") as w:
        events = []
        while "ready" not in events and len(events) < 50:
            events.append(w.receive_json().get("event"))
        log("websocket events:", events)
        code = CUDA_NB.split("def _():\n", 1)[1].split("    return", 1)[0]
        code = "\n".join(x[4:] for x in code.splitlines())
        r = client.post(url + "api/kernel/scratchpad/run", json={"code": code},
                        headers={"Marimo-Session-Id": sid, "Marimo-Server-Token": server_token})  # fmt: skip
        assert r.status_code == 200, r.text
        text, end = "", time.time() + 180
        while time.time() < end and "matmul on" not in text:
            m = w.receive_json()
            if m.get("event") == "console":
                text += m["data"]["console"]["content"].get("text") or ""
        log("kernel output:", text.strip())
        assert re.search(r"cuda True \S", text) and "matmul on cuda" in text
    # nobody uses it: it stops as idle and the pod goes
    t = time.time()
    wait_until(lambda: session(client, project, "cuda") is None, 240, 3)
    wait_until(lambda: client.portal.call(gpu.api.pod, pod_id) is None, 120, 5)
    log(f"stopped as idle after {time.time() - t:.0f}s; RunPod no longer has pod {pod_id}")
    assert client.get("/api/gpu").json()["pods"] == []


def test_live_session_cap(client, project, gpu):
    st = client.app.state.lh
    st.s.gpu_session_cap_usd = 0.008  # ~2-3 min at $0.17-0.27/h, boot included
    make(client, project, "cuda", CUDA_NB)
    s = start_gpu_session(client, project, "cuda")
    pod_id = s["gpu"]["pod"]
    t = time.time()
    while session(client, project, "cuda") is not None and time.time() - t < 600:
        client.post(f"/api/p/{project}/notebooks/cuda/session/heartbeat", json={"client": "live"})  # not idle
        time.sleep(5)
    assert session(client, project, "cuda") is None
    wait_until(lambda: client.portal.call(gpu.api.pod, pod_id) is None, 120, 5)
    line = json.loads((st.s.data_dir / "gpu" / "spend.jsonl").read_text().splitlines()[-1])
    log("ended:", line["message"], "cost", line["cost_usd"])
    assert line["message"].startswith("GPU cost cap reached") and line["cost_usd"] < 0.012


def test_live_watchdog(client, gpu):
    st = client.app.state.lh
    st.s.gpu_watchdog_seconds = 60
    t = time.time()
    pod = client.portal.call(gpu.start, "job", "p", "job_watchdog", ["any"], 0.05)
    log(f"pod {pod.pod} ready after {time.time() - t:.0f}s; the api stops calling it now")
    pod.last_ping = time.time() + 3600  # the api's loop leaves it alone
    t = time.time()
    wait_until(lambda: client.portal.call(gpu.api.pod, pod.pod) is None, 300, 5)
    log(f"the pod terminated itself {time.time() - t:.0f}s after the api's last call (watchdog 60 s)")
    client.portal.call(gpu.end, pod, "ended", "watchdog test")


def test_live_orphans(client, gpu):
    st = client.app.state.lh
    pod, err = None, ""
    for gid, cloud in [("NVIDIA RTX A4000", "COMMUNITY"), ("NVIDIA RTX A4500", "COMMUNITY"),
                       ("Tesla V100-SXM2-16GB", "COMMUNITY"), ("NVIDIA RTX 2000 Ada Generation", "SECURE"),
                       ("NVIDIA RTX A4000", "SECURE")]:  # fmt: skip
        pod, err = client.portal.call(gpu.api.deploy, {
            "cloudType": cloud, "gpuCount": 1, "volumeInGb": 0, "containerDiskInGb": 20, "gpuTypeId": gid,
            "name": f"learnhub-{INSTANCE}-s-orphan01", "imageName": st.s.gpu_image, "dockerArgs": "sleep 900",
            "ports": "8080/http", "env": []})  # fmt: skip
        if pod:
            break
    assert pod, err
    log("an orphan:", pod["id"])
    try:
        assert client.portal.call(gpu.sweep) == [pod["id"]]
        wait_until(lambda: client.portal.call(gpu.api.pod, pod["id"]) is None, 120, 5)
        log("the sweep terminated it")
    finally:
        client.portal.call(gpu.api.terminate, pod["id"])


# ------------------------------------------------------------------------------------------------ the build
@pytest.fixture
def cpu_sandbox(client):
    """The CPU sandbox from its image (torch CPU, torch_geometric; internet through Docker's bridge here)."""
    if not shutil.which("docker") or subprocess.run(["docker", "image", "inspect", SANDBOX_IMAGE],
                                                    capture_output=True).returncode != 0:  # fmt: skip
        pytest.skip(f"no {SANDBOX_IMAGE} image (docker build -t {SANDBOX_IMAGE} apps/server/sandbox)")
    st = client.app.state.lh
    port, nb_port = free_port(), free_port()
    name, token = f"lh-sbx-gpu-live-{port}", uuid.uuid4().hex
    subprocess.run([
        "docker", "run", "-d", "--rm", "--name", name, f"--runtime={runtime()}", "--user", "1000:1000", "--read-only",
        "--tmpfs", "/tmp:size=1g,mode=1777", "--tmpfs", "/data:size=3g,mode=1777", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges:true", "--memory", "6g", "--pids-limit", "1024",
        "-e", f"LEARNHUB_SANDBOX_TOKEN={token}", "-e", f"SANDBOX_NB_PORT_MIN={nb_port}",
        "-v", f"{st.s.repos_dir}:/repos:ro", "-p", f"127.0.0.1:{port}:8080", "-p", f"127.0.0.1:{nb_port}:{nb_port}",
        SANDBOX_IMAGE,
    ], check=True, capture_output=True)  # fmt: skip
    url = f"http://127.0.0.1:{port}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(120):
        try:
            opener.open(url + "/health", timeout=2)
            break
        except OSError:
            time.sleep(0.5)
    st.s.sandbox_url, st.s.sandbox_token = url, token
    st.s.notebook_host = st.nbproxy.host = "127.0.0.1"
    yield name
    subprocess.run(["docker", "rm", "-f", name], capture_output=True)


GOAL = ("Train a 2-layer GCN (torch_geometric GCNConv) for node classification on the Cora citation graph "
        "(torch_geometric.datasets.Planetoid). Plot the training loss and the validation accuracy per epoch, and "
        "report the test accuracy of the trained model.")  # fmt: skip


def test_live_build(client, project, gpu, cpu_sandbox):
    if os.environ.get("LH_LIVE_KIMI") != "1" or not _env("OPENROUTER_API_KEY"):
        pytest.skip("the build needs LH_LIVE_KIMI=1 and an OpenRouter key")
    st = client.app.state.lh
    t = time.time()
    r = client.post(
        f"/api/p/{project}/jobs",
        json={
            "kind": "notebook_build",
            "title": "Build notebook: GCN on Cora",
            "cost_cap_usd": 1.5,
            "params": {"notebook": "gcn_cora", "title": "GCN on Cora", "goal": GOAL, "gpu": "any", "model": MODEL},
        },
    )
    assert r.status_code == 201, r.text
    job_id, seen = r.json()["id"], 0
    while time.time() - t < 3600:
        lg = client.get(f"/api/p/{project}/jobs/{job_id}/log?after={seen}").json()
        for x in lg["lines"]:
            log(f"  [{x['level']}] {x['msg'][:400]}")
            seen = x["n"]
        if lg["status"] in ("done", "failed", "cancelled"):
            break
        time.sleep(3)
    j = client.get(f"/api/p/{project}/jobs/{job_id}").json()
    r = j["result"]
    log(
        "job:",
        j["status"],
        j["error"],
        "model $",
        j["cost_usd"],
        "GPU",
        j.get("gpu"),
        "result",
        {k: r.get(k) for k in ("ok", "cpu_ok", "gpu", "gpu_cost_usd", "artifacts", "runs", "trainings")},
    )
    log("summary:", r.get("summary"))
    log(f"build took {time.time() - t:.0f}s")
    assert j["status"] == "done", job_log(client, project, job_id)[-20:]
    assert r["ok"] and r["cpu_ok"] and r["trainings"] >= 1 and r["gpu_cost_usd"] > 0
    assert j["gpu"]["status"] == "ended" and not gpu.pods
    man = json.loads(client.get(f"/api/p/{project}/file/notebooks/gcn_cora.artifacts.json").text)
    log("manifest:", {p: m["size"] for p, m in man["files"].items()})
    assert any(p.endswith(".pt") or p.endswith(".pth") for p in man["files"]) and man["files"]
    assert all(st.blobs.exists(m["sha256"]) for m in man["files"].values())
    src = client.get(f"/api/p/{project}/file/notebooks/gcn_cora.py").text
    log("notebook:\n" + src)
    # later, without a GPU: the notebook runs on the CPU sandbox from its artifacts and shows the curves
    t = time.time()
    job = client.post(f"/api/p/{project}/notebooks/gcn_cora/run").json()
    run = wait_until(lambda: (x := client.get(f"/api/p/{project}/jobs/{job['id']}").json())["status"] in
                     ("done", "failed") and x, 600, 3)  # fmt: skip
    log(f"CPU run: {run['status']} {run['result']} in {time.time() - t:.0f}s")
    out = client.get(f"/api/p/{project}/notebooks/gcn_cora/outputs").json()
    images = sum(1 for c in out["cells"] for o in c["outputs"] if o["kind"] == "image")
    errors = [e for c in out["cells"] for e in c["errors"]]
    log("CPU outputs:", images, "figures,", len(errors), "errors")
    assert run["status"] == "done" and run["result"]["exit_code"] == 0 and images >= 1 and not errors
    # and opening it on CPU: a session on the sandbox, the editor through the notebook host
    r = client.post(f"/api/p/{project}/notebooks/gcn_cora/session", json={"client": "live", "compute": "cpu"})
    assert r.status_code == 200 and r.json()["compute"] == "cpu", r.text
    page = client.get(nb_open(client, project, "gcn_cora"))
    assert page.status_code == 200 and "<marimo-server-token" in page.text
    client.delete(f"/api/p/{project}/notebooks/gcn_cora/session?client=live&force=true")
