"""The cascade (research note §3): VAD + turn detector -> ASR -> our tutor (via `llm_node`) -> TTS.

The tutor is the LLM step: `llm_node` sends the transcript as a `chat_send` with `voice` to this call's chat and
yields the turn's `chat_delta` text, sentence by sentence and without Markdown, to the TTS. The tutor keeps its
tools, memory, steering and ledger; its client tools go to the reading device as in a typed chat.

What happens to a running tutor turn when the learner speaks:
- the answer was being heard (or had been generated and was still playing): barge-in. The turn stops, the chat
  stores what was heard (`spoken`), and the new utterance is a new turn (`interrupt` / `cut_turn`, server harness).
- the tutor was still working silently (tools, thinking): the utterance steers the running turn (contract 11
  §Steering), so "only section 3.2" redirects it and a small question gets answered in the same turn.
While a turn is silent for `narration_after` seconds the worker speaks a progress line from the tutor's tool calls.
If the learner scrolls away from the page an answer is about, the worker stops it and asks whether to go on.
"""

from __future__ import annotations

import asyncio
import logging
import time

from livekit.agents import Agent, FlushSentinel, llm
from livekit.agents.voice import ModelSettings

from .call import Call, Turn
from .speech import FILLERS, SentenceBuffer, progress_line

log = logging.getLogger("lhvoice.cascade")
YES = ("yes", "yeah", "yep", "sure", "go on", "continue", "keep going", "please do", "ok", "okay", "carry on")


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


class CascadeAgent(Agent):
    def __init__(self, call: Call):
        super().__init__(instructions="The learnhub tutor answers in llm_node.")
        self.call = call
        self.narration_after = float(call.cfg.cascade.narration_after or 3.0)
        self.playing: Turn | None = None  # the turn whose text the current speech is made of
        self.cut: tuple[str, str] | None = None  # (turn_id, heard text): an answer the learner cut off
        self.topic: dict[str, int | None] = {}  # turn_id -> the page in view when it started
        self.asking = False  # the worker asked "go on with page N?"
        self.question_pending = False
        self.unused: str | None = None
        self.n_fill = 0

    # ---- session events (wired in worker.py)
    def on_item(self, item) -> None:
        """conversation_item_added: an assistant item carries the text actually played, cut where interrupted."""
        if getattr(item, "role", None) != "assistant" or self.playing is None:
            return
        heard = item.text_content or ""
        if self.question_pending and heard.startswith("You moved to page"):
            self.question_pending = False
            return
        if getattr(item, "interrupted", False):
            self.cut = (self.playing.turn_id, heard)
            self.call.log("heard_cut", turn=self.playing.turn_id, heard=heard)
        elif self.playing.done:
            self.cut = None

    def on_view(self, session, old: int | None, new: int | None) -> None:
        """The learner settled on another page. If an answer about a different page is being spoken or worked on,
        stop it and ask (S9 test 6)."""
        turn = self.playing if self.playing is not None else self.call.bridge.running
        if turn is None or new is None or self.call.tutor_moved(new):
            return
        about = turn.pages[-1] if turn.pages else self.topic.get(turn.turn_id)
        if about is None or abs(new - about) < 2:
            return
        speaking = session.agent_state in ("speaking", "thinking")
        if not speaking and turn.done:
            return
        self.call.log("scrolled_away", turn=turn.turn_id, about=about, page=new)
        self.cut = (turn.turn_id, "")  # on_item replaces it with what was heard, if anything was playing
        self.asking = True
        self.question_pending = True
        session.interrupt(force=True)
        session.say(f"You moved to page {new}. Should I go on about page {about}, or look at this page?",
                    add_to_chat_ctx=False)  # fmt: skip

    # ---- the LLM step
    async def llm_node(self, chat_ctx: llm.ChatContext, tools, model_settings: ModelSettings):
        msg = next((m for m in reversed(chat_ctx.items) if getattr(m, "role", None) == "user"), None)
        text = (msg.text_content or "").strip() if msg is not None else ""
        if not text:
            return
        bridge = self.call.bridge
        cur = bridge.running
        cut, self.cut = self.cut, None
        asked, self.asking = self.asking, False
        t0 = time.time()
        self.call.log("user_turn", text=text, running=cur.turn_id if cur else None, cut=cut and cut[0])
        if asked and any(text.lower().strip(" .!").startswith(y) for y in YES):
            text = f'{text} (Go on where you stopped; I heard up to: "{(cut[1] if cut else "")[-200:]}")'
        asr = {"provider": self.call.cfg.cascade.stt}
        young = cur is not None and not cur.spoken and time.time() - cur.started < 6
        if cur is not None and cut and cut[0] == cur.turn_id:
            turn, steer = await bridge.send(text, interrupt=True, spoken=cut[1], asr=asr)
        elif young and not asked:
            # the learner went on talking before hearing anything: one turn with all they said (a steer would only
            # be read after a whole answer to the first part)
            turn, steer = await bridge.send(f"{cur.user_text} {text}".strip(), interrupt=True, spoken="", asr=asr)
        elif cur is not None and not asked:
            turn, steer = await bridge.send(text, asr=asr)  # steers the long silent turn (tools, a task)
        elif cur is not None:
            turn, steer = await bridge.send(text, interrupt=True, spoken=cut[1] if cut else "", asr=asr)
        elif cut:
            turn, steer = await bridge.send(text, cut_turn=cut[0], spoken=cut[1], asr=asr)
        else:
            turn, steer = await bridge.send(text, asr=asr)
        first = True
        while True:
            if turn.turn_id not in self.topic:
                self.topic[turn.turn_id] = self.call.view.page
            self.playing = turn
            self.unused = None
            async for piece in self._speak(turn, steer):
                if first and isinstance(piece, str):
                    self.call.log("first_text", turn=turn.turn_id, after=round(time.time() - t0, 3), text=piece[:60])
                    first = False
                yield piece
            if not self.unused:
                return
            # the turn ended before it read the steer: it becomes a turn of its own (contract 11 §Steering)
            self.call.log("steer_unused", text=self.unused)
            turn, steer = await bridge.send(self.unused, asr=asr)

    async def _speak(self, turn: Turn, steer: str | None):
        buf = SentenceBuffer()
        skipping = steer is not None
        last = time.monotonic()
        tool_line: str | None = None
        spoke_tutor = False
        while True:
            wait = self.narration_after - (time.monotonic() - last)
            try:
                type_, p = await asyncio.wait_for(turn.queue.get(), timeout=max(0.05, wait))
            except TimeoutError:
                line = tool_line or FILLERS[self.n_fill % len(FILLERS)]
                if tool_line is None:
                    self.n_fill += 1
                tool_line = None
                self.call.log("narration", turn=turn.turn_id, text=line, after_tutor_text=spoke_tutor)
                last = time.monotonic()
                yield line + " "
                yield FlushSentinel()
                continue
            if skipping:
                if type_ == "chat_steer" and (p.get("message") or {}).get("id") == steer:
                    skipping = False
                elif type_ == "chat_done":
                    left = [m for m in p.get("steers_unused") or [] if m.get("id") == steer]
                    self.unused = left[0]["text"] if left else None
                    return
                continue
            if type_ == "chat_delta":
                for s in buf.push(p.get("text") or ""):
                    spoke_tutor = turn.spoken = True
                    last = time.monotonic()
                    yield s + " "
                    yield FlushSentinel()
            elif type_ == "chat_tool" and p.get("status") == "started":
                tool_line = progress_line(p.get("name") or "", p.get("args") or {}) or tool_line
            elif type_ == "chat_steer":
                for s in buf.flush():
                    yield s + " "
                    yield FlushSentinel()
            elif type_ == "chat_error":
                self.call.log("tutor_error", code=p.get("code"), message=p.get("message"))
                if p.get("code") == "cost_cap":
                    yield "The daily cost cap is reached, so I have to stop here. "
                    yield FlushSentinel()
            elif type_ == "chat_done":
                for s in buf.flush():
                    yield s + " "
                    yield FlushSentinel()
                return
