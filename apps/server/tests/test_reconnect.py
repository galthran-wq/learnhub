"""Turns outlive the socket that started them (spec 11 §Reconnecting): an iPad app in the background loses its
WebSocket mid-turn. The turn runs on, a client that comes back gets what it missed (`chat_sync`), and client tools wait
a grace period for the device to return."""

import asyncio
import json
import logging
import threading
import time

from pydantic_ai.models.function import FunctionModel
from tutor_util import Device, Script, tool_returns, upload_book

from learnhub.util import RedactSecrets


class Gate:
    """A model whose answer stops halfway until the test opens the gate: "Hello " ... "world."."""

    def __init__(self, before: str = "Hello ", after: str = "world.", then=None):
        self.open = threading.Event()
        self.before, self.after = before, after
        self.calls = 0
        self.then = then  # a Script for the rest: its first step follows "Hello " in the same response

    async def __call__(self, messages, info):
        self.calls += 1
        if self.calls == 1:
            yield self.before
            while not self.open.is_set():
                await asyncio.sleep(0.02)
            if self.then is None:
                yield self.after
                return
        async for x in self.then(messages, info):  # the rest of the answer: the script's steps
            yield x


def gate_model(client, gate: Gate):
    client.app.state.lh.tutor.model_override = FunctionModel(stream_function=gate)


def start_turn(dev: Device, text: str = "hi", **extra) -> tuple[str, str]:
    """Send a message and read until the first delta: (chat_id, turn_id)."""
    dev.ws.send_json({"id": "send", "type": "chat_send", "payload": {"text": text, "quotes": [], "device": dev.name,
                                                                     **extra}})  # fmt: skip
    while True:
        m = dev.ws.receive_json()
        if str(m.get("id", "")).startswith("srv_"):
            dev.answer(m)
        elif m.get("type") == "chat_delta":
            return m["payload"]["chat_id"], m["payload"]["turn_id"]


def read_until_done(dev: Device, chat_id: str) -> list[dict]:
    events = []
    while True:
        m = dev.ws.receive_json()
        if str(m.get("id", "")).startswith("srv_"):
            dev.answer(m)
            continue
        if m.get("type", "").startswith("chat_") and m["payload"].get("chat_id") == chat_id:
            events.append(m)
            if m["type"] == "chat_done":
                return events


def request(dev: Device, type_: str, payload: dict) -> dict:
    dev.ws.send_json({"id": "q", "type": type_, "payload": payload})
    while True:
        m = dev.ws.receive_json()
        if m.get("id") == "q":
            assert m["ok"], m
            return m["result"]


def stored(client, project, chat_id, wait=5.0) -> list[dict]:
    """The chat's messages once its turn is saved (an assistant message is there)."""
    end = time.time() + wait
    while time.time() < end:
        r = client.get(f"/api/p/{project}/chats/{chat_id}")
        if r.status_code == 200 and any(m["role"] == "assistant" for m in r.json()["messages"]):
            return r.json()["messages"]
        time.sleep(0.05)
    raise AssertionError("the turn was never saved")


def running(client, project) -> dict:
    return client.app.state.lh.tutor.running


def test_turn_survives_the_socket_that_started_it(client, project):
    gate = Gate()
    gate_model(client, gate)
    with Device(client, project, name="ipad") as dev:
        chat_id, turn_id = start_turn(dev)
    # the socket is gone (the app went to the background); the turn is still running
    time.sleep(0.2)
    assert (project, chat_id) in running(client, project)
    gate.open.set()
    msgs = stored(client, project, chat_id)
    assert msgs[-1]["role"] == "assistant" and msgs[-1]["text"] == "Hello world."
    assert not msgs[-1].get("stopped") and not msgs[-1].get("error")


def test_replay_mid_turn_then_live(client, project):
    gate = Gate()
    gate_model(client, gate)
    with Device(client, project, name="ipad") as dev:
        chat_id, turn_id = start_turn(dev)
    with Device(client, project, name="ipad") as back:  # the app is back: a new socket
        r = request(back, "chat_sync", {"chat_id": chat_id})
        assert r["running"]["turn_id"] == turn_id
        events = r["running"]["events"]
        assert [e["type"] for e in events] == ["chat_delta"] and events[0]["payload"]["text"] == "Hello "
        seen = events[0]["payload"]["seq"]
        # what it already has isn't sent again
        again = request(back, "chat_sync", {"chat_id": chat_id, "turn_id": turn_id, "since": seen})
        assert again["running"]["events"] == []
        gate.open.set()
        live = read_until_done(back, chat_id)
    deltas = [e["payload"] for e in live if e["type"] == "chat_delta"]
    assert all(d["seq"] > seen for d in deltas)
    text = events[0]["payload"]["text"] + "".join(d["text"] for d in deltas)
    final = next(e for e in live if e["type"] == "chat_done")["payload"]["message"]
    assert text == final["text"] == "Hello world."  # every piece exactly once


def test_replay_after_the_turn_ended(client, project):
    gate = Gate()
    gate_model(client, gate)
    with Device(client, project, name="ipad") as dev:
        chat_id, turn_id = start_turn(dev)
    gate.open.set()
    msgs = stored(client, project, chat_id)
    for _ in range(100):
        if (project, chat_id) not in running(client, project):
            break
        time.sleep(0.05)
    with Device(client, project, name="ipad") as back:
        r = request(back, "chat_sync", {"chat_id": chat_id, "turn_id": turn_id, "since": 1})
    assert r == {"chat_id": chat_id, "running": None}  # the client reloads the chat file: the answer is there
    assert msgs[-1]["turn_id"] == turn_id and msgs[-1]["text"] == "Hello world."


def test_client_tool_waits_for_the_device_to_return(client, project):
    upload_book(client, project)
    client.app.state.lh.s.tutor_device_grace = 10.0
    then = Script(
        [("navigate", {"source": "book", "page": 2})],
        lambda m, i: "nav: " + json.dumps(tool_returns(m)["navigate"][0]),
    )
    gate = Gate(then=then)
    gate_model(client, gate)
    with Device(client, project, name="ipad") as dev:
        chat_id, _ = start_turn(dev)
    gate.open.set()  # the model goes on and calls navigate while the iPad is away
    time.sleep(0.6)
    with Device(client, project, name="ipad") as back:
        events = read_until_done(back, chat_id)
    assert [r["type"] for r in back.requests] == ["navigate"]
    assert back.requests[0]["payload"]["page"] == 2
    final = next(e for e in events if e["type"] == "chat_done")["payload"]["message"]
    assert '"ok": true' in final["text"]


def test_client_tool_gives_up_when_the_device_stays_away(client, project):
    upload_book(client, project)
    client.app.state.lh.s.tutor_device_grace = 0.5
    then = Script(
        [("navigate", {"source": "book", "page": 2})],
        [
            (
                "annotate",
                {"source": "book", "items": [{"kind": "underline", "span": {"page": 2, "quote": "never terminates"}}]},
            )
        ],
        [("highlight", {"source": "book", "page": 2, "quote": "Every call must move towards the base case"})],
        "Here it is in text.",
    )
    gate = Gate(then=then)
    gate_model(client, gate)
    with Device(client, project, name="ipad") as dev:
        chat_id, _ = start_turn(dev)
    t0 = time.time()
    gate.open.set()
    msgs = stored(client, project, chat_id, wait=10)
    took = time.time() - t0
    nav = tool_returns(then.seen[1][0])["navigate"][0]
    assert nav["code"] == "device_away" and "not visible right now" in nav["error"]
    ann = tool_returns(then.seen[2][0])["annotate"][0]
    assert ann.get("code") == "device_away", ann  # no second wait in the same turn
    hl = tool_returns(then.seen[3][0])["highlight"][0]
    assert hl["ok"] and "saved" in hl["note"]  # written by the server: it shows when the reader opens
    assert took < 5
    assert msgs[-1]["text"].endswith("Here it is in text.") and not msgs[-1].get("error")


def test_access_log_redacts_tokens():
    rec = logging.LogRecord("uvicorn.error", logging.INFO, "", 0, '%s - "WebSocket %s" [accepted]',
                            ("1.2.3.4:5", "/api/p/x/ws?token=abcdef0123&x=1"), None)  # fmt: skip
    RedactSecrets().filter(rec)
    line = rec.getMessage()
    assert "abcdef0123" not in line and "token=[redacted]&x=1" in line
