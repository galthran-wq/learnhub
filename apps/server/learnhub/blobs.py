"""Content-addressed blob store (PDF bytes) keyed by sha256: S3 API (SeaweedFS, R2) or a local folder."""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from pathlib import Path
from typing import Protocol

from .config import Settings


class BlobStore(Protocol):
    def ensure_ready(self) -> None: ...
    def exists(self, sha: str) -> bool: ...
    def put_file(self, sha: str, path: Path, content_type: str) -> None: ...
    def size(self, sha: str) -> int | None: ...
    def open(self, sha: str, start: int | None = None, end: int | None = None) -> Iterator[bytes]: ...
    def get_to_file(self, sha: str, path: Path) -> None: ...


CHUNK = 256 * 1024


class FsBlobStore:
    def __init__(self, root: Path):
        self.root = root

    def _p(self, sha: str) -> Path:
        return self.root / sha[:2] / sha

    def ensure_ready(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)

    def exists(self, sha: str) -> bool:
        return self._p(sha).is_file()

    def put_file(self, sha: str, path: Path, content_type: str) -> None:
        dst = self._p(sha)
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.with_suffix(".tmp")
        shutil.copyfile(path, tmp)
        tmp.replace(dst)

    def size(self, sha: str) -> int | None:
        p = self._p(sha)
        return p.stat().st_size if p.is_file() else None

    def open(self, sha: str, start: int | None = None, end: int | None = None) -> Iterator[bytes]:
        with self._p(sha).open("rb") as f:
            pos = start or 0
            f.seek(pos)
            while end is None or pos <= end:
                n = CHUNK if end is None else min(CHUNK, end - pos + 1)
                b = f.read(n)
                if not b:
                    break
                pos += len(b)
                yield b

    def get_to_file(self, sha: str, path: Path) -> None:
        shutil.copyfile(self._p(sha), path)


class S3BlobStore:
    def __init__(self, s: Settings):
        import boto3
        from botocore.config import Config

        self.bucket = s.s3_bucket
        self.client = boto3.client(
            "s3",
            endpoint_url=s.s3_endpoint,
            region_name=s.s3_region,
            aws_access_key_id=s.s3_access_key or None,
            aws_secret_access_key=s.s3_secret_key or None,
            config=Config(s3={"addressing_style": "path"}, retries={"max_attempts": 5, "mode": "standard"}),
        )

    def ensure_ready(self) -> None:
        from botocore.exceptions import ClientError

        try:
            self.client.head_bucket(Bucket=self.bucket)
        except ClientError:
            self.client.create_bucket(Bucket=self.bucket)

    def size(self, sha: str) -> int | None:
        from botocore.exceptions import ClientError

        try:
            return self.client.head_object(Bucket=self.bucket, Key=sha)["ContentLength"]
        except ClientError:
            return None

    def exists(self, sha: str) -> bool:
        return self.size(sha) is not None

    def put_file(self, sha: str, path: Path, content_type: str) -> None:
        self.client.upload_file(str(path), self.bucket, sha, ExtraArgs={"ContentType": content_type})

    def open(self, sha: str, start: int | None = None, end: int | None = None) -> Iterator[bytes]:
        kw = {}
        if start is not None:
            kw["Range"] = f"bytes={start}-{'' if end is None else end}"
        body = self.client.get_object(Bucket=self.bucket, Key=sha, **kw)["Body"]
        try:
            yield from body.iter_chunks(CHUNK)
        finally:
            body.close()

    def get_to_file(self, sha: str, path: Path) -> None:
        self.client.download_file(self.bucket, sha, str(path))


def make_store(s: Settings) -> BlobStore:
    return FsBlobStore(s.blob_dir) if s.blob_backend == "fs" else S3BlobStore(s)
