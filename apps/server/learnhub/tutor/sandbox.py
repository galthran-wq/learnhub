"""The `bash` tool's sandbox (decision 0009): one short-lived container per command, through the Docker Engine API.

- Runtime `settings.sandbox_runtime` (gVisor's `runsc`); if Docker or that runtime isn't available the tool answers
  "sandbox unavailable" and runs nothing. Registering runsc is a host change: see deploy/enable-gvisor.md.
- The project is mounted at /work (read-write), its `.git` read-only on top; no other mounts.
- No network (`NetworkMode: none`), no environment (so no secrets), all capabilities dropped, no-new-privileges,
  read-only root filesystem with a small /tmp, memory/CPU/pids limits, a timeout.
- The server reaches Docker via its socket. In Compose the repos live in a named volume: set
  `LEARNHUB_SANDBOX_REPOS_VOLUME` and the project is mounted as a volume subpath; otherwise as a bind mount.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass
from pathlib import Path

import httpx

MAX_OUTPUT = 20_000


class SandboxUnavailable(Exception):
    pass


@dataclass
class Result:
    exit_code: int | None
    output: str
    timed_out: bool = False


class Sandbox:
    def __init__(self, settings):
        self.s = settings

    def _client(self) -> httpx.AsyncClient:
        sock = self.s.sandbox_docker_socket
        if not Path(sock).exists():
            raise SandboxUnavailable(f"no Docker socket at {sock}")
        return httpx.AsyncClient(transport=httpx.AsyncHTTPTransport(uds=sock), base_url="http://docker", timeout=30)

    async def check(self, client: httpx.AsyncClient) -> None:
        try:
            info = (await client.get("/info")).json()
        except (httpx.HTTPError, ValueError) as e:
            raise SandboxUnavailable(f"Docker not reachable: {e}") from e
        runtimes = info.get("Runtimes") or {}
        if self.s.sandbox_runtime not in runtimes:
            raise SandboxUnavailable(
                f"the {self.s.sandbox_runtime!r} runtime is not registered with Docker (see deploy/enable-gvisor.md)"
            )

    async def _ensure_image(self, client: httpx.AsyncClient, image: str) -> None:
        r = await client.get(f"/images/{image}/json")
        if r.status_code == 200:
            return
        name, _, tag = image.partition(":")
        r = await client.post("/images/create", params={"fromImage": name, "tag": tag or "latest"}, timeout=300)
        if r.status_code != 200:
            raise SandboxUnavailable(f"could not pull {image}: {r.text[:200]}")

    def _mounts(self, project: str, root: Path) -> list[dict]:
        if self.s.sandbox_repos_volume:
            vol = self.s.sandbox_repos_volume
            return [
                {"Type": "volume", "Source": vol, "Target": "/work", "VolumeOptions": {"Subpath": project}},
                {"Type": "volume", "Source": vol, "Target": "/work/.git", "ReadOnly": True,
                 "VolumeOptions": {"Subpath": f"{project}/.git"}},
            ]  # fmt: skip
        return [
            {"Type": "bind", "Source": str(root), "Target": "/work"},
            {"Type": "bind", "Source": str(root / ".git"), "Target": "/work/.git", "ReadOnly": True},
        ]

    async def run(self, project: str, root: Path, cmd: str) -> Result:
        async with self._client() as client:
            await self.check(client)
            await self._ensure_image(client, self.s.sandbox_image)
            body = {
                "Image": self.s.sandbox_image,
                "Cmd": ["sh", "-c", cmd],
                "WorkingDir": "/work",
                "User": self.s.sandbox_user,
                "Env": ["HOME=/tmp", "MPLCONFIGDIR=/tmp", "PYTHONDONTWRITEBYTECODE=1"],
                "NetworkDisabled": True,
                "Tty": False,
                "Labels": {"learnhub.sandbox": project},
                "HostConfig": {
                    "Runtime": self.s.sandbox_runtime,
                    "NetworkMode": "none",
                    "Mounts": self._mounts(project, root),
                    "Memory": self.s.sandbox_memory_mb * 1024 * 1024,
                    "MemorySwap": self.s.sandbox_memory_mb * 1024 * 1024,
                    "NanoCpus": 1_000_000_000,
                    "PidsLimit": 256,
                    "ReadonlyRootfs": True,
                    "Tmpfs": {"/tmp": "rw,size=128m"},
                    "CapDrop": ["ALL"],
                    "SecurityOpt": ["no-new-privileges"],
                },
            }
            r = await client.post("/containers/create", json=body)
            if r.status_code != 201:
                raise SandboxUnavailable(f"could not create the container: {r.text[:300]}")
            cid = r.json()["Id"]
            try:
                r = await client.post(f"/containers/{cid}/start")
                if r.status_code not in (204, 304):
                    raise SandboxUnavailable(f"could not start the container: {r.text[:300]}")
                timed_out, code = False, None
                try:
                    w = await client.post(f"/containers/{cid}/wait", timeout=self.s.sandbox_timeout + 5)
                    code = w.json().get("StatusCode")
                except (TimeoutError, httpx.TimeoutException):
                    timed_out = True
                    await client.post(f"/containers/{cid}/kill")
                logs = await client.get(f"/containers/{cid}/logs", params={"stdout": 1, "stderr": 1})
                out = demux(logs.content)
            finally:
                await client.delete(f"/containers/{cid}", params={"force": 1})
        if len(out) > MAX_OUTPUT:
            out = out[: MAX_OUTPUT // 2] + f"\n… [{len(out) - MAX_OUTPUT} chars cut] …\n" + out[-MAX_OUTPUT // 2 :]
        return Result(code, out, timed_out)


def demux(data: bytes) -> str:
    """Docker's multiplexed log stream (8-byte frame headers) -> text."""
    out, i = bytearray(), 0
    while i + 8 <= len(data):
        _, size = data[i], struct.unpack(">I", data[i + 4 : i + 8])[0]
        out += data[i + 8 : i + 8 + size]
        i += 8 + size
    if i == 0 and data:
        out = bytearray(data)
    return out.decode("utf-8", "replace")
