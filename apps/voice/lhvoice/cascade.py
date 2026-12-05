"""The cascade (research note §3): VAD + turn detector -> streaming ASR -> our tutor (via `llm_node`) -> streaming TTS.

The tutor is the LLM step: `llm_node` sends the transcript as a `chat_send` with `voice` to this call's chat and
speaks the turn's `chat_delta` text, sentence by sentence and without Markdown. The tutor keeps its tools, memory,
steering and ledger; its client tools go to the reading device as in a typed chat.

Voice and screen stay together (the voice rework after the first real call):
- Short spoken answers: only the sentences before a `---` line are spoken (at most `max_spoken_sentences`); the rest
  is shown in the chat (speech.SpokenPart).
- Paced speech: a sentence goes to the TTS only when the one before it has started playing (one sentence of
  lookahead), so nothing piles up in the audio buffer and queued speech can still be dropped.
- Sentence-gated visual tools: when a sentence starts playing, the worker tells the server how far the speech has
  got (`voice_playhead`); a voice turn's navigate / highlight / annotate / walkthrough step waits for that (server
  voice.py, at most ~4 s), so the page moves when the tutor starts the sentence that leads to it.
- Stale speech is dropped: when a gated tool was applied before its sentence was reached (`voice_gate` forced), the
  queued sentences before it are discarded; when the learner speaks, LiveKit interrupts the speech and the queue
  goes with it.
- No fillers: while the tutor works silently the call shows a thinking state (`lh.phase`); only when a turn has been
  quiet for `progress_after` seconds (8 s) is one short line spoken, made from the tool it is running, between
  sentences, at most once per turn.
- Scrolling never interrupts: the reader's view only goes into the next turn's context (the server reads it).

What happens to a running tutor turn when the learner speaks:
- the answer was being heard (or had been generated and was still playing): barge-in. The turn stops, the chat
  stores what was heard (`spoken`), and the new utterance is a new turn (`interrupt` / `cut_turn`, server harness).
- the tutor was still working silently (tools, thinking): the utterance steers the running turn (contract 11
  §Steering), so "only section 3.2" redirects it and a small question gets answered in the same turn.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import time
from collections import deque
from dataclasses import dataclass, field

from livekit.agents import Agent, FlushSentinel, llm
from livekit.agents.voice import ModelSettings

from .call import Call, Turn
from .speech import SpokenPart, progress_line

log = logging.getLogger("lhvoice.cascade")
GATED = {"navigate", "highlight", "annotate", "clear_annotations", "walkthrough_step"}  # server voice.GATED


class PlaceholderLLM(llm.LLM):
    """AgentSession runs `llm_node` only when an LLM is set; the tutor answers in `CascadeAgent.llm_node`."""

    @property
    def model(self) -> str:
        return "learnhub-tutor"

    @property
    def provider(self) -> str:
        return "learnhub"

    def chat(self, **kwargs):  # pragma: no cover - never called: llm_node is overridden
        raise RuntimeError("the tutor answers in CascadeAgent.llm_node")


@dataclass
class Sentence:
    text: str
    end: int  # offset into the turn's streamed text just after this sentence
    turn_id: str
    progress: bool = False  # a progress line (not tutor text)
    dropped: bool = False
    yielded_at: float | None = None
    first_audio: float | None = None
    started_at: float | None = None
    duration: float = 0.0


@dataclass
class Speech:
    """One reply (one `llm_node` run = one LiveKit speech): the sentences in order, and where playback is."""

    queue: deque[Sentence] = field(default_factory=deque)  # not yet given to the TTS
    in_tts: deque[Sentence] = field(default_factory=deque)  # given to the TTS, tts_node not reached yet
    to_play: deque[Sentence] = field(default_factory=deque)  # given to the TTS, not started playing
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    done: bool = False  # the turn's text is complete (nothing more will be queued)
    audio_until: float = 0.0  # estimated end of the audio that has started

    def unstarted(self) -> int:
        return len(self.queue) + len(self.to_play)

    def poke(self) -> None:
        self.wake.set()


class CascadeAgent(Agent):
    def __init__(self, call: Call):
        super().__init__(instructions="The learnhub tutor answers in llm_node.")
        self.call = call
        c = call.cfg.cascade
        self.progress_after = float(c.progress_after or 8.0)
        self.max_sentences = int(c.max_spoken_sentences or 4)
        self.playing: Turn | None = None  # the turn whose text the current speech is made of
        self.cut: tuple[str, str] | None = None  # (turn_id, heard text): an answer the learner cut off
        self.speech: Speech | None = None
        self.gates: dict[str, list[dict]] = {}  # turn_id -> voice_gate events not yet applied to the speech
        call.lh.on_event(self._on_event)

    # ---- server events
    def _on_event(self, type_: str, p: dict) -> None:
        if type_ != "voice_gate" or p.get("chat_id") != self.call.chat_id:
            return
        self.call.log("voice_gate", turn=p.get("turn_id"), name=p.get("name"), at=p.get("at"), need=p.get("need"),
                      heard=p.get("heard"), waited=p.get("waited"), forced=p.get("forced"))  # fmt: skip
        sp = self.speech
        if sp is not None and p.get("forced"):
            drop_before(sp, p.get("turn_id") or "", int(p.get("need") or 0), self.call.log)

    # ---- session events (wired in worker.py)
    def on_item(self, item) -> None:
        """conversation_item_added: an assistant item carries the text actually played, cut where interrupted."""
        if getattr(item, "role", None) != "assistant" or self.playing is None:
            return
        heard = item.text_content or ""
        if getattr(item, "interrupted", False):
            self.cut = (self.playing.turn_id, heard)
            self.call.log("heard_cut", turn=self.playing.turn_id, heard=heard)
        elif self.playing.done:
            self.cut = None

    def phase(self) -> str:
        """listening | thinking | speaking, for the call UI (participant attribute `lh.phase`)."""
        sp = self.speech
        if sp is not None and time.time() < sp.audio_until + 0.15:
            return "speaking"
        running = self.call.bridge.running
        if running is not None or (sp is not None and not sp.done):
            return "thinking"
        return "listening"

    # ---- the LLM step
    async def llm_node(self, chat_ctx: llm.ChatContext, tools, model_settings: ModelSettings):
        msg = next((m for m in reversed(chat_ctx.items) if getattr(m, "role", None) == "user"), None)
        text = (msg.text_content or "").strip() if msg is not None else ""
        if not text:
            return
        bridge = self.call.bridge
        cur = bridge.running
        cut, self.cut = self.cut, None
        t0 = time.time()
        self.call.log("user_turn", text=text, running=cur.turn_id if cur else None, cut=cut and cut[0])
        asr = {"provider": self.call.cfg.cascade.stt}
        young = cur is not None and not cur.spoken and time.time() - cur.started < 6
        if cur is not None and cut and cut[0] == cur.turn_id:
            turn, steer = await bridge.send(text, interrupt=True, spoken=cut[1], asr=asr)
        elif young:
            # the learner went on talking before hearing anything: one turn with all they said (a steer would only
            # be read after a whole answer to the first part)
            turn, steer = await bridge.send(f"{cur.user_text} {text}".strip(), interrupt=True, spoken="", asr=asr)
        elif cur is not None:
            turn, steer = await bridge.send(text, asr=asr)  # steers the long silent turn (tools, a task)
        elif cut:
            turn, steer = await bridge.send(text, cut_turn=cut[0], spoken=cut[1], asr=asr)
        else:
            turn, steer = await bridge.send(text, asr=asr)
        sp = self.speech = Speech()
        first = True
        try:
            while True:
                self.playing = turn
                sp.done = False
                producer = asyncio.create_task(self._produce(sp, turn, steer))
                try:
                    async for s in self._pace(sp, producer):
                        if first and not s.progress:
                            self.call.log("first_text", turn=turn.turn_id, after=round(time.time() - t0, 3),
                                          text=s.text[:60])  # fmt: skip
                            first = False
                        yield s.text + " "
                        yield FlushSentinel()
                finally:
                    if not producer.done():
                        producer.cancel()
                unused = producer.result() if producer.done() and not producer.cancelled() else None
                if not unused:
                    return
                # the turn ended before it read the steer: it becomes a turn of its own (contract 11 §Steering)
                self.call.log("steer_unused", text=unused)
                turn, steer = await bridge.send(unused, asr=asr)
        finally:
            if self.speech is sp:
                sp.done = True
            for s in list(sp.queue) + list(sp.to_play):
                if not s.dropped and s.started_at is None:
                    self.call.log("sentence_dropped", turn=s.turn_id, end=s.end, why="speech ended", text=s.text[:60])
            sp.queue.clear()

    async def _pace(self, sp: Speech, producer: asyncio.Task):
        """Hand sentences to the TTS one at a time: the next when the previous has started playing. While nothing
        plays and the turn is quiet for `progress_after`, one progress line (at most once)."""
        quiet_since = time.time()
        said_progress = False
        while True:
            while sp.queue and not sp.to_play:
                s = sp.queue.popleft()
                if s.dropped:
                    continue
                s.yielded_at = time.time()
                sp.in_tts.append(s)
                sp.to_play.append(s)
                self.call.log("sentence_queued", turn=s.turn_id, end=s.end, progress=s.progress, text=s.text[:80])
                yield s
            if producer.done() and not sp.queue and not sp.to_play:
                return
            sp.wake.clear()
            now = time.time()
            if sp.to_play or now < sp.audio_until:
                quiet_since = max(quiet_since, sp.audio_until)
            wait = 0.25
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(sp.wake.wait(), wait)
            idle = not sp.queue and not sp.to_play and time.time() >= sp.audio_until
            line = getattr(self, "_tool_line", None)
            if idle and not said_progress and line and time.time() - quiet_since >= self.progress_after:
                said_progress = True
                self.call.log("progress_spoken", text=line, quiet=round(time.time() - quiet_since, 2))
                sp.queue.append(Sentence(line, -1, self.playing.turn_id if self.playing else "", progress=True))

    async def _produce(self, sp: Speech, turn: Turn, steer: str | None) -> str | None:
        """The turn's events -> sentences in `sp.queue`; reports the playhead when nothing is left to speak before a
        gated tool. Returns the text of a steer the turn never read."""
        part = SpokenPart(self.max_sentences)
        # offsets count the turn's whole streamed text: start after what an earlier speech of this turn consumed
        queued = sum(len(q[1].get("text") or "") for q in list(turn.queue._queue) if q[0] == "chat_delta")
        part.buf.base = max(0, len(turn.text) - queued)
        skipping = steer is not None
        self._tool_line = None

        def add(pieces):
            for t, end in pieces:
                turn.spoken = True
                sp.queue.append(Sentence(t, end, turn.turn_id))
            if pieces:
                sp.poke()
            if part.closed and not getattr(part, "_logged", False):
                part._logged = True
                self.call.log("spoken_part_end", turn=turn.turn_id, why=part.closed, at=part.received)

        try:
            while True:
                type_, p = await turn.queue.get()
                if skipping:
                    # the learner's words steer this turn: what it says before reading them isn't for this speech
                    if type_ == "chat_delta":
                        part.buf.base += len(p.get("text") or "")
                    elif type_ == "chat_tool" and p.get("status") == "started" and p.get("name") in GATED:
                        self._report(turn, part.received)
                    elif type_ == "chat_steer" and (p.get("message") or {}).get("id") == steer:
                        skipping = False
                    elif type_ == "chat_done":
                        left = [m for m in p.get("steers_unused") or [] if m.get("id") == steer]
                        return left[0]["text"] if left else None
                    continue
                if type_ == "chat_delta":
                    add(part.push(p.get("text") or ""))
                elif type_ == "chat_tool" and p.get("status") == "started":
                    name = p.get("name") or ""
                    self._tool_line = progress_line(name, p.get("args") or {}) or self._tool_line
                    add(part.flush())  # the text before a tool call is a whole thought: speak it now
                    if name in GATED and sp.unstarted() == 0:
                        self._report(turn, part.received)  # nothing left to say before it: release it now
                elif type_ == "chat_steer":
                    add(part.flush())
                elif type_ == "chat_error":
                    self.call.log("tutor_error", code=p.get("code"), message=p.get("message"))
                    if p.get("code") == "cost_cap":
                        sp.queue.append(Sentence("The daily cost cap is reached, so I have to stop here.", -1,
                                                 turn.turn_id, progress=True))  # fmt: skip
                        sp.poke()
                elif type_ == "chat_done":
                    add(part.flush())
                    return None
        finally:
            sp.done = True
            sp.poke()

    def _report(self, turn: Turn, heard: int) -> None:
        if turn.done or heard <= 0:
            return
        self.call.log("playhead", turn=turn.turn_id, heard=heard)
        self.call.playhead(turn.turn_id, heard)

    # ---- the TTS step and playback (per sentence: each FlushSentinel is its own LiveKit segment)
    async def tts_node(self, text, model_settings: ModelSettings):
        chunks = [c async for c in text]
        said = "".join(c for c in chunks if isinstance(c, str))
        sp = self.speech
        s = sp.in_tts.popleft() if sp is not None and sp.in_tts and _same(sp.in_tts[0].text, said) else None
        if s is not None and s.dropped:
            return  # stale: the screen has moved past it

        async def again():
            for c in chunks:
                yield c

        t0 = time.time()
        async for frame in Agent.default.tts_node(self, again(), model_settings):
            if s is not None:
                if s.first_audio is None:
                    s.first_audio = time.time()
                    self.call.log("tts_first_audio", turn=s.turn_id, end=s.end, ttfb=round(s.first_audio - t0, 3))
                s.duration += frame.duration
                if s.started_at is not None:
                    sp.audio_until = max(sp.audio_until, s.started_at + s.duration)
            yield frame

    async def transcription_node(self, text, model_settings: ModelSettings):
        """Called when a segment starts forwarding, i.e. when its sentence starts playing (after the one before has
        played out): the moment that releases the gated tools after it."""
        sp = self.speech
        first = True
        async for chunk in text:
            if first:
                first = False
                if sp is not None and sp.to_play:
                    s = sp.to_play.popleft()
                    self._started(sp, s)
            yield chunk

    def _started(self, sp: Speech, s: Sentence) -> None:
        now = time.time()
        s.started_at = max(now, s.first_audio or now)
        sp.audio_until = max(sp.audio_until, s.started_at + s.duration)
        self.call.log("sentence_start", turn=s.turn_id, end=s.end, progress=s.progress, dropped=s.dropped,
                      text=s.text[:80])  # fmt: skip
        sp.poke()
        turn = self.call.bridge.turns.get(s.turn_id)
        if turn is None or s.end < 0:
            return
        heard = s.end
        if not sp.queue and not sp.to_play:  # nothing more to say so far: everything received is "reached"
            heard = max(heard, len(turn.text))
        self._report(turn, heard)


def _same(a: str, b: str) -> bool:
    return re.sub(r"\W+", "", a) == re.sub(r"\W+", "", b)


def drop_before(sp: Speech, turn_id: str, need: int, log=None) -> int:
    """A gated tool was applied before its sentence played: drop the queued sentences that lead up to it (they are
    about a screen that is gone). Returns how many were dropped."""
    n = 0
    for s in list(sp.queue) + list(sp.to_play):
        stale = s.turn_id == turn_id and not s.progress and s.started_at is None and 0 <= s.end <= need + 1
        if stale and not s.dropped:
            s.dropped = True
            n += 1
            if log:
                log("sentence_dropped", turn=turn_id, end=s.end, why="screen moved", text=s.text[:60])
    sp.queue = deque(s for s in sp.queue if not s.dropped)
    return n
