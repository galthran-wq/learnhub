import hashlib
import json
import os
import re
import tempfile
import time
import unicodedata
from datetime import UTC, datetime
from pathlib import Path


def now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def atomic_write(path: Path, data: bytes, mode: int | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def write_json(path: Path, obj, mode: int | None = None) -> None:
    atomic_write(path, (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode(), mode)


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def git_blob_sha(data: bytes) -> str:
    """The sha git gives this content as a blob (`git hash-object`)."""
    h = hashlib.sha1(b"blob %d\0" % len(data))
    h.update(data)
    return h.hexdigest()


def slugify(text: str, fallback: str = "item", max_len: int = 48) -> str:
    t = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    t = re.sub(r"[^a-z0-9]+", "-", t).strip("-")[:max_len].strip("-")
    return t or fallback


def monotonic() -> float:
    return time.monotonic()


SECRET_QUERY = re.compile(r"([?&](?:token|access_token|key)=)[^&\s\"']+", re.I)


class RedactSecrets:
    """A logging filter: credentials in query strings (`?token=…`) never reach a log line. uvicorn logs the full
    request target, WebSocket handshakes included."""

    def filter(self, record) -> bool:
        if isinstance(record.msg, str) and "=" in record.msg:
            record.msg = SECRET_QUERY.sub(r"\1[redacted]", record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(SECRET_QUERY.sub(r"\1[redacted]", a) if isinstance(a, str) else a for a in record.args)
        return True


def redact_logs() -> None:
    import logging

    f = RedactSecrets()
    for name in ("uvicorn.access", "uvicorn.error", "uvicorn", "learnhub"):
        lg = logging.getLogger(name)
        if not any(isinstance(x, RedactSecrets) for x in lg.filters):
            lg.addFilter(f)
