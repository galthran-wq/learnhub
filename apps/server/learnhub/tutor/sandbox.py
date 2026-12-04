"""The `bash` tool's sandbox (decision 0009): the `sandbox` Compose service, under gVisor (`runtime: runsc`).

The service runs `apps/server/sandbox/runner.py` on an internal network with no internet access. It mounts the
repos read-only, runs each command in a fresh copy of the project (without .git), and returns the files the command
created, changed or deleted; the `bash` tool writes those into the AI turn. The api authenticates with the shared
`LEARNHUB_SANDBOX_TOKEN`. Without a token, or when the service can't be reached, the tool says "sandbox unavailable".
"""

from __future__ import annotations

import base64
from dataclasses import dataclass, field

import httpx


class SandboxUnavailable(Exception):
    pass


@dataclass
class Result:
    exit_code: int | None
    output: str
    timed_out: bool = False
    files: dict[str, bytes] = field(default_factory=dict)
    deleted: list[str] = field(default_factory=list)
    skipped: list[dict] = field(default_factory=list)


class Sandbox:
    def __init__(self, settings):
        self.s = settings

    async def run(self, project: str, cmd: str, timeout: float | None = None) -> Result:
        token = (self.s.sandbox_token or "").strip()
        if not token:
            raise SandboxUnavailable("LEARNHUB_SANDBOX_TOKEN is not set")
        timeout = timeout or self.s.sandbox_timeout
        try:
            async with httpx.AsyncClient(timeout=timeout + 60, trust_env=False) as c:
                r = await c.post(
                    self.s.sandbox_url.rstrip("/") + "/run",
                    json={"project": project, "cmd": cmd, "timeout": timeout},
                    headers={"Authorization": f"Bearer {token}"},
                )
        except httpx.HTTPError as e:
            raise SandboxUnavailable(f"the sandbox service is not reachable ({type(e).__name__})") from e
        try:
            body = r.json()
        except ValueError as e:
            raise SandboxUnavailable(f"bad answer from the sandbox ({r.status_code})") from e
        if r.status_code == 401:
            raise SandboxUnavailable("the sandbox refused the token (LEARNHUB_SANDBOX_TOKEN differs)")
        if r.status_code != 200:
            raise SandboxUnavailable(body.get("error") or f"sandbox error {r.status_code}")
        return Result(
            exit_code=body.get("exit_code"),
            output=body.get("output", ""),
            timed_out=bool(body.get("timed_out")),
            files={f["path"]: base64.b64decode(f["data"]) for f in body.get("files") or []},
            deleted=list(body.get("deleted") or []),
            skipped=list(body.get("skipped") or []),
        )
