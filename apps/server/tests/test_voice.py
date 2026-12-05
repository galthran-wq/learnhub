"""Voice calls (spike S9): LiveKit tokens, the voice worker's socket, voice fields in chats, barge-in, the ledger."""

import asyncio
import base64
import hashlib
import hmac
import json

import pytest
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel
from tutor_util import Device, Script, done, use_model

WORKER_TOKEN = "w" * 32
SECRET = "s" * 40


@pytest.fixture
def settings(settings, tmp_path):
    cfg = tmp_path / "voice.yaml"
    cfg.write_text("mode: realtime\ncascade:\n  stt: openrouter\nrealtime:\n  provider: phonic\n")
    return settings.model_copy(update={"livekit_url": "wss://lk.example", "livekit_api_key": "lhkey",
                                       "livekit_api_secret": SECRET, "voice_worker_token": WORKER_TOKEN,
                                       "voice_config": cfg})  # fmt: skip


def jwt_claims(tok: str) -> dict:
    head, payload, sig = tok.split(".")
    want = hmac.new(SECRET.encode(), f"{head}.{payload}".encode(), hashlib.sha256).digest()
    assert base64.urlsafe_b64decode(sig + "=" * (-len(sig) % 4)) == want
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


def test_status_and_token_new_and_existing_chat(client, project):
    assert client.get("/api/voice").json() == {"enabled": True, "mode": "realtime", "provider": "phonic"}
    r = client.post(f"/api/p/{project}/voice/token", json={"device": "pc-1"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["url"] == "wss://lk.example" and out["chat_id"].startswith("c")
    c = jwt_claims(out["token"])
    assert c["iss"] == "lhkey" and c["video"]["room"] == out["room"] and c["video"]["roomJoin"] is True
    meta = json.loads(c["roomConfig"]["agents"][0]["metadata"])
    assert c["roomConfig"]["agents"][0]["agentName"] == "learnhub-voice"
    assert meta == {"project": project, "chat_id": out["chat_id"], "device": "pc-1", "call_id": out["call_id"]}
    # the new chat exists; a call from it continues it
    assert client.get(f"/api/p/{project}/chats/{out['chat_id']}").status_code == 200
    again = client.post(f"/api/p/{project}/voice/token", json={"device": "pc-1", "chat_id": out["chat_id"]}).json()
    assert again["chat_id"] == out["chat_id"] and again["room"] != out["room"]
    # an id the panel made up (a new chat not sent yet) is created
    made = client.post(f"/api/p/{project}/voice/token", json={"device": "x", "chat_id": "c-made-up"}).json()
    assert made["chat_id"] == "c-made-up" and client.get(f"/api/p/{project}/chats/c-made-up").status_code == 200


def test_voice_off_without_livekit(anon):
    # the default settings fixture has no LiveKit: the endpoint says so (anon -> 401 first)
    assert anon.get("/api/voice").status_code == 401


def worker_ws(client, project):
    # the worker authenticates with a header: a token in the URL would reach access logs
    return client.websocket_connect(f"/api/p/{project}/ws", headers={"authorization": f"Bearer {WORKER_TOKEN}"})


def test_worker_query_token_still_accepted(client, project):
    with client.websocket_connect(f"/api/p/{project}/ws?token={WORKER_TOKEN}") as w:  # deprecated, one release
        w.send_json({"id": "h", "type": "hello", "payload": {"device": "voice-worker", "kind": "voice-worker"}})
        assert w.receive_json()["id"] in ("h", "")


def test_worker_socket_usage_and_append(client, project):
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect), client.websocket_connect(f"/api/p/{project}/ws?token=nope") as w:
        w.receive_json()  # a wrong token is refused like any other
    chat_id = client.post(f"/api/p/{project}/voice/token", json={"device": "pc"}).json()["chat_id"]
    with worker_ws(client, project) as w:
        w.send_json({"id": "h", "type": "hello", "payload": {"device": "voice-worker", "kind": "voice-worker"}})
        while w.receive_json().get("id") != "h":
            pass
        w.send_json({"id": "u", "type": "voice_usage", "payload": {"kind": "tts", "model": "x-ai/grok-voice-tts-1.0",
                                                                     "chat_id": chat_id, "chars": 120,
                                                                     "cost": 0.0018}})  # fmt: skip
        r = _reply(w, "u")
        assert (
            r["ok"] and r["result"]["cap_reached"] is None and r["result"]["totals"]["today"] == pytest.approx(0.0018)
        )
        w.send_json({"id": "a", "type": "voice_append", "payload": {
            "chat_id": chat_id, "call": {"id": "call_1", "mode": "realtime", "provider": "phonic", "started": "t"},
            "messages": [{"role": "user", "text": "hi there"}, {"role": "assistant", "text": "Hello!"}]}})  # fmt: skip
        r = _reply(w, "a")
        assert r["ok"] and r["result"]["stored"] == 2
    lines = (client.app.state.lh.s.data_dir / "costs.jsonl").read_text().splitlines()
    e = json.loads(lines[-1])
    assert e["kind"] == "voice_tts" and e["chars"] == 120 and e["chat"] == chat_id
    msgs = client.get(f"/api/p/{project}/chats/{chat_id}").json()["messages"]
    assert [(m["role"], m["text"], m["via"]) for m in msgs] == [
        ("user", "hi there", "realtime:phonic"),
        ("assistant", "Hello!", "realtime:phonic"),
    ]
    # a browser session can't write voice ledger lines
    with Device(client, project) as dev:
        dev.ws.send_json({"id": "u2", "type": "voice_usage", "payload": {"kind": "tts", "cost": 1}})
        assert _reply(dev.ws, "u2")["error"]["code"] == "forbidden"


def _reply(w, rid):
    while True:
        m = w.receive_json()
        if m.get("id") == rid and "ok" in m:
            return m


def test_voice_turn_fields_and_prompt(client, project):
    script = Script("The kernel is what maps to zero.")
    use_model(client, script)
    with Device(client, project) as dev:
        reply, events = dev.chat("what is a kernel", chat_id="c-voice",
                                 voice={"call": {"id": "call_9", "mode": "cascade", "provider": "openrouter"},
                                        "asr": {"provider": "deepgram/nova-3"}})  # fmt: skip
    assert reply["ok"]
    msg = done(events)
    assert msg["voice"] is True
    stored = client.get(f"/api/p/{project}/chats/c-voice").json()["messages"]
    assert stored[0]["voice"] is True and stored[0]["asr"] == {"provider": "deepgram/nova-3"}
    assert stored[0]["call"]["id"] == "call_9"
    info = script.seen[0][1]
    assert "Voice call" in (info.instructions or "")


def test_barge_in_stops_with_spoken_and_next_turn_sees_it(client, project):
    tutor = client.app.state.lh.tutor
    seen = []

    async def model(messages, info):
        seen.append(messages)
        if len(seen) == 1:
            for i in range(400):
                yield f"word{i} "
                await asyncio.sleep(0.01)
        else:
            yield "About the other theorem, then."

    tutor.model_override = FunctionModel(stream_function=model)
    with Device(client, project) as dev:
        dev.ws.send_json({"id": "a", "type": "chat_send", "payload": {"text": "explain theorem 3", "chat_id": "c-bi",
                                                                       "device": dev.name, "voice": True}})  # fmt: skip
        deltas = 0
        while deltas < 5:
            m = dev.ws.receive_json()
            if str(m.get("id", "")).startswith("srv_"):
                dev.answer(m)
            deltas += m.get("type") == "chat_delta"
        # the learner talks over the answer: interrupt + what they heard
        dev.ws.send_json({"id": "b", "type": "chat_send", "payload": {
            "text": "no, the other theorem", "chat_id": "c-bi", "device": dev.name, "voice": True,
            "interrupt": True, "spoken": "word0 word1"}})  # fmt: skip
        dones = []
        while len(dones) < 2:
            m = dev.ws.receive_json()
            if str(m.get("id", "")).startswith("srv_"):
                dev.answer(m)
            if m.get("type") == "chat_done":
                dones.append(m["payload"]["message"])
    assert dones[0]["stopped"] is True and dones[0]["spoken"] == "word0 word1"
    assert dones[1]["text"] == "About the other theorem, then." and not dones[1].get("stopped")
    replay = [p.content for m in seen[1] if isinstance(m, ModelResponse) for p in m.parts if isinstance(p, TextPart)]
    assert replay[-1] == "word0 word1 [the learner interrupted here]"


def test_cut_turn_marks_a_finished_answer_as_heard_in_part(client, project):
    use_model(client, Script("First answer, long and spoken.", "Second answer."))
    with Device(client, project) as dev:
        _, events = dev.chat("first", chat_id="c-cut", voice=True)
        first = done(events)
        # the answer was generated but still playing when the learner talked over it
        _, events = dev.chat("wait, other thing", chat_id="c-cut", voice=True, interrupt=True,
                             cut_turn=first["turn_id"], spoken="First answer")  # fmt: skip
    stored = client.get(f"/api/p/{project}/chats/c-cut").json()["messages"]
    a1 = next(m for m in stored if m["id"] == first["id"])
    assert a1["stopped"] is True and a1["spoken"] == "First answer"
    assert stored[-1]["text"] == "Second answer." and not stored[-1].get("stopped")
