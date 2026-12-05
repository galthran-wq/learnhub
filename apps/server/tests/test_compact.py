"""Context compaction (contract 11 §Compaction): `/compact` and the automatic one are one mechanism (compact.py)."""

import json

from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel
from tutor_util import Device, Script, done, use_model, user_texts

from learnhub.tutor import chats as chatmod
from learnhub.tutor.compact import window


class Summarizer:
    """The memory model in tests: answers compaction runs with a numbered summary, chat titles with a title."""

    def __init__(self):
        self.prompts: list[str] = []

    def __call__(self, messages, info):
        if "You compact" not in (info.instructions or ""):
            return ModelResponse(parts=[TextPart(content="A title")])
        self.prompts.append(user_texts(messages)[-1])
        return ModelResponse(parts=[TextPart(content=f"## Covered\n- summary {len(self.prompts)}")])


def compact_request(dev, chat_id, instructions=None) -> tuple[dict, list[dict]]:
    """Send chat_compact; return the reply and the chat_* events up to the final chat_compact (done or error)."""
    payload = {"chat_id": chat_id, **({"instructions": instructions} if instructions else {})}
    dev.ws.send_json({"id": "cmp", "type": "chat_compact", "payload": payload})
    reply, events = None, []
    while True:
        m = dev.ws.receive_json()
        if m.get("id") == "cmp" and "ok" in m:
            reply = m
            if not m["ok"]:
                return reply, events
            continue
        if str(m.get("id", "")).startswith("srv_"):
            dev.answer(m)
            continue
        if m.get("type", "").startswith("chat_"):
            events.append(m)
            if m["type"] == "chat_compact" and m["payload"]["status"] in ("done", "error") and reply is not None:
                return reply, events


def stored(client, project, chat_id) -> list[dict]:
    return [json.loads(x) for x in client.get(f"/api/p/{project}/file/chats/{chat_id}.jsonl").text.splitlines()]


def ledger(st) -> list[dict]:
    return [json.loads(x) for x in (st.s.data_dir / "costs.jsonl").read_text().splitlines()]


def test_compact_writes_summary_and_later_turns_replay_summary_plus_tail(client, project):
    st = client.app.state.lh
    summ = Summarizer()
    st.tutor.memory_model_override = FunctionModel(summ)
    script = Script("Recursion is a function calling itself.", "Exercise: print_n(s, n).", "Sure.")
    use_model(client, script)
    with Device(client, project) as dev:
        reply, _ = dev.chat("What is recursion?")
        chat_id = reply["result"]["chat_id"]
        dev.chat("Give me an exercise", chat_id=chat_id)
        reply, events = compact_request(dev, chat_id, "keep the exercise details")
        assert reply["ok"] and reply["result"] == {"chat_id": chat_id, "status": "started"}
        statuses = [e["payload"]["status"] for e in events if e["type"] == "chat_compact"]
        assert statuses == ["running", "done"]
        comp = events[-1]["payload"]["compaction"]
        assert comp["kind"] == "manual" and comp["text"] == "## Covered\n- summary 1"
        assert comp["instructions"] == "keep the exercise details"
        assert comp["tokens_before"] > 0 and comp["tokens_after"] > 0
        # the summary model got the transcript and the learner's instructions
        assert "What is recursion?" in summ.prompts[0] and "print_n" in summ.prompts[0]
        assert "keep the exercise details" in summ.prompts[0]

        # the next turn: the summary, then only what came after it
        _, events = dev.chat("And the base case?", chat_id=chat_id)
        assert done(events)["text"] == "Sure."
        texts = user_texts(script.seen[-1][0])
        assert texts[0].startswith("Summary of the earlier conversation:\n## Covered\n- summary 1")
        assert not any("What is recursion?" in t or "Give me an exercise" in t for t in texts)
        assert "And the base case?" in texts[-1]

        # nothing new since: a second /compact right after is refused... until there is something new
        reply, _ = compact_request(dev, chat_id)
        assert reply["ok"]  # the new exchange is there to compact
        reply, _ = compact_request(dev, chat_id)
        assert not reply["ok"] and reply["error"]["code"] == "nothing_to_compact"

    # the full history stays in the file; the summary is an entry after the messages it covers
    lines = stored(client, project, chat_id)
    msgs = [x for x in lines if x.get("type") == "message"]
    assert [m["role"] for m in msgs] == ["user", "assistant"] * 3
    sums = [x for x in lines if x.get("type") == "summary"]
    assert len(sums) == 2 and sums[0]["upto"] == msgs[3]["id"] and sums[1]["upto"] == msgs[5]["id"]
    assert sums[0]["model"] == st.s.tutor_memory_model
    # the second summary folds the first one in
    assert "summary 1" in summ.prompts[1] and "And the base case?" in summ.prompts[1]
    assert "What is recursion?" not in summ.prompts[1]
    # clients get the dividers
    got = client.get(f"/api/p/{project}/chats/{chat_id}").json()
    assert [c["upto"] for c in got["compactions"]] == [msgs[3]["id"], msgs[5]["id"]]
    assert "model" not in got["compactions"][0]
    # one ledger line per compaction
    kinds = [x for x in ledger(st) if x["kind"] == "compact"]
    assert len(kinds) == 2 and kinds[0]["chat"] == chat_id and kinds[0]["compact"] == "manual"
    # the commit says what happened
    commits = client.get(f"/api/p/{project}/history").json()["commits"]
    assert any(c["message"].startswith("ai: compact chat") for c in commits)


def test_compact_while_a_turn_runs_waits_for_it(client, project):
    import asyncio

    st = client.app.state.lh
    summ = Summarizer()
    st.tutor.memory_model_override = FunctionModel(summ)
    slow_on = {"v": False}

    async def stream(messages, info):
        if not slow_on["v"]:
            yield "Short answer."
            return
        for i in range(40):
            yield f"word{i} "
            await asyncio.sleep(0.02)

    st.tutor.model_override = FunctionModel(stream_function=stream)
    with Device(client, project) as dev:
        reply, _ = dev.chat("hi")
        chat_id = reply["result"]["chat_id"]
        slow_on["v"] = True
        dev.ws.send_json({"id": "send", "type": "chat_send",
                          "payload": {"chat_id": chat_id, "text": "talk a lot", "quotes": [], "device": "pc"}})  # fmt: skip
        while True:  # wait until the turn streams
            m = dev.ws.receive_json()
            if str(m.get("id", "")).startswith("srv_"):
                dev.answer(m)
            elif m.get("type") == "chat_delta":
                break
        reply, events = compact_request(dev, chat_id)
    assert reply["result"]["status"] == "queued"
    order = [e["type"] + (":" + e["payload"]["status"] if e["type"] == "chat_compact" else "") for e in events]
    order = [o for o in order if o != "chat_delta"]
    assert order.index("chat_done") < order.index("chat_compact:running") < order.index("chat_compact:done")
    assert order[0] == "chat_compact:queued"
    # it covers the turn that was running
    msgs = [x for x in stored(client, project, chat_id) if x.get("type") == "message"]
    summary = [x for x in stored(client, project, chat_id) if x.get("type") == "summary"][-1]
    assert summary["upto"] == msgs[-1]["id"] and msgs[-1]["text"].startswith("word0")
    assert "talk a lot" in summ.prompts[0]


def test_auto_compaction_uses_the_same_mechanism(client, project):
    st = client.app.state.lh
    st.s.tutor_history_messages = 4
    summ = Summarizer()
    st.tutor.memory_model_override = FunctionModel(summ)
    script = Script("one", "two", "three", "four")
    use_model(client, script)
    with Device(client, project) as dev:
        reply, _ = dev.chat("q1")
        chat_id = reply["result"]["chat_id"]
        dev.chat("q2", chat_id=chat_id)
        dev.chat("q3", chat_id=chat_id)  # 6 messages > 4: everything but the last 2 is summarized
        m = dev.ws.receive_json()
        while m.get("type") != "chat_compact":
            m = dev.ws.receive_json()
        comp = m["payload"]["compaction"]
        assert m["payload"]["status"] == "done" and comp["kind"] == "auto"
        dev.chat("q4", chat_id=chat_id)
    msgs = [x for x in stored(client, project, chat_id) if x.get("type") == "message"]
    assert comp["upto"] == msgs[3]["id"]  # q1, one, q2, two
    assert "q2" in summ.prompts[0] and "q3" not in summ.prompts[0]
    texts = user_texts(script.seen[-1][0])
    assert texts[0].startswith("Summary of the earlier conversation:") and texts[1] == "q3"
    assert not any(t in ("q1", "q2") for t in texts)
    assert [x["compact"] for x in ledger(st) if x["kind"] == "compact"] == ["auto"]


def test_window_after_summaries():
    def msg(i, role):
        return {"type": "message", "id": f"m{i}", "role": role, "text": f"t{i}"}

    entries = [msg(i, "user" if i % 2 == 0 else "assistant") for i in range(10)]
    chat = chatmod.Chat(id="c", title="x", entries=list(entries))
    assert window(chat, 4) == (None, entries[-4:])
    # an older automatic summary (no kind) only goes in for chats over the cap, with the last `cap` messages
    old = {"type": "summary", "upto": "m9", "text": "old"}
    chat.entries = [*entries, old]
    assert window(chat, 20) == (None, entries)
    assert window(chat, 4) == (old, entries[-4:])
    # a compaction: the summary and the messages after it, whatever the cap
    new = {"type": "summary", "kind": "manual", "upto": "m5", "text": "new"}
    chat.entries = [*entries, old, new]
    assert window(chat, 20) == (new, entries[6:])
    assert window(chat, 2) == (new, entries[8:])
