"""One voice call: its chat, the learnhub connection, the event log, the cost reports, the tutor bridge and the
view watcher. Shared by the cascade (cascade.py) and the realtime voice layer (realtime.py)."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path

from .config import VoiceConfig
from .learnhub import Learnhub

log = logging.getLogger("lhvoice.call")


class EventLog:
    """`<log_dir>/<call_id>.jsonl`: every event with a wall-clock timestamp (S9 measurements)."""

    def __init__(self, log_dir: str, call_id: str):
        self.path = Path(log_dir) / f"{call_id}.jsonl"
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
        except OSError:
            self.path = Path("/tmp") / f"{call_id}.jsonl"

    def __call__(self, ev: str, **data) -> None:
        line = json.dumps({"t": round(time.time(), 3), "ev": ev, **data}, ensure_ascii=False, default=str)
        with contextlib.suppress(OSError), self.path.open("a") as f:
            f.write(line + "\n")


@dataclass
class Turn:
    turn_id: str
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)
    done: bool = False
    text: str = ""
    message: dict | None = None
    pages: list[int] = field(default_factory=list)  # pages the turn navigated to (what it is about)
    user_text: str = ""
    active: bool = False  # the tutor has produced text or a tool call
    spoken: bool = False  # some of its text went to the TTS
    started: float = field(default_factory=time.time)


class TutorBridge:
    """The tutor's turns in this call's chat: send / steer / stop, and the events of each turn."""

    def __init__(self, call: Call):
        self.call = call
        self.turns: dict[str, Turn] = {}
        self.current: Turn | None = None
        self.first = True
        call.lh.on_event(self._on_event)

    def _on_event(self, type_: str, p: dict) -> None:
        if p.get("chat_id") != self.call.chat_id or not type_.startswith("chat_"):
            return
        t = self.turns.get(p.get("turn_id") or "")
        if t is None:  # a turn started elsewhere (typed in the panel during the call): follow it too
            t = self.turns[p["turn_id"]] = Turn(p["turn_id"])
        if type_ in ("chat_delta", "chat_tool"):
            t.active = True
        if type_ == "chat_delta":
            t.text += p.get("text") or ""
        elif type_ == "chat_tool" and p.get("name") == "navigate" and p.get("status") == "started":
            pg = (p.get("args") or {}).get("page")
            if isinstance(pg, int):
                t.pages.append(pg)
                self.call.last_nav = (pg, time.time())
        elif type_ == "chat_done":
            t.done, t.message = True, p.get("message")
            if self.current is t:
                self.current = None
        self.call.log(type_, turn=t.turn_id, **_brief(type_, p))
        t.queue.put_nowait((type_, p))

    @property
    def running(self) -> Turn | None:
        return self.current if self.current is not None and not self.current.done else None

    async def send(self, text: str, *, interrupt: bool = False, spoken: str | None = None,
                   cut_turn: str | None = None, asr: dict | None = None) -> tuple[Turn, str | None]:  # fmt: skip
        voice = {"model": self.call.tutor_model} if self.call.tutor_model else {}
        if self.call.tutor_reasoning:
            voice["reasoning"] = self.call.tutor_reasoning
        if asr:
            voice["asr"] = asr
        if self.first:
            voice["call"] = self.call.call_record()
            self.first = False
        payload = {"chat_id": self.call.chat_id, "text": text, "device": self.call.device, "voice": voice or True}
        if interrupt:
            payload.update(interrupt=True, spoken=spoken or "")
        if cut_turn:
            payload.update(interrupt=True, spoken=spoken or "", cut_turn=cut_turn)
        self.call.log("chat_send", text=text, interrupt=interrupt, cut_turn=cut_turn)
        r = await self.call.lh.request("chat_send", payload, timeout=60)
        t = self.turns.get(r["turn_id"])
        if t is None:
            t = self.turns[r["turn_id"]] = Turn(r["turn_id"])
        if not r.get("steer"):
            self.current = t
            t.user_text = text
        self.call.log("chat_send_ok", turn=t.turn_id, steer=r.get("steer"))
        return t, r.get("steer")

    async def stop(self, turn: Turn, spoken: str | None) -> None:
        if turn.done:
            return
        self.call.log("chat_stop", turn=turn.turn_id, spoken=spoken)
        with contextlib.suppress(Exception):
            await self.call.lh.request("chat_stop", {"chat_id": self.call.chat_id, "turn_id": turn.turn_id,
                                                     "spoken": spoken or ""}, timeout=10)  # fmt: skip

    async def events(self, turn: Turn) -> AsyncIterator[tuple[str, dict]]:
        while True:
            ev = await turn.queue.get()
            yield ev
            if ev[0] == "chat_done":
                return


def _brief(type_: str, p: dict) -> dict:
    if type_ == "chat_delta":
        return {"n": len(p.get("text") or "")}
    if type_ == "chat_tool":
        return {"name": p.get("name"), "status": p.get("status"), "args": p.get("args"), "offset": p.get("offset")}
    if type_ == "chat_steer":
        return {"steer": (p.get("message") or {}).get("id")}
    if type_ == "chat_done":
        m = p.get("message") or {}
        return {"stopped": m.get("stopped"), "chars": len(m.get("text") or ""), "cost": m.get("cost"),
                "model": m.get("model"), "error": m.get("error")}  # fmt: skip
    if type_ == "chat_error":
        return {"code": p.get("code"), "message": p.get("message")}
    return {}


class ViewWatcher:
    """Polls the reading device's view (the server's last `view_state`) and reports a page that has settled."""

    def __init__(self, call: Call, interval: float = 0.5, settle: float = 2.0):
        self.call, self.interval, self.settle = call, interval, settle
        self.page: int | None = None  # the settled page
        self.source: str | None = None
        self._cand: tuple[int | None, float] = (None, 0.0)
        self.listeners: list[Callable[[int | None, int | None], None]] = []
        self.task: asyncio.Task | None = None

    def start(self) -> None:
        self.task = asyncio.create_task(self._run())

    async def _run(self) -> None:
        while True:
            try:
                vs = await self.call.lh.view_of(self.call.device)
            except Exception:
                vs = None
            now = time.time()
            pg = int(vs["page"]) if vs and isinstance(vs.get("page"), int | float) else None
            if vs:
                self.source = vs.get("source") or self.source
            if pg != self._cand[0]:
                self._cand = (pg, now)
            elif pg != self.page and now - self._cand[1] >= self.settle:
                old, self.page = self.page, pg
                self.call.log("view_settled", page=pg, old=old)
                for fn in list(self.listeners):
                    fn(old, pg)
            await asyncio.sleep(self.interval)


class Call:
    def __init__(self, *, lh: Learnhub, cfg: VoiceConfig, project: str, chat_id: str, device: str, call_id: str):
        self.lh, self.cfg = lh, cfg
        self.project, self.chat_id, self.device, self.call_id = project, chat_id, device, call_id
        self.started = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.log = EventLog(cfg.log_dir, call_id)
        self.cost = 0.0
        self.cap_reached: str | None = None
        self.on_cap: Callable[[str], None] | None = None
        mode_cfg = cfg.realtime if cfg.mode == "realtime" else cfg.cascade
        self.tutor_model = mode_cfg.tutor_model or ""
        self.tutor_reasoning = mode_cfg.tutor_reasoning or ""
        self.last_nav: tuple[int, float] = (
            0,
            0.0,
        )  # the tutor's last navigate: the view moving there isn't the learner
        self.bridge = TutorBridge(self)
        self.view = ViewWatcher(self)

    def tutor_moved(self, page: int | None) -> bool:
        """The view settled on a page the tutor just navigated to (its own move, not the learner scrolling)."""
        return page is not None and page == self.last_nav[0] and time.time() - self.last_nav[1] < 15

    def call_record(self) -> dict:
        return {"id": self.call_id, "mode": self.cfg.mode, "provider": self.cfg.provider, "started": self.started}

    def playhead(self, turn_id: str, heard: int) -> None:
        """Tell the server how far the speech of a turn has got (it releases the gated visual tools; no wait)."""

        async def send():
            with contextlib.suppress(Exception):
                await self.lh.request("voice_playhead", {"chat_id": self.chat_id, "turn_id": turn_id, "heard": heard},
                                      timeout=5)  # fmt: skip

        with contextlib.suppress(RuntimeError):
            asyncio.get_running_loop().create_task(send())

    def usage(self, kind: str, model: str, cost: float, how: str = "provider", **extra) -> None:
        """Report one voice charge to the ledger (fire and forget)."""
        self.cost += cost
        self.log("usage", kind=kind, model=model, cost=cost, how=how, **extra)

        async def send():
            r = await self.lh.usage(kind=kind, model=model, cost=cost, cost_source=how, chat_id=self.chat_id,
                                    call_id=self.call_id, **extra)  # fmt: skip
            if r and r.get("cap_reached") and not self.cap_reached:
                self.cap_reached = r["cap_reached"]
                if self.on_cap:
                    self.on_cap(self.cap_reached)

        with contextlib.suppress(RuntimeError):
            asyncio.get_running_loop().create_task(send())
