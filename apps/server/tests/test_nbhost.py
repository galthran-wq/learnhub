"""The notebook host (nbhost.py): notebooks are served only on their own origin, behind a one-time capability."""

import httpx
import pytest
from conftest import NB_ORIGIN, PASSWORD, nb_open, nb_ws_connect
from starlette.websockets import WebSocketDisconnect
from test_notebooks import FakeRunner

from learnhub import nbhost


@pytest.fixture
def nb(client, project):
    """A running notebook session (fake runner) whose marimo answers every request with a small page."""
    st = client.app.state.lh
    st.s.sandbox_token, st.s.sandbox_url, st.s.notebook_sync_seconds = "tok", "http://sandbox:8080", 3600
    st.notebooks.runner.client = httpx.AsyncClient(transport=httpx.MockTransport(FakeRunner()))
    st.nbproxy.client = httpx.AsyncClient(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, text="<html><head></head>marimo</html>", headers={"content-type": "text/html"})))  # fmt: skip
    client.post(f"/api/p/{project}/notebooks", json={"title": "a"})
    client.post(f"/api/p/{project}/notebooks", json={"title": "b"})
    sid = client.post(f"/api/p/{project}/notebooks/a/session").json()["session"]
    return sid


def embed(client, project, slug="a"):
    r = client.post(f"/api/p/{project}/notebooks/{slug}/session/embed", headers={"Origin": "https://testserver"})
    assert r.status_code == 200, r.text
    return r.json()


def test_the_app_cookie_is_host_only_and_not_valid_on_the_notebook_host(client, project, nb, codes):
    # the app's session cookie has no Domain: browsers never send it to nb.<host>
    r = client.post("/api/auth/login", json={"password": PASSWORD, "totp": codes.next()})
    sc = r.headers["set-cookie"].lower()
    assert "domain=" not in sc and "httponly" in sc and "path=/" in sc
    # and even when sent there explicitly (or as a device token), it opens nothing
    login = client.cookies.get("lh_session")
    url = f"{NB_ORIGIN}/api/p/{project}/nb/{nb}/"
    assert client.get(url, headers={"Cookie": f"lh_session={login}"}).status_code == 401
    assert client.get(url, headers={"Authorization": f"Bearer {login}"}).status_code == 401
    with pytest.raises(WebSocketDisconnect) as e, client.websocket_connect(
            "wss" + url[5:] + "ws", headers={"cookie": f"lh_session={login}", "origin": NB_ORIGIN}) as w:  # fmt: skip
        w.receive_json()
    assert e.value.code == 4401


def test_redeeming_sets_a_session_scoped_cookie_and_drops_the_token(client, project, nb):
    got = embed(client, project)
    assert got["origin"] == NB_ORIGIN and got["session"] == nb and got["expires_in"] == 60
    r = client.get(got["url"] + "&kiosk=1", follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == f"/api/p/{project}/nb/{nb}/?kiosk=1"
    assert r.headers["content-security-policy"] == "frame-ancestors https://testserver"
    sc = r.headers["set-cookie"].lower()
    assert sc.startswith("lh_nb=") and f"path=/api/p/{project}/nb/{nb}/" in sc
    assert "httponly" in sc and "secure" in sc and "samesite=lax" in sc and "domain=" not in sc
    page = client.get(NB_ORIGIN + r.headers["location"])
    assert page.status_code == 200 and "marimo" in page.text
    assert page.headers["content-security-policy"] == "frame-ancestors https://testserver"
    # the WebSocket goes through with that cookie (the fake marimo has none: 1011 after the check)
    with pytest.raises(WebSocketDisconnect) as e, nb_ws_connect(client, NB_ORIGIN + r.headers["location"]) as w:
        w.receive_json()
    assert e.value.code == 1011


def test_a_token_works_once(client, project, nb):
    url = embed(client, project)["url"]
    assert client.get(url, follow_redirects=False).status_code == 303
    client.cookies.delete("lh_nb")
    assert client.get(url, follow_redirects=False).status_code == 401


def test_a_token_expires_after_a_minute(client, project, nb, monkeypatch):
    url = embed(client, project)["url"]
    real = nbhost.time.time
    monkeypatch.setattr(nbhost.time, "time", lambda: real() + 61)
    assert client.get(url, follow_redirects=False).status_code == 401


def test_a_token_is_bound_to_its_project_and_session(client, project, nb):
    st = client.app.state.lh
    sid_b = client.post(f"/api/p/{project}/notebooks/b/session").json()["session"]
    url = embed(client, project, "a")["url"]
    token = url.split("?token=")[1]
    # another session of the same project, another project, a forged signature
    assert (
        client.get(f"{NB_ORIGIN}/api/p/{project}/nb/{sid_b}/?token={token}", follow_redirects=False).status_code == 401
    )
    other = client.post("/api/projects", json={"title": "Other"}).json()["id"]
    assert client.get(f"{NB_ORIGIN}/api/p/{other}/nb/{nb}/?token={token}", follow_redirects=False).status_code == 401
    body, sig = token.split(".")
    assert client.get(f"{NB_ORIGIN}/api/p/{project}/nb/{nb}/?token={body}.{sig[::-1]}",
                      follow_redirects=False).status_code == 401  # fmt: skip
    # a cookie of session a sent to session b's path: refused (the path scope is not the only check)
    assert client.get(url, follow_redirects=False).status_code == 303
    cookie = client.cookies.get("lh_nb", domain="nb.testserver")
    assert (
        client.get(f"{NB_ORIGIN}/api/p/{project}/nb/{sid_b}/", headers={"Cookie": f"lh_nb={cookie}"}).status_code == 401
    )
    # and a token minted by another api process (another key) is worthless here
    alien = nbhost.Capabilities().mint(project, nb, "x", "https://testserver")
    assert client.get(f"{NB_ORIGIN}/api/p/{project}/nb/{nb}/?token={alien}", follow_redirects=False).status_code == 401
    assert st.nbcaps.check(cookie, project, nb) is not None


def test_logging_out_ends_the_notebook_cookie(client, project, nb):
    url = nb_open(client, project, "a")
    assert client.get(url).status_code == 200
    client.post("/api/auth/logout")
    assert client.get(url).status_code == 401


def test_only_the_proxy_is_reachable_on_the_notebook_host(client, project, nb):
    nb_open(client, project, "a")
    login = client.cookies.get("lh_session")
    for path in ("/", "/api/health", "/api/auth/me", "/api/projects", f"/api/p/{project}/notebooks",
                 f"/api/p/{project}/file/notebooks/a.py", "/api/docs", "/p/x/read/y"):  # fmt: skip
        r = client.get(NB_ORIGIN + path, headers={"Cookie": f"lh_session={login}"})
        assert r.status_code == 404, path
    r = client.post(f"{NB_ORIGIN}/api/p/{project}/notebooks", json={"title": "x"},
                    headers={"Cookie": f"lh_session={login}", "Origin": NB_ORIGIN})  # fmt: skip
    assert r.status_code == 404
    with pytest.raises(WebSocketDisconnect) as e, client.websocket_connect(
            f"wss://nb.testserver/api/p/{project}/ws", headers={"cookie": f"lh_session={login}"}) as w:  # fmt: skip
        w.receive_json()
    assert e.value.code == 4404


def test_the_proxy_is_refused_on_the_app_host(client, project, nb):
    url = embed(client, project)["url"]
    path = url[len(NB_ORIGIN) :]
    assert client.get(path, follow_redirects=False).status_code == 404  # the token is not redeemed here either
    assert client.get(url, follow_redirects=False).status_code == 303  # (so it still works where it belongs)
    cookie = client.cookies.get("lh_nb", domain="nb.testserver")
    base = path.split("?")[0]
    assert client.get(base, headers={"Cookie": f"lh_nb={cookie}"}).status_code == 404
    assert client.get(base.rstrip("/")).status_code == 404
    with pytest.raises(WebSocketDisconnect) as e, client.websocket_connect(
            base + "ws", headers={"cookie": f"lh_nb={cookie}"}) as w:  # fmt: skip
        w.receive_json()
    assert e.value.code == 4404


def test_a_websocket_from_another_origin_is_refused(client, project, nb):
    url = nb_open(client, project, "a")
    tok = client.cookies.get("lh_nb", domain="nb.testserver")
    with pytest.raises(WebSocketDisconnect) as e, client.websocket_connect(
            "wss" + url[5:] + "ws", headers={"cookie": f"lh_nb={tok}", "origin": "https://testserver"}) as w:  # fmt: skip
        w.receive_json()
    assert e.value.code == 4403


def test_without_a_notebook_origin_there_is_no_proxy(client, project, nb):
    client.app.state.lh.s.notebook_origin = ""
    r = client.post(f"/api/p/{project}/notebooks/a/session/embed")
    assert r.status_code == 503 and "LEARNHUB_NOTEBOOK_ORIGIN" in r.json()["detail"]
    assert client.get(f"/api/p/{project}/nb/{nb}/").status_code == 404
    # the rest of the app is unaffected
    assert client.get(f"/api/p/{project}/notebooks").status_code == 200


def test_embed_needs_a_login_and_a_running_session(client, project, nb):
    assert client.post(f"/api/p/{project}/notebooks/b/session/embed").status_code == 404  # b is not running
    client.cookies.delete("lh_session")
    assert client.post(f"/api/p/{project}/notebooks/a/session/embed").status_code == 401
