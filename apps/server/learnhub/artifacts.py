"""Notebook artifacts (docs/spec/14-gpu-notebooks.md §Artifacts): large results never go into git.

A notebook's artifacts are the files under `notebooks/artifacts/<slug>/` in a runner's copy of the project (the
sandbox or a GPU pod). Their bytes live in the blob store (keyed by sha256, like PDFs); git has the manifest
`notebooks/<slug>.artifacts.json` ({version, notebook, updated, files: {path: {sha256, size}}}).

- `prepare(runner, ws, slug)`: before a session or run, the artifacts the runner's cache lacks are uploaded to it in
  chunks (the RunPod proxy refuses big request bodies); the runner copies them into its copy of the project.
- `pull(runner, ws, slug, files, missing, put)`: after a run or session, the listed files the blob store lacks are
  downloaded in ranges, checked and stored; the manifest is rewritten (with `put`: a job's turn, or the learner's
  edit) when it changed. Manifest entries the runner couldn't materialize (`missing`) are kept.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import re
import secrets

from .notebooks import NotebookError
from .util import now_iso

log = logging.getLogger("learnhub.artifacts")

CHUNK = 32 * 1024 * 1024
SHA256 = re.compile(r"^[0-9a-f]{64}$")


def manifest_path(slug: str) -> str:
    return f"notebooks/{slug}.artifacts.json"


def artifact_dir(slug: str) -> str:
    return f"notebooks/artifacts/{slug}/"


def read_manifest(ws, slug: str) -> dict[str, dict]:
    """{path: {sha256, size}} of a notebook's manifest (valid entries only; {} without one)."""
    got = ws.read(manifest_path(slug))
    if got is None:
        return {}
    try:
        files = json.loads(got[0]).get("files")
    except (ValueError, AttributeError):
        return {}
    out = {}
    for path, meta in files.items() if isinstance(files, dict) else []:
        if (isinstance(path, str) and path.startswith(artifact_dir(slug)) and ".." not in path.split("/")
                and isinstance(meta, dict) and SHA256.match(str(meta.get("sha256") or ""))):  # fmt: skip
            out[path] = {"sha256": meta["sha256"], "size": int(meta.get("size") or 0)}
    return out


def manifest_bytes(slug: str, files: dict[str, dict]) -> bytes:
    doc = {"version": 1, "notebook": f"notebooks/{slug}.py", "updated": now_iso(),
           "files": {p: files[p] for p in sorted(files)}}  # fmt: skip
    return (json.dumps(doc, indent=1) + "\n").encode()


class Artifacts:
    def __init__(self, state):
        self.st = state
        self.s = state.s

    @property
    def max_bytes(self) -> int:
        return self.s.artifacts_max_mb * 2**20

    async def prepare(self, runner, ws, slug: str) -> list[str]:
        """Upload the notebook's artifacts the runner lacks. Returns the paths whose bytes are gone from the blob store
        (the runner reports them as `missing` too)."""
        files = read_manifest(ws, slug)
        if not files:
            return []
        shas = sorted({m["sha256"] for m in files.values()})
        got = await runner.call("POST", "/artifacts/have", {"project": ws.project, "shas": shas})
        lost = []
        await self.st.ensure_blobs()
        for sha in got.get("missing") or []:
            size = await asyncio.to_thread(self.st.blobs.size, sha)
            if size is None:
                lost += [p for p, m in files.items() if m["sha256"] == sha]
                continue
            off = 0
            while True:
                n = min(CHUNK, size - off)
                data = await asyncio.to_thread(self._read, sha, off, n) if n > 0 else b""
                url = f"/artifacts/{sha}?project={ws.project}&offset={off}&size={size}"
                out = json.loads(await runner.raw("PUT", url, content=data))
                off += len(data)
                if out.get("done") or n <= 0:
                    break
        if lost:
            log.warning("artifacts of %s/%s missing from the blob store: %s", ws.project, slug, lost)
        return lost

    def _read(self, sha: str, off: int, n: int) -> bytes:
        return b"".join(self.st.blobs.open(sha, off, off + n - 1))

    async def pull(self, runner, ws, slug: str, listed: list[dict], missing: list[str], put) -> dict:
        """Store what the runner listed; rewrite the manifest when it changed. Returns {paths (written to the
        workspace: the manifest or nothing), files (the manifest's paths), skipped: [{path, reason}]}."""
        old = read_manifest(ws, slug)
        new: dict[str, dict] = {p: old[p] for p in missing if p in old}  # couldn't be materialized: kept
        skipped, total = [], sum(m["size"] for m in new.values())
        await self.st.ensure_blobs()
        for f in sorted(listed, key=lambda f: (int(f.get("size") or 0), str(f.get("path")))):
            path, sha, size = f.get("path"), f.get("sha256"), int(f.get("size") or 0)
            if not (isinstance(path, str) and path.startswith(artifact_dir(slug)) and SHA256.match(str(sha or ""))):
                continue
            if total + size > self.max_bytes:
                skipped.append({"path": path, "reason": f"over the {self.s.artifacts_max_mb} MB per notebook"})
                continue
            if not await asyncio.to_thread(self.st.blobs.exists, sha):
                try:
                    await self._download(runner, ws.project, sha, size)
                except NotebookError as e:
                    skipped.append({"path": path, "reason": e.message})
                    continue
            total += size
            new[path] = {"sha256": sha, "size": size}
        paths = []
        if new != old:
            await put(manifest_path(slug), manifest_bytes(slug, new))
            paths.append(manifest_path(slug))
        return {"paths": paths, "files": sorted(new), "skipped": skipped}

    async def _download(self, runner, project: str, sha: str, size: int) -> None:
        tmp = self.s.data_dir / "tmp" / f"artifact-{secrets.token_hex(8)}"
        tmp.parent.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        try:
            with tmp.open("wb") as f:
                off = 0
                while off < size:
                    data = await runner.raw("GET", f"/artifacts/{sha}?project={project}&offset={off}&length={CHUNK}")
                    if not data:
                        raise NotebookError(502, f"artifact {sha[:12]} ended early ({off} of {size} bytes)")
                    h.update(data)
                    await asyncio.to_thread(f.write, data)
                    off += len(data)
            if h.hexdigest() != sha:
                raise NotebookError(502, f"artifact {sha[:12]}: sha256 mismatch")
            await asyncio.to_thread(self.st.blobs.put_file, sha, tmp, "application/octet-stream")
        finally:
            with contextlib.suppress(OSError):
                tmp.unlink()
