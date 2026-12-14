"""A fake RunPod GraphQL API for tests (docs/spec/14-gpu-notebooks.md §Tests): its "pods" are real processes running
the pod's own start (the deploy's `dockerArgs` with its env: `pod.sh` unpacks nothing new, skips pip, runs the real
runner in pod mode), each on its own loopback address 127.0.0.N, which is also the pod's id. The api reaches them with
`LEARNHUB_GPU_PROXY_URL=http://{pod}:{port}`.

- Keys: `account` (the api's) may do everything; a pod gets RUNPOD_API_KEY=`pod-<id>` (pod-scoped: it may read and
  terminate its own pod only; `myself` is unauthorized), like RunPod injects.
- `no_stock`: gpu type ids answered with SUPPLY_CONSTRAINT. Prices: `price` per hour for every GPU.
- Standalone (Playwright's test server): `python tests/fake_runpod.py --port 8955 --data /tmp/x`.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ACCOUNT_KEY = "fake-runpod-account-key"
CATALOG = [
    {"id": "NVIDIA RTX A4000", "displayName": "RTX A4000", "memoryInGb": 16},
    {"id": "NVIDIA RTX A5000", "displayName": "RTX A5000", "memoryInGb": 24},
    {"id": "NVIDIA GeForce RTX 3090", "displayName": "RTX 3090", "memoryInGb": 24},
    {"id": "Tesla V100-SXM2-16GB", "displayName": "V100 SXM2 16GB", "memoryInGb": 16},
]


class FakeRunPod:
    def __init__(self, data: Path, price: float = 0.36, python: str | None = None):
        self.data = data
        self.price = price
        self.python_bin = str(Path(python or sys.executable).parent)
        self.no_stock: set[str] = set()
        self.pods: dict[str, dict] = {}  # id -> {name, proc, created, env}
        self.terminated: list[tuple[str, str]] = []  # (pod id, by: account | self)
        self.deploys: list[dict] = []  # every deploy input (env values are kept: test fixtures only)
        self.next_ip = 2
        self.lock = threading.Lock()
        self.server: ThreadingHTTPServer | None = None
        self.url = ""

    # --------------------------------------------------------------------------------------------- graphql
    def handle(self, query: str, variables: dict, key: str) -> dict:
        account = key == ACCOUNT_KEY
        pod_key = key.removeprefix("pod-") if key.startswith("pod-") else None
        if not account and pod_key is None:
            return {"errors": [{"message": "Unauthorized", "extensions": {"code": "UNAUTHORIZED"}}]}
        inp = variables.get("i") or {}
        if "podFindAndDeployOnDemand" in query:
            if not account:
                return _unauthorized("podFindAndDeployOnDemand")
            return self.deploy(inp)
        if "podTerminate" in query:
            pid = inp.get("podId")
            if not account and pid != pod_key:
                return _unauthorized("podTerminate")
            if pid not in self.pods:
                return {"errors": [{"message": "pod not found to terminate", "path": ["podTerminate"],
                                    "extensions": {"code": "POD_NOT_FOUND"}}], "data": {"podTerminate": None}}  # fmt: skip
            self.kill(pid, "account" if account else "self")
            return {"data": {"podTerminate": None}}
        if "myself" in query:
            if not account:
                return _unauthorized("myself")
            pods = [{"id": i, "name": p["name"], "desiredStatus": "RUNNING"} for i, p in self.pods.items()]
            return {"data": {"myself": {"id": "user_fake", "clientBalance": 100.0, "pods": pods}}}
        if "gpuTypes" in query:
            out = []
            for g in CATALOG:
                stock = None if g["id"] in self.no_stock else "High"
                out.append({**g, "communityPrice": self.price, "securePrice": self.price + 0.1,
                            "community": {"stockStatus": stock, "uninterruptablePrice": self.price},
                            "secure": {"stockStatus": stock, "uninterruptablePrice": self.price + 0.1}})  # fmt: skip
            return {"data": {"gpuTypes": out}}
        if re.search(r"\bpod\s*\(", query):
            pid = inp.get("podId")
            if not account and pid != pod_key:
                return {"data": {"pod": None}}
            p = self.pods.get(pid)
            if p is None:
                return {"data": {"pod": None}}
            up = round(time.time() - p["created"])
            return {"data": {"pod": {"id": pid, "name": p["name"], "desiredStatus": "RUNNING",
                                     "runtime": {"uptimeInSeconds": up}}}}  # fmt: skip
        return {"errors": [{"message": "unknown query"}]}

    def deploy(self, inp: dict) -> dict:
        self.deploys.append(inp)
        if inp.get("gpuTypeId") in self.no_stock or inp.get("gpuTypeId") not in {g["id"] for g in CATALOG}:
            return {"errors": [{"message": "There are no longer any instances available with the requested "
                                "specifications. Please refresh and try again.", "path": ["podFindAndDeployOnDemand"],
                                "extensions": {"code": "SUPPLY_CONSTRAINT"}}],
                    "data": {"podFindAndDeployOnDemand": None}}  # fmt: skip
        with self.lock:
            pid = f"127.0.0.{self.next_ip}"
            self.next_ip += 1
        root = self.data / f"pod-{pid}"
        root.mkdir(parents=True, exist_ok=True)
        env = {"PATH": f"{self.python_bin}:/usr/local/bin:/usr/bin:/bin", "HOME": str(root), "LANG": "C.UTF-8",
               "LH_ROOT": str(root), "LH_PIP": "0", "LH_HOST": pid, "RUNPOD_POD_ID": pid,
               "RUNPOD_API_KEY": f"pod-{pid}", "SANDBOX_RUNPOD_API_URL": self.url + "/graphql"}  # fmt: skip
        env.update({e["key"]: e["value"] for e in inp.get("env") or []})
        args = inp["dockerArgs"]
        assert args.startswith("bash -c '") and args.endswith("'")
        log = (root / "pod.log").open("ab")
        proc = subprocess.Popen(["bash", "-c", args[len("bash -c '") : -1]], env=env, stdout=log, stderr=log,
                                start_new_session=True)  # fmt: skip
        log.close()
        self.pods[pid] = {"name": inp.get("name"), "proc": proc, "created": time.time(), "env": env}
        return {"data": {"podFindAndDeployOnDemand": {"id": pid, "costPerHr": self.price,
                                                      "machine": {"gpuDisplayName": inp["gpuTypeId"],
                                                                  "location": "test"}}}}  # fmt: skip

    def kill(self, pid: str, by: str = "account") -> None:
        p = self.pods.pop(pid, None)
        if p is None:
            return
        self.terminated.append((pid, by))
        try:
            os.killpg(p["proc"].pid, signal.SIGTERM)
            p["proc"].wait(10)
        except (OSError, subprocess.TimeoutExpired):
            try:
                os.killpg(p["proc"].pid, signal.SIGKILL)
            except OSError:
                pass

    def add_orphan(self, name: str) -> str:
        """A pod the api never started (a crash left it): a sleeping process."""
        with self.lock:
            pid = f"127.0.0.{self.next_ip}"
            self.next_ip += 1
        proc = subprocess.Popen(["sleep", "600"], start_new_session=True)
        self.pods[pid] = {"name": name, "proc": proc, "created": time.time(), "env": {}}
        return pid

    # --------------------------------------------------------------------------------------------- server
    def start(self, port: int = 0, host: str = "127.0.0.1") -> str:
        fake = self

        class H(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                key = self.headers.get("Authorization", "").removeprefix("Bearer ").strip()
                out = json.dumps(fake.handle(body.get("query") or "", body.get("variables") or {}, key)).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def log_message(self, *a):
                pass

        self.server = ThreadingHTTPServer((host, port), H)
        self.url = f"http://{host}:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self.url

    def stop(self) -> None:
        for pid in list(self.pods):
            self.kill(pid, "teardown")
        if self.server is not None:
            self.server.shutdown()


def _unauthorized(path: str) -> dict:
    return {"errors": [{"message": "Unauthorized", "path": [path], "extensions": {"code": "UNAUTHORIZED"}}],
            "data": {path: None}}  # fmt: skip


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--data", required=True)
    ap.add_argument("--price", type=float, default=0.36)
    a = ap.parse_args()
    fake = FakeRunPod(Path(a.data), a.price)
    fake.start(a.port)
    print(f"fake runpod on {fake.url}", flush=True)

    def bye(*_):
        fake.stop()
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, bye)
    signal.signal(signal.SIGINT, bye)
    while True:
        time.sleep(3600)
