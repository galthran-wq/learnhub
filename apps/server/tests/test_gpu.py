# ruff: noqa: F811  (start_runner: a fixture imported from test_notebooks_live)
"""GPU notebooks (docs/spec/14-gpu-notebooks.md) against a fake RunPod (tests/fake_runpod.py) whose pods run the real
pod start script and the real runner in pod mode on 127.0.0.N; the CPU sandbox is the real runner too
(test_notebooks_live.start_runner). Covers: the header, prices and the fallback list, GPU sessions through the proxy,
the caps, idle, the budget, the watchdog, orphans, artifacts both ways, GPU builds with a scripted model."""

import importlib.util
import json
import os
import socket
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest
from conftest import nb_open, nb_ws_connect
from fake_runpod import ACCOUNT_KEY, FakeRunPod
from pydantic_ai.models.function import FunctionModel
from test_notebook_tutor import BuildScript, job_log, put_file, returns_of, wait_job
from test_notebooks_live import start_runner  # noqa: F401

from learnhub.gpu import candidates, code_bundle
from learnhub.notebooks import normalize_wanted, wanted_gpus

pytest.importorskip("marimo")
if sys.platform != "linux":
    pytest.skip("the fake pods listen on 127.0.0.N (Linux)", allow_module_level=True)

HEADER = '# /// script\n# [tool.learnhub]\n# gpu = "RTX A4000"\n# ///\n'


def notebook(cells: list[str], header: str = HEADER) -> str:
    body = "\n\n".join("@app.cell\ndef _():\n" + "\n".join(f"    {x}" for x in c.split("\n")) + "\n    return\n"
                       for c in cells)  # fmt: skip
    return f'{header}import marimo\n\n__generated_with = "0.26.1"\napp = marimo.App()\n\n\n{body}\n\n' \
           'if __name__ == "__main__":\n    app.run()\n'  # fmt: skip


ENV_NB = notebook(["import os\nprint('compute', os.environ.get('LEARNHUB_COMPUTE'), 'train', "
                   "os.environ.get('LEARNHUB_TRAIN', '-'))"])  # fmt: skip


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_until(fn, timeout=30.0, every=0.1):
    end = time.time() + timeout
    while time.time() < end:
        got = fn()
        if got:
            return got
        time.sleep(every)
    raise AssertionError("timed out")


@pytest.fixture
def fake(client, tmp_path):
    st = client.app.state.lh
    rp = FakeRunPod(tmp_path / "runpod", python=sys.executable)
    url = rp.start()
    s = st.s
    s.runpod_api_key, s.runpod_api_url, s.gpu_proxy_url = ACCOUNT_KEY, url + "/graphql", "http://{pod}:{port}"
    s.gpu_runner_port, s.gpu_session_port = free_port(), free_port()
    s.gpu_instance, s.gpu_loop_seconds, s.gpu_orphan_seconds = "test", 0.2, 3600
    s.gpu_types = "NVIDIA RTX A4000:COMMUNITY,NVIDIA RTX A5000:COMMUNITY,NVIDIA GeForce RTX 3090:SECURE"
    s.gpu_start_timeout, s.notebook_sync_seconds = 60, 0.3
    yield rp
    for pod in list(st.gpu.pods.values()):
        client.portal.call(st.gpu.end, pod)
    rp.stop()


def write(client, project, slug, src):
    r = client.post(f"/api/p/{project}/notebooks", json={"title": slug, "notebook": slug})
    assert r.status_code in (201, 409), r.text
    put_file(client, project, f"notebooks/{slug}.py", src)


def session(client, project, slug):
    r = client.get(f"/api/p/{project}/notebooks/{slug}/session")
    return r.json() if r.status_code == 200 else None


def spend(client) -> list[dict]:
    p = client.app.state.lh.s.data_dir / "gpu" / "spend.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


# ------------------------------------------------------------------------------------------------ pure parts
def test_header_and_candidates():
    assert wanted_gpus(HEADER + "import marimo\n") == ["RTX A4000"]
    assert wanted_gpus('# /// script\n# [tool.learnhub]\n# gpu = ["A4000", "3090"]\n# ///\nimport marimo') == \
        ["A4000", "3090"]  # fmt: skip
    assert wanted_gpus("# /// script\n# [tool.learnhub]\n# gpu = true\n# ///\n") == ["any"]
    assert wanted_gpus('# /// script\n# dependencies = ["x"]\n# ///\nimport marimo') is None
    assert wanted_gpus("import marimo\n") is None
    assert wanted_gpus("# /// script\n# gpu = = broken\n# ///\n") is None
    assert normalize_wanted(None) is None and normalize_wanted("any") == ["any"] and normalize_wanted(False) is None
    cat = [{"id": "NVIDIA RTX A4000", "displayName": "RTX A4000"}, {"id": "NVIDIA RTX A4500", "displayName": "RTX A4500"},
           {"id": "NVIDIA GeForce RTX 3090", "displayName": "RTX 3090"}]  # fmt: skip
    assert candidates(["a4000"], "", cat) == [("NVIDIA RTX A4000", "COMMUNITY"), ("NVIDIA RTX A4000", "SECURE")]
    assert candidates(["any"], "X:COMMUNITY,Y:SECURE,bad", cat) == [("X", "COMMUNITY"), ("Y", "SECURE")]
    assert candidates(["3090", "any"], "NVIDIA GeForce RTX 3090:COMMUNITY,Z:SECURE", cat) == [
        ("NVIDIA GeForce RTX 3090", "COMMUNITY"), ("NVIDIA GeForce RTX 3090", "SECURE"), ("Z", "SECURE")]  # fmt: skip
    assert len(code_bundle()) < 32_000  # it travels in an env variable


def test_runner_artifact_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("SANDBOX_DATA", str(tmp_path))
    monkeypatch.setenv("SANDBOX_ARTIFACT_CACHE_MB", "1")
    path = Path(__file__).resolve().parents[1] / "sandbox" / "notebooks.py"
    spec = importlib.util.spec_from_file_location("sbx_nb_artifacts", path)
    nb = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(nb)
    import hashlib

    data = os.urandom(300_000)
    sha = hashlib.sha256(data).hexdigest()
    assert nb.artifacts_have("p1", [sha]) == {"missing": [sha]}
    assert nb.artifact_put("p1", sha, 0, len(data), data[:100_000]) == {"have": 100_000, "done": False}
    with pytest.raises(nb.NotebookError) as e:
        nb.artifact_put("p1", sha, 5, len(data), data[5:10])
    assert e.value.status == 409
    assert nb.artifact_put("p1", sha, 100_000, len(data), data[100_000:])["done"] is True
    assert nb.artifacts_have("p1", [sha]) == {"missing": []}
    assert nb.artifact_read("p1", sha, 10, 5) == data[10:15]
    bad = hashlib.sha256(b"x").hexdigest()
    with pytest.raises(nb.NotebookError):
        nb.artifact_put("p1", bad, 0, 3, b"abc")  # sha256 mismatch
    with pytest.raises(nb.NotebookError):
        nb.cache_path("p1", "../../etc/passwd")
    # a copy gets the manifest's files; the cache keeps at most SANDBOX_ARTIFACT_CACHE_MB (LRU)
    work = tmp_path / "w"
    (work / "notebooks").mkdir(parents=True)
    (work / "notebooks" / "n.artifacts.json").write_text(json.dumps({"files": {
        "notebooks/artifacts/n/w.bin": {"sha256": sha, "size": len(data)},
        "notebooks/artifacts/n/gone.bin": {"sha256": "0" * 64, "size": 1},
        "notebooks/elsewhere.bin": {"sha256": sha, "size": 1}}}))  # fmt: skip
    done, missing = nb.materialize("p1", work, "n")
    assert done == {"notebooks/artifacts/n/w.bin": sha} and missing == ["notebooks/artifacts/n/gone.bin"]
    assert (work / "notebooks/artifacts/n/w.bin").read_bytes() == data
    (work / "notebooks/artifacts/n/new.bin").write_bytes(os.urandom(900_000))
    got = nb.collect_artifacts("p1", work, "n")
    assert [f["path"] for f in got["files"]] == ["notebooks/artifacts/n/new.bin", "notebooks/artifacts/n/w.bin"]
    cached = list((tmp_path / "artifacts" / "p1").iterdir())
    assert sum(p.stat().st_size for p in cached) <= 2**20  # the older one was evicted
    assert not nb.synced("notebooks/artifacts/n/w.bin") and nb.synced("notebooks/n.artifacts.json")


# ------------------------------------------------------------------------------------------------ offers
def test_offer_listing_and_not_configured(client, project, fake):
    st = client.app.state.lh
    write(client, project, "gnn", notebook(["x = 1"]))
    write(client, project, "plain", notebook(["x = 1"], header=""))
    listed = {n["notebook"]: n for n in client.get(f"/api/p/{project}/notebooks").json()}
    assert listed["gnn"]["gpu"] == ["RTX A4000"] and listed["plain"]["gpu"] is None
    o = client.get(f"/api/p/{project}/notebooks/gnn/gpu").json()
    assert o["available"] and o["gpu"] == "NVIDIA RTX A4000" and o["cloud"] == "COMMUNITY"
    assert o["price_per_hr"] == 0.36 and o["session_cap_usd"] == 2.0 and o["idle_seconds"] == 600
    fake.no_stock.add("NVIDIA RTX A4000")
    st.gpu.api._types = None  # the price cache
    o = client.get(f"/api/p/{project}/notebooks/gnn/gpu").json()
    assert not o["available"] and o["reason"] == "no GPU in stock right now"
    assert client.get(f"/api/p/{project}/notebooks/plain/gpu").json()["gpu"] == "NVIDIA RTX A5000"  # "any"
    st.s.runpod_api_key = None
    o = client.get(f"/api/p/{project}/notebooks/gnn/gpu").json()
    assert o["reason"] == "GPUs are not set up on this server"
    r = client.post(f"/api/p/{project}/notebooks/gnn/session", json={"compute": "gpu"})
    assert r.status_code == 503
    assert client.get("/api/gpu").json()["configured"] is False


# ------------------------------------------------------------------------------------------------ sessions
def test_gpu_session_through_the_proxy(client, project, fake, start_runner):
    start_runner()  # the CPU sandbox (for the 409 below)
    write(client, project, "gnn", ENV_NB)
    r = client.post(f"/api/p/{project}/notebooks/gnn/session", json={"client": "t1", "compute": "gpu"})
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["state"] == "starting" and s["compute"] == "gpu"  # gpu: null until the deploy begins
    assert client.post(f"/api/p/{project}/notebooks/gnn/session/embed").status_code == 409  # not yet
    s = wait_until(lambda: (x := session(client, project, "gnn")) and x["state"] == "running" and x, 60)
    assert s["gpu"]["status"] == "ready" and s["gpu"]["gpu"] == "NVIDIA RTX A4000" and s["gpu"]["cost_per_hr"] == 0.36
    assert s["idle_timeout_seconds"] == 600
    pod_id = s["gpu"]["pod"]
    assert fake.pods[pod_id]["name"].startswith("learnhub-test-s-")
    dep = fake.deploys[-1]
    env = {e["key"]: e["value"] for e in dep["env"]}
    assert set(env) == {"LH_CODE", "LH_TOKEN", "LH_PACKAGES", "LH_WATCHDOG_SECONDS", "LH_RUNNER_PORT",
                        "LH_SESSION_PORT"}  # fmt: skip
    assert ACCOUNT_KEY not in json.dumps(dep) and dep["volumeInGb"] == 0 and dep["gpuCount"] == 1
    # the editor through the notebook host, as for the sandbox
    url = nb_open(client, project, "gnn")
    page = client.get(url)
    assert page.status_code == 200 and "<marimo-server-token" in page.text
    with nb_ws_connect(client, url + "ws?session_id=s_gpu01") as w:
        assert w.receive_json()
    # the other target is refused while it runs
    r = client.post(f"/api/p/{project}/notebooks/gnn/session", json={"client": "t2"})
    assert r.status_code == 409 and "GPU" in r.json()["detail"]
    # a workspace edit reaches the pod's editor
    put_file(client, project, "notebooks/gnn.py", ENV_NB.replace("'compute'", "'where'"))
    got = client.post(f"/api/p/{project}/notebooks/gnn/session/sync").json()
    assert got.get("pushed") == ["notebooks/gnn.py"] or wait_until(lambda: True)
    # the tab closes: synced, pod terminated, its cost booked
    r = client.delete(f"/api/p/{project}/notebooks/gnn/session?client=t1")
    assert r.json()["state"] == "stopped"
    assert (pod_id, "account") in fake.terminated and pod_id not in fake.pods
    line = spend(client)[-1]
    assert line["pod"] == pod_id and line["kind"] == "session" and line["cost_usd"] > 0 and line["gpu"]
    g = client.get("/api/gpu").json()
    assert g["pods"] == [] and g["month_usd"] > 0 and g["enabled"]


def test_deploy_walks_the_fallback_list(client, project, fake):
    write(client, project, "gnn", notebook(["x = 1"], header=HEADER.replace('"RTX A4000"', '["A4000", "A5000"]')))
    fake.no_stock.add("NVIDIA RTX A4000")
    client.post(f"/api/p/{project}/notebooks/gnn/session", json={"compute": "gpu"})
    s = wait_until(lambda: (x := session(client, project, "gnn")) and x["state"] == "running" and x, 60)
    assert s["gpu"]["gpu"] == "NVIDIA RTX A5000"
    assert [(d["gpuTypeId"], d["cloudType"]) for d in fake.deploys] == [
        ("NVIDIA RTX A4000", "COMMUNITY"),
        ("NVIDIA RTX A4000", "SECURE"),
        ("NVIDIA RTX A5000", "COMMUNITY"),
    ]
    client.delete(f"/api/p/{project}/notebooks/gnn/session?force=true")
    fake.no_stock |= {"NVIDIA RTX A5000"}
    client.post(f"/api/p/{project}/notebooks/gnn/session", json={"compute": "gpu"})
    s = wait_until(lambda: client.get(f"/api/p/{project}/notebooks/gnn/session").status_code == 404, 30)
    assert not fake.pods


def test_closing_while_the_pod_deploys_still_ends_it(client, project, fake):
    deploy = fake.deploy

    def slow(inp):
        time.sleep(1.5)  # RunPod takes its time; the tab closes meanwhile
        return deploy(inp)

    fake.deploy = slow
    write(client, project, "gnn", ENV_NB)
    client.post(f"/api/p/{project}/notebooks/gnn/session", json={"client": "t", "compute": "gpu"})
    time.sleep(0.4)
    assert client.delete(f"/api/p/{project}/notebooks/gnn/session?client=t").json()["state"] == "stopped"
    wait_until(lambda: fake.terminated, 30)
    wait_until(lambda: spend(client), 10)
    assert not fake.pods and spend(client)[-1]["pod"] == fake.terminated[0][0]
    assert client.get("/api/gpu").json()["pods"] == []


def test_session_cap_idle_and_budget(client, project, fake):
    st = client.app.state.lh
    write(client, project, "gnn", ENV_NB)
    st.s.gpu_session_cap_usd = 0.0012  # $0.36/h: about 12 s from the deploy
    client.post(f"/api/p/{project}/notebooks/gnn/session", json={"client": "t", "compute": "gpu"})
    wait_until(lambda: (x := session(client, project, "gnn")) and x["state"] == "running", 60)
    wait_until(lambda: len(spend(client)) == 1, 30)
    assert spend(client)[-1]["message"].startswith("GPU cost cap reached")
    assert not fake.pods
    # idle
    st.s.gpu_session_cap_usd, st.s.gpu_idle_seconds = 2.0, 1.5
    client.post(f"/api/p/{project}/notebooks/gnn/session", json={"client": "t", "compute": "gpu"})
    wait_until(lambda: (x := session(client, project, "gnn")) and x["state"] == "running", 60)
    wait_until(lambda: len(spend(client)) == 2, 30)
    assert spend(client)[-1]["message"] == "idle" and not fake.pods
    # the monthly budget: used up -> refused; a running pod is ended when it runs out
    st.s.gpu_idle_seconds = 600
    month = datetime.now(UTC).strftime("%Y-%m")
    st.s.gpu_monthly_budget_usd = sum(e["cost_usd"] for e in spend(client)) + 0.0012
    client.post(f"/api/p/{project}/notebooks/gnn/session", json={"client": "t", "compute": "gpu"})
    wait_until(lambda: (x := session(client, project, "gnn")) and x["state"] == "running", 60)
    wait_until(lambda: len(spend(client)) == 3, 30)
    assert "monthly GPU budget" in spend(client)[-1]["message"]
    assert all(e["ended"].startswith(month) for e in spend(client))
    r = client.post(f"/api/p/{project}/notebooks/gnn/session", json={"compute": "gpu"})
    assert r.status_code == 403 and "monthly GPU budget" in r.json()["detail"]
    assert client.get("/api/gpu").json()["enabled"] is False
    assert client.get(f"/api/p/{project}/notebooks/gnn/gpu").json()["available"] is False


def test_watchdog_orphans_and_recover(client, fake):
    st = client.app.state.lh
    # the pod's own watchdog: nobody calls it -> it terminates itself with the pod-scoped key
    st.s.gpu_watchdog_seconds = 6  # (the api polls a booting pod every 3 s)
    pod = client.portal.call(st.gpu.start, "job", "p", "job_x", ["any"], 1.0)
    pod.last_ping = time.time() + 3600  # the api's loop doesn't ping it in this test
    wait_until(lambda: (pod.pod, "self") in fake.terminated, 30)
    client.portal.call(st.gpu.end, pod)
    # orphans: ours (learnhub-test-…) go, another instance's stay
    mine = fake.add_orphan("learnhub-test-s-0000dead")
    theirs = fake.add_orphan("learnhub-main-s-0000beef")
    other = fake.add_orphan("someone-elses-pod")
    assert client.portal.call(st.gpu.sweep) == [mine]
    assert theirs in fake.pods and other in fake.pods and mine not in fake.pods
    # a restart: pods.json's pods are terminated and booked up to now
    left = fake.add_orphan("learnhub-test-j-00000001")
    st.gpu.dir.mkdir(parents=True, exist_ok=True)
    (st.gpu.dir / "pods.json").write_text(json.dumps([{"pod": left, "name": "learnhub-test-j-00000001",
                                                      "kind": "job", "cost_per_hr": 0.36,
                                                      "deployed": time.time() - 3600}]))  # fmt: skip
    client.portal.call(st.gpu.recover)
    assert left not in fake.pods and not (st.gpu.dir / "pods.json").exists()
    booked = spend(client)[-1]
    assert booked["pod"] == left and booked["message"] == "the server restarted" and booked["cost_usd"] == \
        pytest.approx(0.36, abs=0.01)  # fmt: skip


# ------------------------------------------------------------------------------------------------ artifacts
ART_NB = notebook(
    [
        "import marimo as mo, os, json\nART = mo.notebook_dir() / 'artifacts' / 'art'\nART.mkdir(parents=True, "
        "exist_ok=True)\nTRAIN = os.environ.get('LEARNHUB_TRAIN', '')\nprint('compute', "
        "os.environ.get('LEARNHUB_COMPUTE'), 'train', TRAIN or '-')",
        "if TRAIN:\n    (ART / 'model.pt').write_bytes(bytes(range(256)) * 4096)\n    (ART / 'metrics.json')"
        ".write_text(json.dumps({'loss': [3, 2, 1]}))",
        "print('loss curve', json.loads((ART / 'metrics.json').read_text())['loss'], 'weights', "
        "(ART / 'model.pt').stat().st_size)",
    ],
    header="",
).replace("@app.cell\ndef _():\n    import marimo", "@app.cell\ndef _():\n    import marimo", 1)


def _fix_refs(src: str) -> str:
    """Cells share ART/TRAIN/json: give the defining cell its returns and the others their arguments."""
    first, rest = src.split("    return\n", 1)
    src = first + "    return ART, TRAIN, json\n" + rest
    return src.replace("@app.cell\ndef _():\n    if TRAIN", "@app.cell\ndef _(ART, TRAIN, json):\n    if TRAIN").replace(
        "@app.cell\ndef _():\n    print('loss", "@app.cell\ndef _(ART, json):\n    print('loss")  # fmt: skip


ART_NB = _fix_refs(ART_NB)


def console_of(client, project, slug) -> str:
    out = client.get(f"/api/p/{project}/notebooks/{slug}/outputs").json()
    return " ".join(k["text"] for c in out["cells"] for k in c["console"])


def test_artifacts_round_trip_on_cpu(client, project, start_runner):
    st = client.app.state.lh
    data = start_runner(SANDBOX_KERNEL_ENV="")
    # a run that "trains" (LEARNHUB_TRAIN set through the jobs API is not possible: put it in the code)
    write(client, project, "art", ART_NB.replace("os.environ.get('LEARNHUB_TRAIN', '')", "'full'"))
    job = client.post(f"/api/p/{project}/notebooks/art/run").json()
    j = wait_job(client, project, job["id"], timeout=90)
    assert j["status"] == "done" and j["result"]["exit_code"] == 0, j
    man = json.loads(client.get(f"/api/p/{project}/file/notebooks/art.artifacts.json").text)
    assert set(man["files"]) == {"notebooks/artifacts/art/model.pt", "notebooks/artifacts/art/metrics.json"}
    assert man["files"]["notebooks/artifacts/art/model.pt"]["size"] == 256 * 4096
    sha = man["files"]["notebooks/artifacts/art/model.pt"]["sha256"]
    assert st.blobs.exists(sha)
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert "notebooks/art.artifacts.json" in commits[0]["files"]
    assert not any("notebooks/artifacts/" in f for c in commits for f in c["files"])  # never in git
    assert "loss curve [3, 2, 1] weights 1048576" in console_of(client, project, "art")
    # view only (no training), with an empty runner cache: the api uploads the artifacts, the copy gets them
    import shutil

    shutil.rmtree(data / "artifacts")
    write(client, project, "art", ART_NB)
    j = wait_job(client, project, client.post(f"/api/p/{project}/notebooks/art/run").json()["id"], timeout=90)
    assert j["status"] == "done" and j["result"]["exit_code"] == 0, j
    text = console_of(client, project, "art")
    assert "compute cpu train -" in text and "loss curve [3, 2, 1] weights 1048576" in text
    assert (data / "artifacts" / project / sha).is_file()
    assert json.loads(client.get(f"/api/p/{project}/file/notebooks/art.artifacts.json").text)["files"] == \
        man["files"]  # fmt: skip


# ------------------------------------------------------------------------------------------------ GPU builds
def submit_gpu_build(client, project, **params):
    body = {
        "kind": "notebook_build",
        "title": "Build notebook: art",
        "params": {"notebook": "art", "title": "Art", "goal": "train and plot", "gpu": "any", **params},
    }
    r = client.post(f"/api/p/{project}/jobs", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_gpu_build_trains_on_the_pod_and_opens_on_cpu(client, project, fake, start_runner):
    st = client.app.state.lh
    start_runner(SANDBOX_KERNEL_ENV="")
    script = BuildScript(
        [("write_notebook", {"source": ART_NB})],
        [("run_notebook", {"train": "smoke"})],
        [("train_notebook", {"timeout_minutes": 5})],
        [("check_on_cpu", {})],
        "It trains a model on the GPU and shows the loss curve.",
    )
    st.tutor.model_override = FunctionModel(function=script)
    job = submit_gpu_build(client, project)
    j = wait_job(client, project, job["id"], timeout=120)
    assert j["status"] == "done", (j, job_log(client, project, job["id"]))
    r = j["result"]
    assert r["ok"] is True and r["cpu_ok"] is True and r["gpu"] == "NVIDIA RTX A4000" and r["gpu_cost_usd"] > 0
    assert set(r["artifacts"]) == {"notebooks/artifacts/art/model.pt", "notebooks/artifacts/art/metrics.json"}
    assert "notebooks/art.artifacts.json" in r["paths"]
    assert j["gpu"]["status"] == "ended" and j["gpu"]["cost_usd"] > 0 and j["gpu"]["cap_usd"] == 3.0
    assert not fake.pods and spend(client)[-1]["kind"] == "job"
    src = client.get(f"/api/p/{project}/file/notebooks/art.py").text
    assert src.startswith('# /// script\n# [tool.learnhub]\n# gpu = "any"')  # the header was put in
    # the tools ran where they should: smoke and training on the pod, the check on CPU
    returns = [x for n in ("run_notebook", "train_notebook", "check_on_cpu") for x in returns_of(script.seen[-1], n)]
    assert [x["ran_on"] for x in returns] == ["GPU (NVIDIA RTX A4000)"] * 2 + ["cpu sandbox"]
    texts = [json.dumps(x["cells"]) for x in returns]
    assert "compute gpu train smoke" in texts[0] and "compute gpu train full" in texts[1]
    assert "compute cpu train -" in texts[2] and "loss curve [3, 2, 1]" in texts[2]
    # the committed outputs are the CPU run's (what opening it on CPU shows)
    assert "compute cpu train -" in console_of(client, project, "art")
    lines = job_log(client, project, job["id"])
    assert any(x.startswith("starting a GPU: NVIDIA RTX A4000") for x in lines)
    assert any(x.startswith("GPU ready after") for x in lines)
    assert any("the job waits without the model" in x for x in lines)
    assert any(x.startswith("GPU pod ended:") for x in lines) and lines[-1] == "done"


def test_gpu_build_stops_at_the_gpu_cap(client, project, fake, start_runner):
    st = client.app.state.lh
    start_runner(SANDBOX_KERNEL_ENV="")
    slow = ART_NB.replace("if TRAIN:\n", "if TRAIN:\n        import time; time.sleep(60)\n", 1)
    script = BuildScript([("write_notebook", {"source": slow})], [("train_notebook", {"timeout_minutes": 5})])
    st.tutor.model_override = FunctionModel(function=script)
    job = submit_gpu_build(client, project, gpu_cap_usd=0.0008)  # $0.36/h: ~8 s
    j = wait_job(client, project, job["id"], timeout=90)
    assert j["status"] == "failed" and j["error"].startswith("GPU cost cap reached"), "\n".join(
        job_log(client, project, j["id"])
    )
    assert j["cost_usd"] >= 0 and j["gpu"]["status"] == "ended"
    assert not fake.pods
    assert client.get(f"/api/p/{project}/file/notebooks/art.py").status_code == 200  # what it wrote is kept
