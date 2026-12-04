import time

import pyotp
import pytest
from conftest import PASSWORD, TOTP_SECRET
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from learnhub import admin
from learnhub.auth import LoginLimiter
from learnhub.config import Settings, get_settings
from learnhub.main import create_app


def test_api_requires_login(anon):
    assert anon.get("/api/projects").status_code == 401
    assert anon.get("/api/auth/me").status_code == 401
    assert anon.get("/api/health").status_code == 200
    assert anon.get("/").status_code == 200  # the web build is public
    assert anon.get("/projects/x").status_code == 200  # app routes get index.html
    assert anon.get("/.env").status_code == 404  # missing files don't


def test_login_sets_session_cookie(anon, codes):
    assert anon.post("/api/auth/login", json={"password": "nope", "totp": codes.next()}).status_code == 401
    r = anon.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()})
    assert r.status_code == 200
    cookie = r.headers["set-cookie"]
    for attr in ("lh_session=", "HttpOnly", "Secure", "SameSite=lax", "Max-Age=2592000", "Path=/"):
        assert attr.lower() in cookie.lower(), cookie
    assert anon.get("/api/auth/me").json()["session"]["kind"] == "browser"
    assert anon.get("/api/projects").status_code == 200


def test_totp_required_and_single_use(anon):
    assert anon.post("/api/auth/login", json={"password": PASSWORD}).status_code == 401
    assert anon.post("/api/auth/login", json={"password": PASSWORD, "totp": "000000x"}).status_code == 401
    code = pyotp.TOTP(TOTP_SECRET).now()
    assert anon.post("/api/auth/login", json={"password": PASSWORD, "totp": code}).status_code == 200
    # replaying the same code fails
    assert anon.post("/api/auth/login", json={"password": PASSWORD, "totp": code}).status_code == 401


def test_lockout_per_ip(anon, codes):
    for _ in range(3):
        assert anon.post("/api/auth/login", json={"password": "bad", "totp": "123456"}).status_code == 401
    r = anon.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()})
    assert r.status_code == 429
    assert int(r.headers["retry-after"]) > 0


def test_global_lockout():
    s = Settings(login_max_failures_per_ip=100, login_max_failures_total=4, lockout_seconds=60)
    lim = LoginLimiter(s)
    for i in range(4):
        lim.check(f"10.0.0.{i}")
        lim.failed(f"10.0.0.{i}")
    with pytest.raises(Exception) as e:
        lim.check("10.9.9.9")
    assert e.value.status_code == 429
    lim.locked_until = time.time() - 1  # lock expires
    lim.check("10.9.9.9")


def test_device_token_bearer_and_cookie(anon, settings, codes):
    r = anon.post("/api/auth/device", json={"password": PASSWORD, "totp": codes.next(), "name": "iPad"})
    assert r.status_code == 200
    token, sid = r.json()["token"], r.json()["session"]["id"]
    assert "set-cookie" not in r.headers
    assert anon.get("/api/projects").status_code == 401  # no cookie was set
    h = {"Authorization": f"Bearer {token}"}
    me = anon.get("/api/auth/me", headers=h).json()["session"]
    assert me["kind"] == "device" and me["name"] == "iPad"
    # the same token as the session cookie (the iPad's web views)
    anon.cookies.set("lh_session", token, domain="testserver.local")
    assert anon.get("/api/projects").status_code == 200
    anon.cookies.clear()
    # list and revoke
    sessions = anon.get("/api/auth/sessions", headers=h).json()
    assert [s["id"] for s in sessions] == [sid] and sessions[0]["current"]
    assert anon.delete(f"/api/auth/sessions/{sid}", headers=h).status_code == 200
    assert anon.get("/api/auth/me", headers=h).status_code == 401


def test_sessions_list_and_revoke_other(client, codes):
    r = client.post("/api/auth/device", json={"password": PASSWORD, "totp": codes.next(), "name": "iPad"})
    dev = r.json()["session"]["id"]
    ids = {s["id"]: s for s in client.get("/api/auth/sessions").json()}
    assert dev in ids and len(ids) == 2
    assert client.delete(f"/api/auth/sessions/{dev}").status_code == 200
    assert client.get("/api/auth/me").status_code == 200  # own session still fine
    assert client.post("/api/auth/logout").status_code == 200
    assert client.get("/api/auth/me").status_code == 401


def test_sessions_survive_restart(settings, codes):
    with TestClient(create_app(settings), base_url="https://testserver") as c:
        assert c.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()}).status_code == 200
        cookie = c.cookies.get("lh_session")
    with TestClient(create_app(settings), base_url="https://testserver") as c2:
        assert c2.get("/api/auth/me", headers={"Authorization": f"Bearer {cookie}"}).status_code == 200


def test_cross_origin_write_refused(client):
    r = client.post("/api/projects", json={"title": "x"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    r = client.post("/api/projects", json={"title": "x"}, headers={"Origin": "https://testserver"})
    assert r.status_code == 201


def test_websocket_requires_login(anon, client, project):
    anon.cookies.clear()
    with pytest.raises(WebSocketDisconnect) as e, anon.websocket_connect(f"/api/p/{project}/ws") as ws:
        ws.receive_json()
    assert e.value.code == 4401


def test_admin_cli(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("LEARNHUB_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    try:
        monkeypatch.setattr("sys.stdin", __import__("io").StringIO("a-new-password\n"))
        assert admin.main(["set-password", "--password-stdin"]) == 0
        assert admin.main(["totp-setup"]) == 0
        out = capsys.readouterr().out
        uri = out.strip().splitlines()[-1]
        assert uri.startswith("otpauth://totp/") and "issuer=learnhub" in uri
        secret = pyotp.parse_uri(uri).secret
        s = Settings(data_dir=tmp_path, blob_backend="fs", blob_dir=tmp_path / "b", repos_dir=tmp_path / "r")
        with TestClient(create_app(s), base_url="https://testserver") as c:
            r = c.post("/api/auth/login", json={"password": "a-new-password", "totp": pyotp.TOTP(secret).now()})
            assert r.status_code == 200
        assert (tmp_path / "account.json").stat().st_mode & 0o777 == 0o600
    finally:
        get_settings.cache_clear()


def test_websocket_cross_origin_refused(client, project):
    tok = client.cookies.get("lh_session")
    hdr = {"cookie": f"lh_session={tok}", "origin": "https://evil.example"}
    with pytest.raises(WebSocketDisconnect) as e, client.websocket_connect(f"/api/p/{project}/ws", headers=hdr) as ws:
        ws.receive_json()
    assert e.value.code == 4403


def test_put_under_a_file_is_a_bad_path(client, project):
    client.put(f"/api/p/{project}/file/notes/a.md", content=b"a", headers={"If-None-Match": "*"})
    r = client.put(f"/api/p/{project}/file/notes/a.md/b.md", content=b"b", headers={"If-None-Match": "*"})
    assert r.status_code == 400
