"""Speech-to-speech as a thin voice layer that delegates to our tutor (research note §2, architecture b).

The realtime model (Phonic-1.1) talks; the tutor thinks. The voice layer has a short prompt, the chat's summary and
last few messages, and three tools:
- `ask_tutor(request)`: starts (or, while one runs, steers) a tutor turn in this call's chat. Returns at once, so
  the voice layer acknowledges by voice; the answer is delivered later as a reply instruction "say this in your own
  words", when the voice layer is not speaking.
- `cancel_tutor()`: stops the running tutor turn.
- `whats_on_screen()`: the page the learner is on (from the last view_state).
Tutor progress and settled page changes are injected silently (system messages; Phonic's add_system_message). A
silence of more than `progress_after` seconds while the tutor works gets one short spoken progress line. If the
learner scrolls away from the page a running task is about, the layer asks whether to go on; a result that has gone
stale meanwhile is held, not spoken unasked.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import time

from livekit.agents import Agent, function_tool, llm

from .call import Call, Turn
from .speech import progress_line, speakable

log = logging.getLogger("lhvoice.realtime")

PROMPT = """\
You are the voice of a study tutor in learnhub. The learner is reading a book and talking to you while they read.
You are only the voice: a separate tutor holds the book, the learner's notes and memory, and does all the real work.

Rules:
- For ANY question about the book, a page, a concept, an explanation, a definition, a quiz, notes, maps or \
vocabulary, call ask_tutor with the learner's request in their words (plus what "this" refers to if obvious). \
Never answer such questions yourself, never guess page numbers or book content.
- After calling ask_tutor say one very short acknowledgement (two to five words, e.g. "Let me look.") and stop. \
The tutor's answer arrives later as an instruction; then say it in your own words, briefly, keeping every fact, \
term and page number exact.
- If the learner changes what they want while the tutor is working ("only section 3.2"), call ask_tutor again \
with the change: it is passed to the running task. If they want it stopped, call cancel_tutor.
- You may answer greetings, small talk, and "can you repeat that" yourself, in one short sentence.
- Rules the learner sets for the conversation (length, language, citing pages) are sent to the tutor too: pass \
them on in ask_tutor.
- Speak naturally and briefly: one to three sentences. No lists, no markup.
"""


class RealtimeAgent(Agent):
    def __init__(self, call: Call, seed: str = ""):
        super().__init__(instructions=PROMPT + seed)
        self.call = call
        self.session_ref = None
        self.task: Turn | None = None  # the running delegated tutor turn
        self.task_page: int | None = None
        self.stale: bool = False
        self.last_speech_end = time.time()
        self.progress_after = 3.5
        self.progress_lines: list[str] = []
        self.watch: asyncio.Task | None = None

    # ---- tools
    @function_tool()
    async def ask_tutor(self, request: str) -> str:
        """Ask the tutor (who has the book, the learner's notes and memory). Use it for every question about the book
        or the subject. Returns at once; the answer arrives later as an instruction to speak it.

        Args:
            request: the learner's request in their own words, plus any rules they set for answers.
        """
        bridge = self.call.bridge
        self.call.log("ask_tutor", request=request)
        turn, steer = await bridge.send(request)
        if steer:
            return "Passed on to the tutor's running task. Say a two-word acknowledgement at most."
        self.task, self.task_page, self.stale = turn, self.call.view.page, False
        self.last_speech_end = time.time() + 2  # its acknowledgement comes first
        self.progress_lines = []
        if self.watch is None or self.watch.done():
            self.watch = asyncio.create_task(self._follow(turn))
        return "The tutor is on it. Say a very short acknowledgement (like 'Let me look.') and wait."

    @function_tool()
    async def cancel_tutor(self) -> str:
        """Stop the tutor's running task (the learner no longer wants it)."""
        t = self.call.bridge.running
        if t is None:
            return "Nothing is running."
        self.call.log("cancel_tutor", turn=t.turn_id)
        await self.call.bridge.stop(t, None)
        return "Stopped."

    @function_tool()
    async def whats_on_screen(self) -> str:
        """The page the learner is looking at right now."""
        return f"The learner is on page {self.call.view.page} of {self.call.view.source}."

    # ---- delivery
    async def _follow(self, turn: Turn) -> None:
        """Follow a delegated tutor turn: silent progress, a spoken line when it's quiet too long, then the answer."""
        session = self.session_ref
        while True:
            try:
                type_, p = await asyncio.wait_for(turn.queue.get(), timeout=0.5)
            except TimeoutError:
                if (session.agent_state == "listening" and session.user_state != "speaking"
                        and time.time() - self.last_speech_end > self.progress_after):  # fmt: skip
                    line = self.progress_lines[-1] if self.progress_lines else "The tutor is still working."
                    self.call.log("progress_spoken", text=line)
                    self.last_speech_end = time.time() + 3  # don't stack them
                    with contextlib.suppress(Exception):
                        session.generate_reply(instructions=f"In one short sentence, tell the learner: {line}")
                continue
            if type_ == "chat_tool" and p.get("status") == "started":
                line = progress_line(p.get("name") or "", p.get("args") or {})
                if line:
                    self.progress_lines.append(line)
                    await self._inject(f"Tutor progress: {line}")
            elif type_ == "chat_done":
                break
        msg = turn.message or {}
        if self.task is turn:
            self.task = None
        text = speakable(msg.get("text") or "").strip()
        if msg.get("stopped") or not text:
            self.call.log("tutor_result_dropped", turn=turn.turn_id, stopped=msg.get("stopped"))
            return
        if self.stale:
            await self._inject(f"The tutor's answer about page {self.task_page} (the learner moved on; say it only "
                               f"if they ask for it):\n{text[:3000]}")  # fmt: skip
            self.call.log("tutor_result_held", turn=turn.turn_id)
            return
        await self._wait_quiet(session)
        self.call.log("tutor_result_spoken", turn=turn.turn_id, chars=len(text))
        session.generate_reply(instructions="The tutor answered. Say this to the learner in your own words, "
                               "briefly and naturally, keeping every fact, term and page number exact:\n"
                               + text[:3000])  # fmt: skip

    async def _wait_quiet(self, session, limit: float = 15.0) -> None:
        end = time.time() + limit
        while time.time() < end and (session.agent_state == "speaking" or session.user_state == "speaking"):
            await asyncio.sleep(0.1)

    async def _inject(self, text: str) -> None:
        """A silent system message (Phonic: add_system_message, no reply)."""
        ctx = self.chat_ctx.copy()
        ctx.add_message(role="system", content=text)
        with contextlib.suppress(Exception):
            await self.update_chat_ctx(ctx)
        self.call.log("inject", text=text[:200])

    # ---- events (wired in worker.py)
    def on_agent_state(self, old: str, new: str) -> None:
        if old == "speaking" and new != "speaking":
            self.last_speech_end = time.time()

    def on_view(self, old: int | None, new: int | None) -> None:
        if new is None or self.call.tutor_moved(new):
            return
        asyncio.create_task(self._inject(f"The learner is now on page {new}."))
        session = self.session_ref
        about = self.task.pages[-1] if self.task and self.task.pages else self.task_page
        if self.task is not None and about is not None and abs(new - about) >= 2:
            self.stale = True
            self.call.log("scrolled_away", about=about, page=new, task=self.task.turn_id)
            with contextlib.suppress(Exception):
                session.interrupt()
                session.generate_reply(instructions=f"The learner just scrolled from page {about} to page {new} "
                                       f"while the tutor works on page {about}. Ask in one short sentence whether "
                                       f"to keep going with page {about} or switch to page {new}.")  # fmt: skip
        elif session.agent_state == "speaking" and old is not None and abs(new - old) >= 2:
            self.call.log("scrolled_away", about=old, page=new, task=None)
            with contextlib.suppress(Exception):
                session.interrupt()
                session.generate_reply(instructions=f"The learner scrolled from page {old} to page {new} while you "
                                       f"were talking. Pause and ask briefly whether to continue or talk about "
                                       f"page {new}.")  # fmt: skip


def build_model(call: Call):
    rt = call.cfg.realtime
    if rt.provider != "phonic":
        raise ValueError(f"realtime provider {rt.provider!r}: only phonic is wired (gemini_live / gpt_live are not "
                         "reachable with the keys we have, see RESULTS.md)")  # fmt: skip
    from livekit.plugins import phonic

    kw = dict(api_key=os.environ.get("PHONIC_API_KEY"), phonic_model=rt.model, default_language=rt.language,
              configs_for_tools=[{"name": "ask_tutor", "execution_mode": "sync"},
                                 {"name": "cancel_tutor", "execution_mode": "sync"},
                                 {"name": "whats_on_screen", "execution_mode": "sync"}],
              welcome_message="Hi! What are we looking at?", generate_welcome_message=False)  # fmt: skip
    kw = {k: v for k, v in kw.items() if v is not None}
    if rt.voice:
        kw["voice"] = rt.voice
    return phonic.realtime.RealtimeModel(**kw)


async def seed_text(call: Call) -> str:
    try:
        ctx = await call.lh.request("voice_context", {"chat_id": call.chat_id, "last": 10}, timeout=10)
    except Exception:
        return ""
    parts = []
    if ctx.get("summary"):
        parts.append("Summary of the conversation so far:\n" + ctx["summary"][:3000])
    if ctx.get("messages"):
        lines = [f"{m['role']}: {speakable(m['text'])[:600]}" for m in ctx["messages"]]
        parts.append("Last messages:\n" + "\n".join(lines))
    return ("\n\n" + "\n\n".join(parts)) if parts else ""


def history_lines(session) -> list[dict]:
    """The voice layer's own conversation (what it heard and said), for voice_append at hang-up."""
    out: list[dict] = []
    for item in session.history.items:
        if isinstance(item, llm.ChatMessage) and item.role in ("user", "assistant") and item.text_content:
            if out and out[-1]["role"] == item.role:  # the transcript comes in word by word: one line per turn
                out[-1]["text"] += " " + item.text_content
                continue
            out.append({"role": item.role, "text": item.text_content,
                        "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(item.created_at))})  # fmt: skip
    return out
