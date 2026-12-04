"""The S3 blob store against a real S3 endpoint (SeaweedFS on CI). Skipped unless LEARNHUB_TEST_S3_ENDPOINT is set."""

import hashlib
import os
import secrets

import pytest

from learnhub.blobs import S3BlobStore
from learnhub.config import Settings

ENDPOINT = os.environ.get("LEARNHUB_TEST_S3_ENDPOINT")
pytestmark = pytest.mark.skipif(not ENDPOINT, reason="no LEARNHUB_TEST_S3_ENDPOINT")


def test_s3_roundtrip(tmp_path):
    s = Settings(
        s3_endpoint=ENDPOINT,
        s3_bucket=f"test-{secrets.token_hex(4)}",
        s3_access_key=os.environ.get("LEARNHUB_TEST_S3_ACCESS_KEY", ""),
        s3_secret_key=os.environ.get("LEARNHUB_TEST_S3_SECRET_KEY", ""),
    )
    store = S3BlobStore(s)
    store.ensure_ready()
    store.ensure_ready()  # idempotent
    data = secrets.token_bytes(700_000)
    sha = hashlib.sha256(data).hexdigest()
    src = tmp_path / "in.pdf"
    src.write_bytes(data)
    assert not store.exists(sha) and store.size(sha) is None
    store.put_file(sha, src, "application/pdf")
    assert store.exists(sha) and store.size(sha) == len(data)
    assert b"".join(store.open(sha)) == data
    assert b"".join(store.open(sha, 100, 199)) == data[100:200]
    assert b"".join(store.open(sha, len(data) - 10, None)) == data[-10:]
    out = tmp_path / "out.pdf"
    store.get_to_file(sha, out)
    assert out.read_bytes() == data


def test_s3_wrong_credentials_fail(tmp_path):
    if not os.environ.get("LEARNHUB_TEST_S3_ACCESS_KEY"):
        pytest.skip("endpoint without credentials")
    s = Settings(s3_endpoint=ENDPOINT, s3_bucket="learnhub-nope", s3_access_key="x", s3_secret_key="y")
    with pytest.raises(Exception):  # noqa: B017
        S3BlobStore(s).ensure_ready()
