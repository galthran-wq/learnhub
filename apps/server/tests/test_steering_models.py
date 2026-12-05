"""Steering a running turn and the per-chat tutor model (contract 11 §Steering, §Models), with FunctionModel."""

import asyncio
import json

from pydantic_ai.messages import ModelRequest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from tutor_util import Device, Script, done, user_texts

OPENROUTER = ["moonshotai/kimi-k3.1-pro", "deepseek/deepseek-v4.1-flash", "x-ai/grok-4.7", "qwen/qwen3.8-max-0902"]
DEFAULTS = [*OPENROUTER, "venice:claude-opus-5-5", "venice:claude-sonnet-5-5"]


def send(dev, rid, text, chat_id, **extra):
    dev.ws.send_json({"id": rid, "type": "chat_send",
                      "payload": {"text": text, "chat_id": chat_id, "device": dev.name, **extra}})  # fmt: skip


def pump(dev, on_event, until_done=1, want=()):
    """Read the socket: answer client tools, collect replies and chat events (calling `on_event` for each) until
    `until_done` chat_done events and every reply id in `want` have arrived."""
    events, replies, dones = [], {}, 0
    while dones < until_done or any(w not in replies for w in want):
        m = dev.ws.receive_json()
        if "ok" in m and m.get("id") and not str(m["id"]).startswith("srv_"):
            replies[m["id"]] = m
        elif str(m.get("id", "")).startswith("srv_"):
            dev.answer(m)
        elif m.get("type", "").startswith("chat_"):
            events.append(m)
            dones += m["type"] == "chat_done"
            on_event(m, events)
    return events, replies


def waiting_steer(tutor):
    async def wait():
        for _ in range(500):
            if any(r.steering.inbox for r in tutor.running.values()):
                return
            await asyncio.sleep(0.01)
        raise AssertionError("no steer arrived")

    return wait


def test_steer_is_read_at_the_next_step_and_stored_in_order(client, project):
    tutor = client.app.state.lh.tutor
    wait = waiting_steer(tutor)
    seen = []

    async def model(messages, info):
        seen.append(messages)
        if len(seen) == 1:
            yield "Recursion is a function calling itself. "
            await wait()  # the learner steers while the tutor is still at it
            yield {0: DeltaToolCall(name="list_sources", json_args="{}", tool_call_id="call_1")}
        elif len(seen) == 2:
            yield f"Compared with a loop: {'iterative loop' in user_texts(messages)[-1]}."
            yield {0: DeltaToolCall(name="list_sources", json_args="{}", tool_call_id="call_2")}
        else:
            yield "Done."

    tutor.model_override = FunctionModel(stream_function=model)
    with Device(client, project) as dev:
        send(dev, "a", "Explain recursion", "c-steer")
        sent = []

        def on_event(m, events):
            if m["type"] == "chat_delta" and not sent:
                send(dev, "b", "Actually, compare it with an iterative loop", "c-steer", msg_id="u_steer1")
                sent.append(1)

        events, replies = pump(dev, on_event, want=("a", "b"))
    turn_id = replies["a"]["result"]["turn_id"]
    # the second chat_send steered the running turn instead of getting `busy`
    assert replies["b"]["ok"] and replies["b"]["result"] == {"chat_id": "c-steer", "turn_id": turn_id,
                                                             "steer": "u_steer1"}  # fmt: skip
    types = [e["type"] for e in events]
    steer_ev = events[types.index("chat_steer")]["payload"]
    assert steer_ev["turn_id"] == turn_id and steer_ev["message"]["id"] == "u_steer1"
    assert steer_ev["message"]["steer"] is True and steer_ev["message"]["role"] == "user"
    # the model saw it at its next request, in the same request as the tool result, right after it
    assert len(seen) == 3
    last = seen[1][-1]
    assert isinstance(last, ModelRequest)
    assert [type(p).__name__ for p in last.parts] == ["ToolReturnPart", "UserPromptPart"]
    assert "while you were answering" in user_texts(seen[1])[-1]
    msg = done(events)
    assert msg["text"] == "Compared with a loop: True.\n\nDone." and "steers_unused" not in events[-1]["payload"]
    # stored in the order it happened: the turn is split where the steer came in
    stored = client.get(f"/api/p/{project}/chats/c-steer").json()["messages"]
    assert [(m["role"], m.get("steer", False)) for m in stored] == [
        ("user", False), ("assistant", False), ("user", True), ("assistant", False)]  # fmt: skip
    assert stored[1]["text"] == "Recursion is a function calling itself."
    assert [t["name"] for t in stored[1]["tools"]] == ["list_sources"]
    assert stored[2]["text"] == "Actually, compare it with an iterative loop" and stored[2]["turn_id"] == turn_id
    assert stored[3]["text"] == "Compared with a loop: True.\n\nDone." and stored[3]["id"] == msg["id"]
    # tool calls sit where they happened in their own assistant message (offsets count from the steer)
    assert [(t["name"], t["offset"]) for t in stored[3]["tools"]] == [
        ("list_sources", len("Compared with a loop: True."))
    ]
    assert stored[1]["tools"][0]["offset"] >= len(stored[1]["text"])  # after the text
    assert all(m["turn_id"] == turn_id for m in stored)
    # the next turn's history has the steer as the learner's message
    script = Script(lambda m, i: " | ".join(user_texts(m)))
    tutor.model_override = script.model()
    with Device(client, project) as dev:
        _, events = dev.chat("And now?", chat_id="c-steer")
    assert done(events)["text"].startswith("Explain recursion | Actually, compare it with an iterative loop | ")


def test_stop_still_works_and_unread_steers_come_back(client, project):
    tutor = client.app.state.lh.tutor
    wait = waiting_steer(tutor)
    seen = []

    async def model(messages, info):
        seen.append(messages)
        if len(seen) == 1:
            yield "First. "
            await wait()
            yield {0: DeltaToolCall(name="list_sources", json_args="{}", tool_call_id="call_1")}
        else:
            for i in range(300):
                yield f"word{i} "
                await asyncio.sleep(0.02)

    tutor.model_override = FunctionModel(stream_function=model)
    with Device(client, project) as dev:
        send(dev, "a", "Talk", "c-stop")
        state = {"deltas_after": 0, "b": False, "c": False}

        def on_event(m, events):
            if m["type"] == "chat_delta" and not state["b"]:
                send(dev, "b", "shorter please", "c-stop")
                state["b"] = True
            elif m["type"] == "chat_steer":
                state["taken"] = True
            elif m["type"] == "chat_delta" and state.get("taken"):
                state["deltas_after"] += 1
                if state["deltas_after"] == 2 and not state["c"]:
                    send(dev, "c", "one more thing", "c-stop", msg_id="u_late")  # never read: the turn is stopped
                    state["c"] = True
                if state["deltas_after"] == 5:
                    p = m["payload"]
                    dev.ws.send_json({"id": "stop", "type": "chat_stop",
                                      "payload": {"chat_id": p["chat_id"], "turn_id": p["turn_id"]}})  # fmt: skip

        events, replies = pump(dev, on_event, want=("a", "b", "c", "stop"))
    assert replies["stop"]["result"] == {"stopped": True}
    assert replies["c"]["result"]["steer"] == "u_late"
    msg = done(events)
    assert msg["stopped"] is True and msg["text"].startswith("word0 word1") and len(msg["text"].split()) < 100
    assert events[-1]["payload"]["steers_unused"] == [{"id": "u_late", "text": "one more thing"}]
    stored = client.get(f"/api/p/{project}/chats/c-stop").json()["messages"]
    assert [m["text"].split()[0] for m in stored] == ["Talk", "First.", "shorter", "word0"]
    assert stored[-1]["stopped"] is True and not any(m["id"] == "u_late" for m in stored)
    assert "c-stop" not in {cid for _, cid in tutor.running}


def test_steer_after_the_last_request_is_handed_back(client, project):
    tutor = client.app.state.lh.tutor
    wait = waiting_steer(tutor)

    async def model(messages, info):
        yield "Short answer, "
        await wait()  # arrives during the final response: no request is left to read it
        yield "done."

    tutor.model_override = FunctionModel(stream_function=model)
    with Device(client, project) as dev:
        send(dev, "a", "Quick one", "c-late")
        sent = []

        def on_event(m, events):
            if m["type"] == "chat_delta" and not sent:
                send(dev, "b", "and an example", "c-late", msg_id="u_b")
                sent.append(1)

        events, replies = pump(dev, on_event, want=("a", "b"))
        assert replies["b"]["result"]["steer"] == "u_b"
        assert events[-1]["payload"]["steers_unused"] == [{"id": "u_b", "text": "and an example"}]
        assert done(events)["text"] == "Short answer, done." and not any(e["type"] == "chat_steer" for e in events)
        # the client sends it as a turn of its own, which now just works
        tutor.model_override = Script("Here is an example.").model()
        reply, events = dev.chat("and an example", chat_id="c-late")
    assert reply["ok"] and "steer" not in reply["result"] and done(events)["text"] == "Here is an example."
    stored = client.get(f"/api/p/{project}/chats/c-late").json()["messages"]
    assert [m["role"] for m in stored] == ["user", "assistant", "user", "assistant"]


# ------------------------------------------------------------------------------------------------ models
def test_model_list_is_the_configured_one_without_403_providers(settings):
    from learnhub.tutor.models import allowed_ids

    assert settings.tutor_model == "moonshotai/kimi-k3.1-pro"
    assert allowed_ids(settings) == DEFAULTS
    s = settings.model_copy(update={
        "tutor_model": "openai/gpt-6",
        "tutor_models": "anthropic/claude-sonnet-5.5, x-ai/grok-4.7,openai/gpt-6,Google/gemini-3-pro,"
                        "qwen/qwen3.8-max-0902,x-ai/grok-4.7,",
    })  # fmt: skip
    assert allowed_ids(s) == ["x-ai/grok-4.7", "qwen/qwen3.8-max-0902"]
    s = settings.model_copy(update={"tutor_model": "z-ai/glm-6", "tutor_models": "x-ai/grok-4.7"})
    assert allowed_ids(s) == ["z-ai/glm-6", "x-ai/grok-4.7"]


def test_api_tutor_lists_models_with_names_and_prices(client):
    st = client.app.state.lh
    cache = st.s.data_dir / "openrouter-models.json"
    cache.write_text(json.dumps({"fetched_at": 0, "data": [
        {"id": "moonshotai/kimi-k3.1-pro", "name": "MoonshotAI: Kimi K3.1 Pro",
         "pricing": {"prompt": "0.000000253", "completion": "0.0000088"},
         "architecture": {"input_modalities": ["text", "image"]}, "supported_parameters": ["tools", "reasoning"]},
        {"id": "x-ai/grok-4.7", "name": "SpaceXSI: Grok 4.7", "pricing": {"prompt": "0.000002", "completion": "0.000006"},
         "architecture": {"input_modalities": ["text"]}, "supported_parameters": ["max_tokens"]},
        {"id": "anthropic/claude-sonnet-5.5", "name": "Anthropic: Claude Sonnet 5.5"},
    ]}))  # fmt: skip
    st.tutor.models.catalog = None
    t = client.get("/api/tutor").json()
    assert [m["id"] for m in t["models"]] == DEFAULTS
    assert t["model"] == "moonshotai/kimi-k3.1-pro"
    assert t["models"][0] == {"id": "moonshotai/kimi-k3.1-pro", "name": "Kimi K3.1 Pro", "provider": "OpenRouter",
                              "price_in": 0.253,
                              "price_out": 8.8, "vision": True, "tools": True}  # fmt: skip
    assert t["models"][2] == {"id": "x-ai/grok-4.7", "name": "Grok 4.7", "provider": "OpenRouter",
                              "price_in": 2.0, "price_out": 6.0,
                              "vision": False, "tools": False}  # fmt: skip
    # not in the catalog: the bare id, prices unknown
    assert t["models"][1] == {"id": "deepseek/deepseek-v4.1-flash", "name": "deepseek/deepseek-v4.1-flash",
                              "provider": "OpenRouter", "price_in": None, "price_out": None, "vision": None, "tools": None}  # fmt: skip
    assert st.tutor.models.prices("x-ai/grok-4.7") == (2.0, 6.0)
    assert st.tutor.models.prices("deepseek/deepseek-v4.1-flash") == (st.s.tutor_price_input, st.s.tutor_price_output)


def test_per_chat_model(client, project):
    tutor = client.app.state.lh.tutor
    for mid in DEFAULTS:
        tutor.model_overrides[mid] = Script(f"from {mid}").model()
    # a new chat started with a model runs on it, and new chats default to the last pick
    c = client.post(f"/api/p/{project}/chats", json={"model": "x-ai/grok-4.7"}).json()
    assert c["model"] == "x-ai/grok-4.7"
    assert client.get("/api/tutor").json()["model"] == "x-ai/grok-4.7"
    with Device(client, project) as dev:
        _, events = dev.chat("hi", chat_id=c["id"])
        assert done(events)["text"] == "from x-ai/grok-4.7" and done(events)["model"] == "x-ai/grok-4.7"
        # the picker changes the chat's model; a 403 provider or an unknown model is refused
        assert client.patch(f"/api/p/{project}/chats/{c['id']}", json={"model": "anthropic/claude-sonnet-5.5"}
                            ).status_code == 400  # fmt: skip
        assert client.patch(f"/api/p/{project}/chats/nope", json={"model": DEFAULTS[1]}).status_code == 404
        r = client.patch(f"/api/p/{project}/chats/{c['id']}", json={"model": "deepseek/deepseek-v4.1-flash"})
        assert r.status_code == 200 and r.json()["model"] == "deepseek/deepseek-v4.1-flash"
        _, events = dev.chat("again", chat_id=c["id"])
        assert done(events)["text"] == "from deepseek/deepseek-v4.1-flash"
        # a chat the client starts by id takes the model it sends
        _, events = dev.chat("hello", chat_id="c-new", model="qwen/qwen3.8-max-0902")
        assert done(events)["text"] == "from qwen/qwen3.8-max-0902"
    raw = client.get(f"/api/p/{project}/file/chats/{c['id']}.jsonl").text.splitlines()
    assert json.loads(raw[0])["model"] == "deepseek/deepseek-v4.1-flash"
    assert client.get(f"/api/p/{project}/chats/c-new").json()["model"] == "qwen/qwen3.8-max-0902"
    assert client.get("/api/tutor").json()["model"] == "qwen/qwen3.8-max-0902"
    assert client.post(f"/api/p/{project}/chats", json={}).json()["model"] == "qwen/qwen3.8-max-0902"
    # the ledger records each turn's model
    lines = [json.loads(x) for x in (client.app.state.lh.s.data_dir / "costs.jsonl").read_text().splitlines()]
    assert [x["model"] for x in lines] == ["x-ai/grok-4.7", "deepseek/deepseek-v4.1-flash", "qwen/qwen3.8-max-0902"]


def test_default_model_set_in_settings(client, project):
    # unset: new chats start on the last pick; set: on that model, whatever is picked in a chat
    assert client.get("/api/settings").json()["tutor"] == {"default_model": None}
    assert client.get("/api/tutor").json()["default_model"] is None
    r = client.put("/api/settings/tutor", json={"default_model": "venice:claude-opus-5-5"})
    assert r.status_code == 200 and r.json()["tutor"] == {"default_model": "venice:claude-opus-5-5"}
    t = client.get("/api/tutor").json()
    assert t["model"] == t["default_model"] == "venice:claude-opus-5-5"
    c = client.post(f"/api/p/{project}/chats", json={"model": "x-ai/grok-4.7"}).json()
    assert c["model"] == "x-ai/grok-4.7"  # a chat asked for with a model gets it
    assert client.post(f"/api/p/{project}/chats", json={}).json()["model"] == "venice:claude-opus-5-5"
    assert client.put("/api/settings/tutor", json={"default_model": "anthropic/claude-opus-5.5"}).status_code == 400
    assert client.put("/api/settings/tutor", json={"nope": 1}).status_code == 400
    # reset: the last pick again
    assert client.put("/api/settings/tutor", json={"default_model": None}).json()["tutor"] == {"default_model": None}
    assert client.get("/api/tutor").json()["model"] == "x-ai/grok-4.7"
