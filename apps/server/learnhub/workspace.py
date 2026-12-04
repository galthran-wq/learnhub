"""A project's git repo. The server is the only writer (decision 0020).

- Whole files are written with version checks (ETag = git blob sha).
- JSONL record files are changed record by record.
- Your edits are committed as `you: …` after `commit_quiet_seconds` of quiet.
- An AI turn writes through `async with ws.ai_turn() as turn:` and becomes one `ai: …` commit.
- Undo reverts a commit.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from collections import Counter
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path

from .util import atomic_write, git_blob_sha

PROJECT_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
RECORD_FILE = re.compile(r"^(annotations|collections)/[^/]+\.jsonl$")
_BAD_SEGMENTS = {"", ".", ".."}

GITATTRIBUTES = "*.pkdrawing binary\n*.png binary\n*.jpg binary\n*.jpeg binary\n*.webp binary\n"

Emit = Callable[[str, dict], Awaitable[None]]  # (event type, payload) -> broadcast to the project's clients


class GitError(RuntimeError):
    pass


class BadPath(ValueError):
    pass


class Conflict(Exception):
    """Version check failed. `current` is the file's content now (None if it doesn't exist)."""

    def __init__(self, current: bytes | None, sha: str | None):
        self.current, self.sha = current, sha


class PreconditionRequired(Exception):
    pass


class RecordError(Exception):
    def __init__(self, status: int, message: str):
        self.status, self.message = status, message


def check_path(path: str) -> str:
    """A relative path inside the repo, not in .git."""
    if not path or path.startswith("/") or "\\" in path or "\0" in path:
        raise BadPath(path)
    parts = path.split("/")
    if any(p in _BAD_SEGMENTS for p in parts) or parts[0] == ".git":
        raise BadPath(path)
    return path


def describe(path: str, op: str | None = None) -> str:
    """A short human label for one change, used in batched commit messages."""
    parts = path.split("/")
    if parts[0] == "ink" and len(parts) >= 3:
        m = re.match(r"^(\d+)\.", parts[-1])
        return f"ink p.{int(m.group(1))}" if m else f"ink {parts[-1].split('.')[0]}"
    if parts[0] in ("annotations", "collections") and op:
        noun = "annotation" if parts[0] == "annotations" else f"{parts[-1].removesuffix('.jsonl')} item"
        return {"add": f"{noun} added", "update": f"{noun} edited", "delete": f"{noun} removed"}.get(op, noun)
    if parts[0] == "notes":
        return f"note {'/'.join(parts[1:]).removesuffix('.md')}" + (" deleted" if op == "delete" else "")
    return f"{op or 'edit'} {path}"


def summarize(descs: list[str], limit: int = 5) -> str:
    counts = Counter(descs)
    items = [f"{n}× {d}" if n > 1 else d for d, n in counts.items()]
    if len(items) > limit:
        items = items[:limit] + [f"+{len(items) - limit} more"]
    return ", ".join(items) or "changes"


@dataclass
class Turn:
    """One AI turn: everything it writes becomes a single `ai: …` commit."""

    ws: Workspace
    summary: str | None = None
    paths: set[str] = field(default_factory=set)
    descs: list[str] = field(default_factory=list)
    commit: str | None = None
    expected: set[str] = field(default_factory=set)  # paths a client writes for this turn (an AI highlight)

    async def put(self, path: str, data: bytes, if_match: str | None = None, if_none_match: str | None = None):
        return await self.ws.put(path, data, if_match, if_none_match, turn=self, force=True)

    async def delete(self, path: str):
        return await self.ws.delete(path, None, turn=self, force=True)

    async def records(self, path: str, ops: list[dict]):
        return await self.ws.records(path, ops, turn=self)

    async def adopt(self, changes: list[tuple[str, str | None]]) -> None:
        """Files changed outside the workspace API (the sandbox) join this turn's commit: [(path, sha or None)]."""
        async with self.ws.lock:
            for path, _ in changes:
                self.ws._sha_cache.pop(path, None)
                self.ws._note(path, describe(path, "delete" if _ is None else None), self)
        await self.ws._changed(changes, self, None)


class Workspace:
    def __init__(self, root: Path, project: str, quiet_seconds: float, emit: Emit | None = None):
        self.root = root
        self.project = project
        self.quiet = quiet_seconds
        self.emit: Emit = emit or _noop_emit
        self.lock = asyncio.Lock()
        self.pending: dict[str, list[str]] = {}  # your uncommitted changes: path -> descriptions
        self.turns: list[Turn] = []  # AI turns in progress
        self._timer: asyncio.Task | None = None
        self._sha_cache: dict[str, tuple[int, int, str]] = {}

    # git -----------------------------------------------------------------
    async def git(self, *args: str, check: bool = True, author: str = "you") -> str:
        env = {
            **os.environ,
            "GIT_AUTHOR_NAME": author,
            "GIT_AUTHOR_EMAIL": "",
            "GIT_COMMITTER_NAME": "learnhub",
            "GIT_COMMITTER_EMAIL": "",
            "GIT_TERMINAL_PROMPT": "0",
        }
        proc = await asyncio.create_subprocess_exec(
            "git", "--literal-pathspecs", "-C", str(self.root), *args,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=env,
        )  # fmt: skip
        out, err = await proc.communicate()
        if check and proc.returncode != 0:
            raise GitError(f"git {' '.join(args[:3])}: {err.decode().strip()}")
        return out.decode()

    @classmethod
    async def create(cls, root: Path, project: str, title: str, quiet: float, emit: Emit | None = None) -> Workspace:
        root.mkdir(parents=True)
        ws = cls(root, project, quiet, emit)
        await ws.git("init", "-q", "-b", "main")
        await ws.git("config", "core.quotepath", "off")
        (root / "PROJECT.md").write_text(f"# {title}\n")
        (root / "MEMORY.md").write_text("# Memory\n")
        (root / ".gitattributes").write_text(GITATTRIBUTES)
        await ws.git("add", "-A")
        await ws.git("commit", "-q", "-m", f"you: create project {title}")
        return ws

    async def head(self) -> str | None:
        out = await self.git("rev-parse", "--verify", "-q", "HEAD", check=False)
        return out.strip() or None

    # reading -------------------------------------------------------------
    def abspath(self, path: str) -> Path:
        return self.root / check_path(path)

    def _sha_of(self, p: Path, rel: str) -> str:
        st = p.stat()
        c = self._sha_cache.get(rel)
        if c and c[0] == st.st_mtime_ns and c[1] == st.st_size:
            return c[2]
        sha = git_blob_sha(p.read_bytes())
        self._sha_cache[rel] = (st.st_mtime_ns, st.st_size, sha)
        return sha

    def read(self, path: str) -> tuple[bytes, str] | None:
        p = self.abspath(path)
        if not p.is_file():
            return None
        data = p.read_bytes()
        return data, git_blob_sha(data)

    def sha(self, path: str) -> str | None:
        p = self.abspath(path)
        return self._sha_of(p, path) if p.is_file() else None

    def tree(self, prefix: str = "") -> list[dict]:
        prefix = prefix.strip("/")
        base = self.abspath(prefix) if prefix else self.root
        if base.is_file():
            return [{"path": prefix, "sha": self._sha_of(base, prefix), "size": base.stat().st_size}]
        out = []
        for dirpath, dirnames, filenames in os.walk(base):
            if Path(dirpath) == self.root:
                dirnames[:] = [d for d in dirnames if d != ".git"]
            dirnames.sort()
            for fn in sorted(filenames):
                if fn.startswith(".tmp-"):
                    continue
                p = Path(dirpath) / fn
                rel = p.relative_to(self.root).as_posix()
                out.append({"path": rel, "sha": self._sha_of(p, rel), "size": p.stat().st_size})
        return out

    # writing -------------------------------------------------------------
    @staticmethod
    def _etag_matches(header: str, sha: str | None) -> bool:
        tags = [t.strip().removeprefix("W/").strip('"') for t in header.split(",")]
        return "*" in tags if sha is None else ("*" in tags or sha in tags)

    def _check_version(self, path: str, if_match: str | None, if_none_match: str | None, force: bool):
        cur = self.read(path)
        cur_sha = cur[1] if cur else None
        if force and if_match is None and if_none_match is None:
            return cur_sha
        if if_none_match is not None:
            if if_none_match.strip() != "*":
                raise PreconditionRequired()
            if cur is not None:
                raise Conflict(cur[0], cur_sha)
        elif if_match is not None:
            if cur is None or not self._etag_matches(if_match, cur_sha):
                raise Conflict(cur[0] if cur else None, cur_sha)
        else:
            raise PreconditionRequired()
        return cur_sha

    async def put(
        self,
        path: str,
        data: bytes,
        if_match: str | None = None,
        if_none_match: str | None = None,
        *,
        turn: Turn | None = None,
        force: bool = False,
        device: str | None = None,
    ) -> tuple[str, bool]:
        """Write a whole file. Returns (sha, created). Raises Conflict / PreconditionRequired."""
        check_path(path)
        turn = turn or self._claim(path)
        async with self.lock:
            old = self._check_version(path, if_match, if_none_match, force)
            p = self.abspath(path)
            if p.is_dir():
                raise BadPath(path)
            try:
                atomic_write(p, data)
            except (FileExistsError, NotADirectoryError) as e:  # a parent is a file
                raise BadPath(path) from e
            sha = git_blob_sha(data)
            st = p.stat()
            self._sha_cache[path] = (st.st_mtime_ns, st.st_size, sha)
            self._note(path, describe(path), turn)
        await self._changed([(path, sha)], turn, device)
        return sha, old is None

    async def delete(
        self, path: str, if_match: str | None, *, turn: Turn | None = None, force: bool = False,
        device: str | None = None,
    ) -> None:  # fmt: skip
        check_path(path)
        turn = turn or self._claim(path)
        async with self.lock:
            cur = self.read(path)
            if cur is None:
                raise Conflict(None, None)
            if not force or if_match is not None:
                if if_match is None:
                    raise PreconditionRequired()
                if not self._etag_matches(if_match, cur[1]):
                    raise Conflict(cur[0], cur[1])
            p = self.abspath(path)
            p.unlink()
            self._sha_cache.pop(path, None)
            # drop now-empty parent directories (git doesn't track them)
            d = p.parent
            while d != self.root and not any(d.iterdir()):
                d.rmdir()
                d = d.parent
            self._note(path, describe(path, "delete"), turn)
        await self._changed([(path, None)], turn, device)

    async def write_many(self, files: dict[str, bytes], desc: str, group: str | None = None) -> None:
        """Server-side bulk write (sources): no version checks, one pending entry, no events."""
        async with self.lock:
            for path, data in files.items():
                atomic_write(self.abspath(path), data)
            self._note(group or next(iter(files)), desc, None)
        await self._schedule()

    async def records(
        self, path: str, ops: list[dict], *, turn: Turn | None = None, device: str | None = None
    ) -> tuple[str, list[dict]]:
        """Apply record ops in order to a JSONL file: {op: add|update|delete, id, record?}. All or nothing."""
        check_path(path)
        turn = turn or self._claim(path)
        if not RECORD_FILE.match(path):
            raise RecordError(400, "records only for annotations/<name>.jsonl and collections/<name>.jsonl")
        if not ops:
            raise RecordError(400, "no ops")
        async with self.lock:
            p = self.abspath(path)
            lines = p.read_text().splitlines() if p.is_file() else []
            entries: list[tuple[str | None, str]] = []  # (id or None, raw line); unparseable lines are kept
            for ln in lines:
                if not ln.strip():
                    continue
                try:
                    rid = json.loads(ln).get("id")
                except (ValueError, AttributeError):
                    rid = None
                entries.append((rid if isinstance(rid, str) else None, ln))
            results, descs = [], []
            for o in ops:
                op, rid, rec = o.get("op"), o.get("id"), o.get("record")
                if op not in ("add", "update", "delete") or not isinstance(rid, str) or not rid:
                    raise RecordError(400, f"bad op: {o!r}")
                idx = next((i for i, (eid, _) in enumerate(entries) if eid == rid), None)
                if op == "delete":
                    if idx is not None:
                        entries.pop(idx)
                    results.append({"op": op, "id": rid, "deleted": idx is not None})
                    descs.append(describe(path, op))
                    continue
                if not isinstance(rec, dict):
                    raise RecordError(400, f"{op} needs a record object")
                if rec.get("id", rid) != rid:
                    raise RecordError(400, "record.id differs from id")
                if op == "add":
                    new = {"id": rid, **{k: v for k, v in rec.items() if k != "id"}}
                    if idx is None:
                        entries.append((rid, ""))
                        idx = len(entries) - 1
                else:
                    if idx is None:
                        raise RecordError(404, f"no record {rid}")
                    new = {**json.loads(entries[idx][1]), **rec, "id": rid}
                entries[idx] = (rid, json.dumps(new, ensure_ascii=False))
                results.append({"op": op, "id": rid, "record": new})
                descs.append(describe(path, op))
            data = "".join(line + "\n" for _, line in entries).encode()
            atomic_write(p, data)
            sha = git_blob_sha(data)
            st = p.stat()
            self._sha_cache[path] = (st.st_mtime_ns, st.st_size, sha)
            for d in descs:
                self._note(path, d, turn, count=True)
        await self._changed([(path, sha)], turn, device, ops=results)
        return sha, results

    # pending changes and commits -------------------------------------------
    def _note(self, path: str, desc: str, turn: Turn | None, count: bool = False) -> None:
        """Remember a change for the next commit. Record ops are counted ("3× annotation added");
        other labels (repeated saves of a note, the three files of one ink page) appear once."""
        if turn is not None:
            turn.paths.add(path)
            if count or desc not in turn.descs:
                turn.descs.append(desc)
        else:
            seen = count or any(desc in ds for ds in self.pending.values())
            self.pending.setdefault(path, [])
            if count or not seen:
                self.pending[path].append(desc)

    async def _changed(self, changes, turn: Turn | None, device: str | None, ops: list[dict] | None = None):
        by = "ai" if turn is not None else "you"
        for path, sha in changes:
            payload = {"path": path, "sha": sha, "by": by}
            if device:
                payload["device"] = device
            if ops is not None:
                payload["ops"] = ops
            await self.emit("file_changed", payload)
        if turn is None:
            await self._schedule()

    async def _schedule(self) -> None:
        if self._timer and not self._timer.done():
            self._timer.cancel()
        if self.quiet <= 0:
            await self.flush()
        else:
            self._timer = asyncio.create_task(self._flush_later())

    async def _flush_later(self) -> None:
        try:
            await asyncio.sleep(self.quiet)
        except asyncio.CancelledError:
            return
        await self.flush()

    async def _stage(self, paths: list[str]) -> bool:
        """Stage these paths (existing or deleted). Returns True if anything is staged."""
        if not paths:
            return False
        tracked = set((await self.git("ls-files", "-z", "--", *paths)).split("\0")) - {""}
        keep = [
            p for p in paths
            if (self.root / p).exists() or p in tracked or any(t.startswith(p + "/") for t in tracked)
        ]  # fmt: skip
        if keep:
            await self.git("add", "-A", "--", *keep)
        out = await self.git("diff", "--cached", "--name-only", "-z")
        return bool(out.strip("\0"))

    async def _commit(self, message: str, author: str) -> dict | None:
        await self.git("commit", "-q", "--no-verify", "-m", message, author=author)
        sha = (await self.git("rev-parse", "HEAD")).strip()
        files = [f for f in (await self.git("show", "--name-only", "-z", "--format=", sha)).split("\0") if f]
        info = {"commit": sha, "message": message, "author": author, "files": files}
        await self.emit("commit", info)
        return info

    async def flush(self) -> dict | None:
        """Commit your pending changes now (paths an AI turn is writing stay pending)."""
        async with self.lock:
            busy = set().union(*(t.paths for t in self.turns)) if self.turns else set()
            ready = {p: d for p, d in self.pending.items() if p not in busy}
            if not ready:
                return None
            for p in ready:
                del self.pending[p]
            if not await self._stage(list(ready)):
                return None
            return await self._commit("you: " + summarize([d for ds in ready.values() for d in ds]), "you")

    @asynccontextmanager
    async def ai_turn(self, summary: str | None = None):
        turn = Turn(self, summary)
        self.turns.append(turn)
        try:
            yield turn
        finally:
            self.turns.remove(turn)
            async with self.lock:
                if await self._stage(sorted(turn.paths)):
                    msg = "ai: " + (turn.summary or summarize(turn.descs))
                    turn.commit = (await self._commit(msg, "ai"))["commit"]
                    for p in turn.paths:
                        self.pending.pop(p, None)

    # history and undo ----------------------------------------------------------
    async def history(self, limit: int = 50, path: str | None = None) -> list[dict]:
        args = ["log", f"-n{max(1, min(limit, 1000))}", "--format=%x1e%H%x1f%an%x1f%aI%x1f%s", "--name-only", "-z"]
        if path:
            args += ["--", check_path(path)]
        out = await self.git(*args, check=False)
        items = []
        for chunk in out.split("\x1e"):
            if not chunk.strip("\0\n"):
                continue
            head, _, rest = chunk.partition("\0")
            # with -z the file list follows the header after a NUL (git puts a newline first)
            sha, author, at, subject = head.split("\x1f", 3)
            files = [f.strip("\n") for f in rest.split("\0") if f.strip("\n")]
            items.append({"commit": sha, "author": author, "at": at, "message": subject, "files": files})
        return items

    def _claim(self, path: str) -> Turn | None:
        """A write to a path an AI turn is waiting for (a client creating the AI's highlight) belongs to that turn."""
        for t in self.turns:
            if path in t.expected:
                return t
        return None

    async def undo(self, commit: str) -> dict:
        """Revert one commit (any author) as a new `undo: …` commit.

        Chat history (`chats/`) is never reverted: undoing an AI turn takes back what it changed, not the
        conversation, and later turns of the same chat don't block the undo."""
        if not re.fullmatch(r"[0-9a-f]{4,40}", commit):
            raise RecordError(400, "bad commit id")
        await self.flush()
        async with self.lock:
            full = (await self.git("rev-parse", "--verify", "-q", commit + "^{commit}", check=False)).strip()
            if not full:
                raise RecordError(404, "no such commit")
            parents = (await self.git("rev-list", "--parents", "-n1", full)).split()
            if len(parents) < 2:
                raise RecordError(400, "can't undo the first commit")
            subject = (await self.git("log", "-n1", "--format=%s", full)).strip()
            files = [f for f in (await self.git("show", "--name-only", "-z", "--format=", full)).split("\0") if f]
            keep = [f for f in files if not f.startswith("chats/")]
            if not keep:
                raise RecordError(409, "nothing to undo (that turn only talked)")
            if len(keep) == len(files):
                try:
                    await self.git("revert", "--no-commit", full)
                except GitError as e:
                    await self.git("revert", "--abort", check=False)
                    await self.git("reset", "-q", "--merge", check=False)
                    raise RecordError(409, "undo conflicts with later changes; undo those first") from e
            else:
                patch = self.root / ".git" / "lh-undo.patch"
                patch.write_bytes((await self.git("diff", "--binary", full, parents[1], "--", *keep)).encode())
                try:
                    await self.git("apply", "--index", "--3way", "--whitespace=nowarn", str(patch))
                except GitError as e:
                    await self.git("reset", "-q", "--", *keep, check=False)
                    await self.git("checkout", "-q", "HEAD", "--", *keep, check=False)
                    raise RecordError(409, "undo conflicts with later changes; undo those first") from e
                finally:
                    patch.unlink(missing_ok=True)
            if not (await self.git("diff", "--cached", "--name-only")).strip():
                await self.git("revert", "--quit", check=False)
                raise RecordError(409, "nothing to undo (already reverted?)")
            info = await self._commit(f"undo: {subject} ({full[:7]})", "you")
            await self.git("revert", "--quit", check=False)
            self._sha_cache.clear()
        for f in info["files"]:
            await self.emit("file_changed", {"path": f, "sha": self.sha(f), "by": "undo"})
        return info


async def _noop_emit(_type: str, _payload: dict) -> None:
    return None
