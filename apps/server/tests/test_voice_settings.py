"""Voice rework: the learner's voice settings (usersettings.py), the transcript event, sentence-gated visual tools."""

import json
import re

import pytest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from test_voice import SECRET, WORKER_TOKEN, _reply, jwt_claims, worker_ws
from tutor_util import Device, Script, upload_book, use_model

TEXT = "Recursion is a function calling itself. Look here."


def text_then_tool(client, text, name, args, after):
    """The model: text and a tool call in one response, then `after`."""
    calls = []

    async def fn(messages, info):
        calls.append(1)
        if len(calls) == 1:
            for w in re.findall(r"\S+\s*", text):
                yield w
            yield {0: DeltaToolCall(name=name, json_args=json.dumps(args), tool_call_id="call_gate1")}
        else:
            yield after

    client.app.state.lh.tutor.model_override = FunctionModel(stream_function=fn)


@pytest.fixture
def settings(settings, tmp_path):
    cfg = tmp_path / "voice.yaml"
    cfg.write_text("mode: realtime\ncascade:\n  stt: elevenlabs:scribe_v2_realtime\n  tts: elevenlabs:eleven_flash_v2_5:"
                   "VOICE1\n  speed: 1.05\n  language: en\n  tutor_model: moonshotai/kimi-k3.1-pro\n"
                   "realtime:\n  provider: phonic\n")  # fmt: skip
    return settings.model_copy(update={"livekit_url": "wss://lk.example", "livekit_api_key": "lhkey",
                                       "livekit_api_secret": SECRET, "voice_worker_token": WORKER_TOKEN,
                                       "voice_config": cfg, "voice_gate_max_hold": 0.6})  # fmt: skip


def test_settings_roundtrip_validation_and_call_metadata(client, project):
    r = client.get("/api/settings").json()
    assert r["voice"] == {"mode": None, "voice_id": None, "speed": None, "language": None, "tutor_model": None}
    assert r["voice_defaults"] == {"mode": "realtime", "voice_id": "VOICE1", "speed": 1.05, "language": "en",
                                   "tutor_model": "moonshotai/kimi-k3.1-pro"}  # fmt: skip
    assert {m["id"] for m in r["voice_options"]["modes"]} == {"cascade", "realtime"}
    model = client.app.state.lh.tutor.models.list()[0]["id"]
    want = {"mode": "cascade", "voice_id": "abcDEF123", "speed": 1.1, "language": "de", "tutor_model": model}
    ok = client.put("/api/settings/voice", json=want)
    assert ok.status_code == 200, ok.text
    assert ok.json()["voice"] == want
    for bad in ({"speed": 3}, {"speed": True}, {"mode": "loud"}, {"language": "xx"}, {"tutor_model": "openai/gpt-9"},
                {"voice_id": "../x"}, {"color": "red"}):  # fmt: skip
        assert client.put("/api/settings/voice", json=bad).status_code == 400, bad
    # stored server-side (the data dir) and applied from the next call: the status and the worker's job metadata
    saved = json.loads((client.app.state.lh.s.data_dir / "settings.json").read_text())
    assert saved["voice"] == want
    assert client.get("/api/voice").json()["mode"] == "cascade"
    out = client.post(f"/api/p/{project}/voice/token", json={"device": "pc"}).json()
    assert out["mode"] == "cascade"
    meta = json.loads(jwt_claims(out["token"])["roomConfig"]["agents"][0]["metadata"])
    assert meta["voice"] == want
    # null resets a field to the default
    r = client.put("/api/settings/voice", json={"mode": None, "speed": None}).json()
    assert r["voice"]["mode"] is None and r["voice"]["speed"] is None and r["voice"]["language"] == "de"
    assert client.get("/api/voice").json()["mode"] == "realtime"


def test_settings_need_a_session(anon):
    assert anon.get("/api/settings").status_code == 401
    assert anon.put("/api/settings/voice", json={"speed": 1}).status_code == 401


def test_voices_need_a_key(client):
    assert client.get("/api/voice/voices").status_code == 503


def test_voice_transcript_event_comes_before_the_answer(client, project):
    use_model(client, Script("Short answer."))
    with Device(client, project) as dev:
        _, events = dev.chat("what is a kernel", chat_id="c-tr", voice=True)
    types = [e["type"] for e in events]
    assert "chat_user" in types and types.index("chat_user") < types.index("chat_done")
    m = next(e for e in events if e["type"] == "chat_user")["payload"]["message"]
    assert m["text"] == "what is a kernel" and m["voice"] is True and m["role"] == "user"
    # a typed message gets no such event (the panel that sent it shows it already)
    use_model(client, Script("Typed answer."))
    with Device(client, project) as dev:
        _, events = dev.chat("typed", chat_id="c-tr2")
    assert "chat_user" not in [e["type"] for e in events]


def _gate_turn(client, project, chat_id, voice=True, on_tool=None):
    upload_book(client, project)
    text_then_tool(client, TEXT, "navigate", {"source": "book", "page": 2}, "That's the base case.")
    events = []
    with Device(client, project) as dev:
        payload = {"text": "show me", "chat_id": chat_id, "device": dev.name, **({"voice": True} if voice else {})}
        dev.ws.send_json({"id": "s", "type": "chat_send", "payload": payload})
        while True:
            m = dev.ws.receive_json()
            if str(m.get("id", "")).startswith("srv_"):
                events.append({"type": "client:" + m["type"], "payload": m["payload"]})
                dev.answer(m)
                continue
            if m.get("type"):
                events.append(m)
                p = m["payload"]
                if m["type"] == "chat_tool" and p["status"] == "started" and on_tool:
                    on_tool(p)
                if m["type"] == "chat_done":
                    return events


def test_visual_tool_waits_for_its_sentence_then_is_forced(client, project):
    with worker_ws(client, project) as w:  # a live call whose speech never reports progress
        w.send_json({"id": "h", "type": "hello", "payload": {"device": "voice-worker", "kind": "voice-worker"}})
        _reply(w, "h")
        events = _gate_turn(client, project, "c-g1")
    assert any(e["type"] == "chat_tool" for e in events), events
    tool = next(e["payload"] for e in events if e["type"] == "chat_tool" and e["payload"]["status"] == "started")
    gate = next(e["payload"] for e in events if e["type"] == "voice_gate")
    assert tool["at"] == len(TEXT) and gate["need"] == len(TEXT) and gate["name"] == "navigate"
    # no speech reported it: held for the maximum, then applied anyway (the worker drops speech it skipped)
    assert gate["forced"] is True and 0.5 <= gate["waited"] < 2
    order = [e["type"] for e in events]
    assert order.index("voice_gate") < order.index("client:navigate")


def test_gate_does_not_hold_after_the_call_ended(client, project):
    # no voice worker on the socket: the call is over (hang-up, or the app went to the background), nothing is spoken
    events = _gate_turn(client, project, "c-g0")
    gate = next(e["payload"] for e in events if e["type"] == "voice_gate")
    assert gate["forced"] is True and gate["waited"] < 0.3
    assert any(e["type"] == "chat_done" for e in events)


def test_visual_tool_is_released_by_the_playhead(client, project):
    client.app.state.lh.s.voice_gate_max_hold = 5.0
    with worker_ws(client, project) as w:
        w.send_json({"id": "h", "type": "hello", "payload": {"device": "voice-worker", "kind": "voice-worker"}})
        _reply(w, "h")

        def on_tool(p):  # the worker: the sentence before the call has started playing
            w.send_json({"id": "p", "type": "voice_playhead",
                         "payload": {"chat_id": "c-g2", "turn_id": p["turn_id"], "heard": p["at"]}})  # fmt: skip

        events = _gate_turn(client, project, "c-g2", on_tool=on_tool)
    gate = next(e["payload"] for e in events if e["type"] == "voice_gate")
    assert gate["forced"] is False and gate["waited"] < 2


def test_typed_turns_are_not_gated(client, project):
    events = _gate_turn(client, project, "c-g3", voice=False)
    assert "voice_gate" not in [e["type"] for e in events]
    assert "at" not in next(e["payload"] for e in events if e["type"] == "chat_tool")


def test_playhead_is_worker_only(client, project):
    with Device(client, project) as dev:
        dev.ws.send_json({"id": "p", "type": "voice_playhead", "payload": {"chat_id": "c", "turn_id": "t", "heard": 1}})
        assert _reply(dev.ws, "p")["error"]["code"] == "forbidden"
