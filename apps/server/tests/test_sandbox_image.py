"""The sandbox image itself (apps/server/sandbox/Dockerfile): built here, run as a container the way compose.yaml
runs it (non-root, read-only root, no capabilities; gVisor `runsc` when this Docker has it, else runc), then a
headless notebook run with torch, torch_geometric and matplotlib, and an editor session through the api's proxy.

Opt-in (the image is ~2.3 GB): LEARNHUB_TEST_SANDBOX_IMAGE=1 uv run pytest tests/test_sandbox_image.py
LEARNHUB_TEST_SANDBOX_RUNTIME=runc|runsc overrides the runtime.
"""

import os
import shutil
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest
from conftest import nb_open, nb_ws_connect

pytestmark = pytest.mark.skipif(
    os.environ.get("LEARNHUB_TEST_SANDBOX_IMAGE") != "1" or not shutil.which("docker"),
    reason="set LEARNHUB_TEST_SANDBOX_IMAGE=1 (needs Docker; builds the sandbox image)",
)

SANDBOX = Path(__file__).resolve().parents[1] / "sandbox"
IMAGE = "learnhub-sandbox:pytest"
TOKEN = "image-test-token"

NOTEBOOK = """import marimo

__generated_with = "0.26.1"
app = marimo.App()


@app.cell
def _():
    import marimo as mo
    import matplotlib.pyplot as plt
    import torch
    import torch_geometric
    from torch_geometric.data import Data
    return Data, mo, plt, torch, torch_geometric


@app.cell
def _(Data, torch):
    edge_index = torch.tensor([[0, 1, 1, 2], [1, 0, 2, 1]])
    g = Data(x=torch.randn(3, 4), edge_index=edge_index)
    print("nodes", g.num_nodes, "edges", g.num_edges)
    return


@app.cell
def _(plt, torch):
    fig, ax = plt.subplots()
    ax.plot(torch.arange(10).tolist())
    fig
    return


@app.cell
def _():
    import urllib.request
    try:
        urllib.request.urlopen("http://example.com", timeout=3)
        net = "NET"
    except Exception:
        net = "NO_NET"
    print(net)
    return


if __name__ == "__main__":
    app.run()
"""


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def runtime() -> str:
    forced = os.environ.get("LEARNHUB_TEST_SANDBOX_RUNTIME")
    if forced:
        return forced
    info = subprocess.run(["docker", "info", "--format", "{{json .Runtimes}}"], capture_output=True, text=True)
    return "runsc" if "runsc" in info.stdout else "runc"


@pytest.fixture(scope="module")
def image():
    subprocess.run(["docker", "build", "-q", "-t", IMAGE, str(SANDBOX)], check=True, capture_output=True)
    return IMAGE


@pytest.fixture
def container(client, image):
    st = client.app.state.lh
    port, nb_port = free_port(), free_port()
    name = f"lh-sbx-test-{port}"
    rt = runtime()
    subprocess.run([
        "docker", "run", "-d", "--rm", "--name", name, f"--runtime={rt}", "--user", "1000:1000", "--read-only",
        "--tmpfs", "/tmp:size=512m,mode=1777", "--tmpfs", "/data:size=2g,mode=1777", "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges:true", "--memory", "6g", "--pids-limit", "1024",
        "-e", f"LEARNHUB_SANDBOX_TOKEN={TOKEN}", "-e", f"SANDBOX_NB_PORT_MIN={nb_port}", "-e", "SANDBOX_NB_MEMORY_MB=1536",
        "-v", f"{st.s.repos_dir}:/repos:ro", "-p", f"127.0.0.1:{port}:8080", "-p", f"127.0.0.1:{nb_port}:{nb_port}",
        image,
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
    yield name, rt
    logs = subprocess.run(["docker", "logs", name], capture_output=True, text=True)
    print(logs.stdout[-3000:], logs.stderr[-3000:])
    subprocess.run(["docker", "rm", "-f", name], capture_output=True)


def test_image_headless_run_and_session(client, project, container):
    name, rt = container
    print("runtime:", rt)
    st = client.app.state.lh
    client.post(f"/api/p/{project}/notebooks", json={"title": "GNN"})
    sha = client.get(f"/api/p/{project}/file/notebooks/gnn.py").headers["etag"]
    client.put(f"/api/p/{project}/file/notebooks/gnn.py", content=NOTEBOOK.encode(), headers={"If-Match": sha})

    res = client.portal.call(st.notebooks.run, project, "gnn")
    assert res["ok"], (res["output"], [(c["errors"], c["console"]) for c in res["cells"]])
    cells = res["cells"]
    assert cells[1]["console"][0]["text"].startswith("nodes 3 edges 4"), cells[1]
    assert cells[2]["outputs"][0]["kind"] == "image" and cells[2]["outputs"][0]["data"][:4] == b"\x89PNG"
    assert cells[3]["console"][0]["text"].strip() in ("NO_NET", "NET")  # the compose network is internal: NO_NET

    sess = client.post(f"/api/p/{project}/notebooks/gnn/session").json()
    assert sess["state"] == "running", sess
    url = nb_open(client, project, "gnn")  # the notebook host (nbhost.py)
    page = client.get(url)
    assert page.status_code == 200 and "<marimo-server-token" in page.text
    with nb_ws_connect(client, url + "ws?session_id=s_image1") as w:
        assert w.receive_json()
    # the editor's copy in the container: an edit syncs back
    sid = sess["session"]
    subprocess.run(["docker", "exec", name, "sh", "-c",
                    f"sed -i 's/edges/EDGES/' /data/sessions/{sid}/work/notebooks/gnn.py"], check=True)  # fmt: skip
    r = client.post(f"/api/p/{project}/notebooks/gnn/session/sync").json()
    assert "notebooks/gnn.py" in r["written"], r
    assert "EDGES" in client.get(f"/api/p/{project}/file/notebooks/gnn.py").text
    assert client.delete(f"/api/p/{project}/notebooks/gnn/session").json()["state"] == "stopped"
    listing = (
        "import os\n"
        "for d in os.listdir('/proc'):\n"
        "    if d.isdigit():\n"
        "        try: print(open(f'/proc/{d}/cmdline').read().replace(chr(0), ' '))\n"
        "        except OSError: pass\n"
    )
    ps = subprocess.run(["docker", "exec", name, "python", "-c", listing], capture_output=True, text=True, check=True)
    assert "runner.py" in ps.stdout and "marimo" not in ps.stdout, ps.stdout  # the kernel went with its server

    # the memory limit under this runtime: a run that holds 900 MB is stopped at the (lowered) limit
    hog = NOTEBOOK.replace("import urllib.request", "b = bytearray(b'x' * (900 * 2**20))\n    import time\n    "
                           "time.sleep(20)\n    import urllib.request")  # fmt: skip
    sha = client.get(f"/api/p/{project}/file/notebooks/gnn.py").headers["etag"]
    client.put(f"/api/p/{project}/file/notebooks/gnn.py", content=hog.encode(), headers={"If-Match": sha})
    res = client.portal.call(st.notebooks.run, project, "gnn")
    assert res["killed"] and res["killed"].startswith("memory limit"), res["output"]
