"""Smoke test for the sandbox image, run inside the container (CI): a matplotlib plot comes back, .git doesn't exist,
there is no network. Usage: python smoke.py PROJECT TOKEN"""

import base64
import json
import sys
import urllib.request

project, token = sys.argv[1], sys.argv[2]
cmd = (
    "python -c \"import matplotlib.pyplot as p; p.plot([1, 2]); p.savefig('plot.png')\"; "
    "test -e .git || echo NO_GIT; "
    "python -c \"import urllib.request; urllib.request.urlopen('http://example.com', timeout=5)\" 2>/dev/null "
    "|| echo NO_NET; uname -a"
)
req = urllib.request.Request(
    "http://127.0.0.1:8080/run",
    method="POST",
    headers={"Authorization": f"Bearer {token}"},
    data=json.dumps({"project": project, "cmd": cmd}).encode(),
)
r = json.loads(urllib.request.urlopen(req, timeout=120).read())
print(r["output"])
assert r["exit_code"] == 0, r
assert "NO_GIT" in r["output"] and "NO_NET" in r["output"], r["output"]
assert [f["path"] for f in r["files"]] == ["plot.png"], r["files"]
assert base64.b64decode(r["files"][0]["data"])[:4] == b"\x89PNG"
print("sandbox smoke ok")
