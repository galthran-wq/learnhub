"""Smoke test for the sandbox image, run inside the container (CI): a matplotlib plot comes back, .git doesn't exist,
there is no network; a notebook runs headless with torch and torch_geometric and its plot comes back.
Usage: python smoke.py PROJECT TOKEN          (the project holds notebooks/smoke.py, see below)
       python smoke.py --notebook             (prints that notebook, for the CI step that creates the project)"""

import base64
import json
import sys
import urllib.request

NOTEBOOK = """import marimo

app = marimo.App()


@app.cell
def _():
    import matplotlib.pyplot as plt
    import torch
    from torch_geometric.data import Data

    g = Data(x=torch.randn(3, 2), edge_index=torch.tensor([[0, 1], [1, 2]]))
    print("edges", g.num_edges)
    fig, ax = plt.subplots()
    ax.plot([1, 2, 3])
    fig
    return


if __name__ == "__main__":
    app.run()
"""


def post(path: str, token: str, body: dict, timeout: float = 300) -> dict:
    req = urllib.request.Request(
        "http://127.0.0.1:8080" + path,
        method="POST",
        headers={"Authorization": f"Bearer {token}"},
        data=json.dumps(body).encode(),
    )
    return json.loads(urllib.request.urlopen(req, timeout=timeout).read())


def main() -> None:
    if sys.argv[1:] == ["--notebook"]:
        print(NOTEBOOK, end="")
        return
    project, token = sys.argv[1], sys.argv[2]
    cmd = (
        "python -c \"import matplotlib.pyplot as p; p.plot([1, 2]); p.savefig('plot.png')\"; "
        "test -e .git || echo NO_GIT; "
        "python -c \"import urllib.request; urllib.request.urlopen('http://example.com', timeout=5)\" 2>/dev/null "
        "|| echo NO_NET; uname -a"
    )
    r = post("/run", token, {"project": project, "cmd": cmd}, 120)
    print(r["output"])
    assert r["exit_code"] == 0, r
    assert "NO_GIT" in r["output"] and "NO_NET" in r["output"], r["output"]
    assert [f["path"] for f in r["files"]] == ["plot.png"], r["files"]
    assert base64.b64decode(r["files"][0]["data"])[:4] == b"\x89PNG"
    print("sandbox smoke ok")

    r = post("/nb/run", token, {"project": project, "notebook": "notebooks/smoke.py"})
    assert r["exit_code"] == 0 and not r["timed_out"], r["output"]
    files = {f["path"]: base64.b64decode(f["data"]) for f in r["files"]}
    doc = json.loads(files["notebooks/__marimo__/session/smoke.py.json"])
    cell = doc["cells"][0]
    stdout = "".join(c["text"] for c in cell["console"] if c.get("name") == "stdout")
    assert stdout.startswith("edges 2"), cell["console"]
    assert "image/png" in json.dumps(cell["outputs"]), cell["outputs"]
    print("notebook smoke ok")


if __name__ == "__main__":
    main()
