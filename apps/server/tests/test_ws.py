import threading
import time

from conftest import ws_connect


def recv_until(ws, type_=None, id_=None):
    while True:
        m = ws.receive_json()
        if (type_ and m.get("type") == type_) or (id_ and m.get("id") == id_ and "ok" in m):
            return m


def test_edit_from_a_reaches_b(client, project):
    url = f"/api/p/{project}/ws"
    with ws_connect(client, url) as a, ws_connect(client, url) as b:
        a.send_json({"id": "1", "type": "hello", "payload": {"device": "pc", "kind": "web"}})
        ra = recv_until(a, id_="1")
        assert ra["ok"] and ra["result"]["project"] == project
        b.send_json({"id": "1", "type": "hello", "payload": {"device": "ipad", "kind": "ipad"}})
        rb = recv_until(b, id_="1")
        assert {d["device"] for d in rb["result"]["devices"]} == {"pc", "ipad"}

        t0 = time.monotonic()
        r = client.put(
            f"/api/p/{project}/file/notes/live.md", content=b"hi", headers={"If-None-Match": "*", "X-Device": "pc"}
        )
        ev = recv_until(b, "file_changed")
        elapsed = time.monotonic() - t0
        assert elapsed < 2.0
        assert ev["id"] == "" and ev["payload"] == {
            "path": "notes/live.md",
            "sha": r.json()["sha"],
            "by": "you",
            "device": "pc",
        }
        # record ops carry the ops
        client.post(f"/api/p/{project}/records/annotations/s.jsonl", json={"op": "add", "id": "a1", "record": {"k": 1}})
        ev = recv_until(b, "file_changed")
        assert ev["payload"]["path"] == "annotations/s.jsonl"
        assert ev["payload"]["ops"] == [{"op": "add", "id": "a1", "record": {"id": "a1", "k": 1}}]
        # commits are announced too
        ev = recv_until(b, "commit")
        assert ev["payload"]["message"].startswith("you: ")


def test_route_to_device_and_view_state(client, project):
    url = f"/api/p/{project}/ws"
    with ws_connect(client, url) as pc, ws_connect(client, url) as ipad:
        pc.send_json({"id": "h", "type": "hello", "payload": {"device": "pc"}})
        recv_until(pc, id_="h")
        ipad.send_json({"id": "h", "type": "hello", "payload": {"device": "ipad"}})
        recv_until(ipad, id_="h")
        ipad.send_json({"id": "v", "type": "view_state", "payload": {"source": "sicp", "page": 12}})
        assert recv_until(ipad, id_="v")["ok"]
        devs = {d["device"]: d for d in client.get(f"/api/p/{project}/devices").json()}
        assert devs["ipad"]["view_state"] == {"source": "sicp", "page": 12}

        # the iPad answers a navigate request routed from the PC
        def ipad_side():
            m = recv_until(ipad, "navigate")
            assert m["id"].startswith("srv_") and m["payload"] == {"page": 40}
            ipad.send_json({"id": m["id"], "ok": True, "result": {"status": "ok", "page": 40}})

        t = threading.Thread(target=ipad_side)
        t.start()
        pc.send_json(
            {"id": "r1", "type": "route", "payload": {"to": "ipad", "type": "navigate", "payload": {"page": 40}}}
        )
        r = recv_until(pc, id_="r1")
        t.join(5)
        assert r == {"id": "r1", "ok": True, "result": {"status": "ok", "page": 40}}

        pc.send_json({"id": "r2", "type": "route", "payload": {"to": "phone", "type": "navigate", "payload": {}}})
        r = recv_until(pc, id_="r2")
        assert r["ok"] is False and r["error"] == {"code": "no_reader", "message": "no reader connected"}

        pc.send_json({"id": "u", "type": "nope", "payload": {}})
        assert recv_until(pc, id_="u")["error"]["code"] == "unknown_type"
        pc.send_json({"id": "p", "type": "ping"})
        assert recv_until(pc, id_="p")["result"] == {"pong": True}


def test_websocket_bearer_and_query_token(anon, client, project, codes):
    from conftest import PASSWORD

    token = client.post("/api/auth/device", json={"password": PASSWORD, "totp": codes.next()}).json()["token"]
    anon.cookies.clear()
    with anon.websocket_connect(f"/api/p/{project}/ws", headers={"Authorization": f"Bearer {token}"}) as ws:
        ws.send_json({"id": "1", "type": "ping"})
        assert recv_until(ws, id_="1")["ok"]
    with anon.websocket_connect(f"/api/p/{project}/ws?token={token}") as ws:
        ws.send_json({"id": "1", "type": "ping"})
        assert recv_until(ws, id_="1")["ok"]


def test_route_prefers_native_over_panel(client, project):
    """iPad: the native app (kind ipad) and the web panel (kind ipad-panel) share one device name; a request goes
    to the native connection only, and falls back to the panel when the native app is gone."""
    url = f"/api/p/{project}/ws"
    with ws_connect(client, url) as pc, ws_connect(client, url) as native:
        pc.send_json({"id": "h", "type": "hello", "payload": {"device": "pc"}})
        recv_until(pc, id_="h")
        native.send_json({"id": "h", "type": "hello", "payload": {"device": "ipad-1", "kind": "ipad"}})
        recv_until(native, id_="h")
        with ws_connect(client, url) as panel:  # connects later than the native app
            panel.send_json({"id": "h", "type": "hello", "payload": {"device": "ipad-1", "kind": "ipad-panel"}})
            recv_until(panel, id_="h")

            def answer(ws, who):
                m = recv_until(ws, "navigate")
                ws.send_json({"id": m["id"], "ok": True, "result": {"by": who}})

            t = threading.Thread(target=answer, args=(native, "native"))
            t.start()
            pc.send_json({"id": "r", "type": "route", "payload": {"to": "ipad-1", "type": "navigate", "payload": {}}})
            assert recv_until(pc, id_="r")["result"] == {"by": "native"}
            t.join(5)
            native.close()
            time.sleep(0.3)
            t = threading.Thread(target=answer, args=(panel, "panel"))
            t.start()
            pc.send_json({"id": "r2", "type": "route", "payload": {"to": "ipad-1", "type": "navigate", "payload": {}}})
            assert recv_until(pc, id_="r2")["result"] == {"by": "panel"}
            t.join(5)
