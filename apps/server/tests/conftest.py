import os
import sys
import time
from pathlib import Path

import pyotp
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parent))
os.environ.setdefault("PYDANTIC_AI_NO_BANNER", "1")

from learnhub.config import Settings  # noqa: E402
from learnhub.main import create_app  # noqa: E402

PASSWORD = "correct horse battery staple"
TOTP_SECRET = pyotp.random_base32()


def totp_code(offset_steps: int = 0) -> str:
    t = pyotp.TOTP(TOTP_SECRET)
    return t.at(time.time() + offset_steps * t.interval)


class Codes:
    """Each TOTP code works once; hand out codes from distinct time steps (now, then +1)."""

    def __init__(self):
        self.used: set[str] = set()

    def next(self) -> str:
        t = pyotp.TOTP(TOTP_SECRET)
        now = int(time.time())
        for off in (0, 1):  # increasing counters, safe across a step boundary
            c = t.generate_otp(now // t.interval + off)
            if c not in self.used:
                self.used.add(c)
                return c
        raise RuntimeError("out of TOTP codes in this window")


@pytest.fixture
def settings(tmp_path) -> Settings:
    return Settings(
        data_dir=tmp_path / "server",
        repos_dir=tmp_path / "repos",
        blob_backend="fs",
        blob_dir=tmp_path / "blobs",
        commit_quiet_seconds=0,
        bootstrap_password=PASSWORD,
        bootstrap_totp_secret=TOTP_SECRET,
        login_max_failures_per_ip=3,
        login_max_failures_total=6,
        memory_idle_seconds=0,
        openrouter_api_key="",
        venice_api_key="",
        tutor_device_grace=0.0,  # an absent device fails at once; test_reconnect.py turns the grace period on
        guide_min_pages=0,  # the test books are a few pages long; test_book_folders.py checks the threshold
    )


@pytest.fixture
def anon(settings):
    with TestClient(create_app(settings), base_url="https://testserver") as c:
        yield c


@pytest.fixture
def codes():
    return Codes()


@pytest.fixture
def client(anon, codes):
    r = anon.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()})
    assert r.status_code == 200, r.text
    return anon


@pytest.fixture
def project(client) -> str:
    r = client.post("/api/projects", json={"title": "Test Project"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def ws_connect(client, url):
    """The test client doesn't send Secure cookies on WebSockets; pass the session cookie explicitly."""
    return client.websocket_connect(url, headers={"cookie": f"lh_session={client.cookies.get('lh_session')}"})
