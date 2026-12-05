"""The cascade's speech logic without LiveKit: the spoken part, pacing, the playhead for sentence-gated tools,
dropping stale speech, and no fillers (a progress line only from real tool activity, at most once)."""

import asyncio

import pytest

from lhvoice import speech
from lhvoice.call import Turn
from lhvoice.cascade import CascadeAgent, Speech, drop_before
from lhvoice.config import VoiceConfig
from lhvoice.speech import SentenceBuffer, SpokenPart


class FakeLh:
    def __init__(self):
        self.listeners = []

    def on_event(self, fn):
        self.listeners.append(fn)


class FakeBridge:
    def __init__(self):
        self.turns: dict[str, Turn] = {}
        self.running = None


class FakeCall:
    def __init__(self, progress_after=8.0):
        self.cfg = VoiceConfig()
        self.cfg.cascade.progress_after = progress_after
        self.chat_id = "c1"
        self.lh = FakeLh()
        self.bridge = FakeBridge()
        self.events: list[tuple[str, dict]] = []
        self.heads: list[tuple[str, int]] = []

    def log(self, ev, **data):
        self.events.append((ev, data))

    def playhead(self, turn_id, heard):
        self.heads.append((turn_id, heard))


def make(progress_after=8.0):
    call = FakeCall(progress_after)
    agent = CascadeAgent(call)
    turn = Turn("t1")
    call.bridge.turns["t1"] = turn
    return call, agent, turn


def feed(turn: Turn, type_: str, **p):
    if type_ == "chat_delta":
        turn.text += p.get("text") or ""
    turn.queue.put_nowait((type_, p))


def test_no_canned_fillers_left():
    assert not hasattr(speech, "FILLERS")


def test_sentence_offsets_follow_the_streamed_text():
    b = SentenceBuffer()
    text = "First one. Second **bold** one! Third"
    got = b.pieces(text[:20]) + b.pieces(text[20:]) + b.flush_pieces()
    assert [t for t, _ in got] == ["First one.", "Second bold one!", "Third"]
    assert [e for _, e in got] == [len("First one. "), len("First one. Second **bold** one! "), len(text)]


def test_spoken_part_stops_at_the_rule_and_at_the_cap():
    p = SpokenPart(max_sentences=4)
    got = p.push("Recursion is a function calling itself. It needs a base case.\n\n---\n\n")
    got += p.push("Details: 1. the stack. More here.") + p.flush()
    assert [t for t, _ in got] == ["Recursion is a function calling itself.", "It needs a base case."]
    assert p.closed == "rule"
    c = SpokenPart(max_sentences=2)
    assert len(c.push("One. Two. Three. Four. ")) == 2 and c.closed == "cap"


async def test_paced_one_sentence_ahead_and_playhead_releases_the_gated_tool():
    call, agent, turn = make()
    sp = agent.speech = Speech()
    producer = asyncio.create_task(agent._produce(sp, turn, None))
    out = []

    async def consume():
        async for s in agent._pace(sp, producer):
            out.append(s)

    consumer = asyncio.create_task(consume())
    feed(turn, "chat_delta", text="Here is the definition. ")
    feed(turn, "chat_delta", text="Look at page two.")
    at = len(turn.text)
    feed(turn, "chat_tool", name="navigate", status="started", args={"page": 2}, at=at)
    await asyncio.sleep(0.05)
    # only the first sentence went to the TTS: the second waits until the first plays
    assert [s.text for s in out] == ["Here is the definition."]
    assert call.heads == []  # the tool is held: its sentence hasn't started
    agent._started(sp, sp.to_play.popleft())
    await asyncio.sleep(0.05)
    assert [s.text for s in out] == ["Here is the definition.", "Look at page two."]
    assert call.heads[-1][1] < at  # the first sentence playing doesn't release a tool after the second
    agent._started(sp, sp.to_play.popleft())
    assert call.heads[-1] == ("t1", at)  # the sentence leading to the tool started: released
    feed(turn, "chat_done", message={})
    await asyncio.wait_for(consumer, 2)


async def test_gated_tool_with_nothing_left_to_say_is_released_at_once():
    call, agent, turn = make()
    sp = agent.speech = Speech()
    producer = asyncio.create_task(agent._produce(sp, turn, None))
    feed(turn, "chat_tool", name="highlight", status="started", args={}, at=0)
    feed(turn, "chat_delta", text="Hm")  # no text before the call: nothing to wait for
    await asyncio.sleep(0.05)
    feed(turn, "chat_tool", name="read_pages", status="started", args={"start": 3})  # not gated: no report
    await asyncio.sleep(0.05)
    assert call.heads == []
    sp.queue.clear()
    feed(turn, "chat_tool", name="navigate", status="started", args={}, at=2)
    await asyncio.sleep(0.05)
    assert call.heads == [("t1", 2)]
    producer.cancel()


async def test_forced_gate_drops_the_stale_queued_sentences():
    call, agent, turn = make()
    sp = agent.speech = Speech()
    producer = asyncio.create_task(agent._produce(sp, turn, None))
    feed(turn, "chat_delta", text="Chapter one is about sets. It defines a union. ")
    need = len(turn.text.rstrip())
    feed(turn, "chat_tool", name="navigate", status="started", args={"page": 30}, at=len(turn.text))
    feed(turn, "chat_delta", text="Chapter two starts here.")
    feed(turn, "chat_done", message={})
    await asyncio.wait_for(producer, 2)
    assert [s.text for s in sp.queue] == [
        "Chapter one is about sets.",
        "It defines a union.",
        "Chapter two starts here.",
    ]
    # the server applied the navigate before its sentence played (max hold): the speech about the old screen goes
    for fn in call.lh.listeners:
        fn("voice_gate", {"chat_id": "c1", "turn_id": "t1", "name": "navigate", "need": need, "forced": True})
    assert [s.text for s in sp.queue] == ["Chapter two starts here."]
    assert [d["text"] for e, d in call.events if e == "sentence_dropped"] == [
        "Chapter one is about sets.",
        "It defines a union.",
    ]
    # an unforced gate (released by its sentence) drops nothing
    sp2 = Speech()
    sp2.queue.extend(sp.queue)
    assert drop_before(sp2, "t1", 0) == 0


async def test_a_dropped_sentence_already_in_the_tts_makes_no_sound():
    call, agent, turn = make()
    sp = agent.speech = Speech()
    from lhvoice.cascade import Sentence

    s = Sentence("Old screen.", 12, "t1", dropped=True)
    sp.in_tts.append(s)

    async def text():
        yield "Old screen. "

    frames = [f async for f in agent.tts_node(text(), None)]
    assert frames == [] and not sp.in_tts


@pytest.mark.parametrize("tool", [None, "read_pages"])
async def test_progress_line_only_from_tool_activity_and_only_once(tool):
    call, agent, turn = make(progress_after=0.3)
    sp = agent.speech = Speech()
    agent.playing = turn
    producer = asyncio.create_task(agent._produce(sp, turn, None))
    out = []

    async def consume():
        async for s in agent._pace(sp, producer):
            out.append(s)
            sp.to_play.clear()  # "played" at once

    consumer = asyncio.create_task(consume())
    if tool:
        feed(turn, "chat_tool", name=tool, status="started", args={"start": 70, "end": 75})
    await asyncio.sleep(1.2)  # a long silent task: well over progress_after, several times
    feed(turn, "chat_done", message={})
    await asyncio.wait_for(consumer, 2)
    if tool:
        assert [s.text for s in out] == ["I'm reading pages 70 to 75."] and out[0].progress
    else:
        assert out == []  # nothing real to say: silence (the UI shows thinking)


async def test_phase_for_the_call_ui():
    call, agent, turn = make()
    assert agent.phase() == "listening"
    call.bridge.running = turn
    assert agent.phase() == "thinking"
    sp = agent.speech = Speech()
    import time

    sp.audio_until = time.time() + 2
    assert agent.phase() == "speaking"
