"""A TTS-driven simulated learner for S9: joins a call headless, speaks a scripted study session, and logs
timestamps of everything (its own speech, the agent's audio on/off, tutor events, client tool calls).

It plays two roles:
- the learner in the LiveKit room: publishes TTS audio (OpenRouter /audio/speech, cached on disk), with thinking
  pauses and barge-ins where the script says so, and listens to the agent's audio (energy-based on/off);
- the reading device on the project WebSocket: answers `get_view_state`, `navigate`, `highlight`, `annotate` like a
  reader, keeps a current page, and pushes `view_state` when the script scrolls.

The call is started like the web app's call button would (a LiveKit token that dispatches the voice worker with
{project, chat_id, device}); the token is minted here from the LiveKit keys (the sim runs next to the worker).

    python -m sim.learner --script sim/scripts/s9.yaml --project s9 --chat c20261205-000000-s9a1 --log out.jsonl
Env: LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LEARNHUB_API_URL, LEARNHUB_VOICE_WORKER_TOKEN,
OPENROUTER_API_KEY, SIM_TTS (default openrouter hexgrad/kokoro-82m:af_heart).
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import json
import os
import secrets
import time
from pathlib import Path

import httpx
import numpy as np
import yaml
from livekit import api, rtc

from lhvoice.learnhub import Learnhub

RATE = 24000
FRAME = RATE // 100  # 10 ms
ON_RMS, OFF_HOLD = 300.0, 0.30  # agent audio: on above this RMS, off after this long below it


class Log:
    def __init__(self, path: str):
        self.f = open(path, "a", buffering=1)  # noqa: SIM115

    def __call__(self, ev: str, **data) -> None:
        self.f.write(json.dumps({"t": round(time.time(), 3), "ev": ev, **data}, ensure_ascii=False,
                                default=str) + "\n")  # fmt: skip


class Voice:
    """Learner utterances via OpenRouter TTS, cached as raw 24 kHz s16le."""

    def __init__(self, cache: Path, spec: str):
        self.cache = cache
        self.cache.mkdir(parents=True, exist_ok=True)
        self.model, _, self.voice = spec.rpartition(":")
        self.http = httpx.AsyncClient(
            base_url="https://openrouter.ai/api/v1",
            timeout=60,
            headers={"Authorization": f"Bearer {os.environ['OPENROUTER_API_KEY']}"},
        )
        self.cost = 0.0

    async def pcm(self, text: str, voice: dict | None = None) -> bytes:
        model, v = self.model, self.voice
        if voice:  # {model, voice}: another language
            model, v = voice["model"], voice["voice"]
        key = hashlib.sha256(f"{model}|{v}|{text}".encode()).hexdigest()[:24]
        f = self.cache / f"{key}.pcm"
        if f.exists():
            return f.read_bytes()
        r = await self.http.post("/audio/speech", json={"model": model, "voice": v, "input": text,
                                                        "response_format": "pcm"})  # fmt: skip
        r.raise_for_status()
        data = r.content
        gid = r.headers.get("x-generation-id")
        f.write_bytes(data)
        if gid:
            asyncio.create_task(self._cost(gid))
        return data

    async def _cost(self, gid: str) -> None:
        await asyncio.sleep(5)
        with contextlib.suppress(Exception):
            r = await self.http.get("/generation", params={"id": gid})
            self.cost += float(r.json()["data"]["total_cost"] or 0)


class Mic:
    """Feeds the published track: queued utterances, else silence, in real time (10 ms frames)."""

    def __init__(self, source: rtc.AudioSource, log: Log):
        self.source, self.log = source, log
        self.queue: asyncio.Queue = asyncio.Queue()
        self.speaking = False
        self.task = asyncio.create_task(self._run())

    async def say(self, pcm: bytes, label: str) -> tuple[float, float]:
        done = asyncio.get_running_loop().create_future()
        await self.queue.put((pcm, label, done))
        return await done

    async def _run(self) -> None:
        silence = bytes(FRAME * 2)
        t_next = time.perf_counter()
        cur, label, fut, pos, t_start, last_loud = None, None, None, 0, 0.0, 0.0
        while True:
            if cur is None and not self.queue.empty():
                cur, label, fut = self.queue.get_nowait()
                pos, t_start, last_loud = 0, time.time(), time.time()
                self.speaking = True
                self.log("user_speech_start", label=label)
            if cur is not None:
                chunk = cur[pos : pos + FRAME * 2]
                pos += FRAME * 2
                if len(chunk) < FRAME * 2:
                    chunk = chunk + bytes(FRAME * 2 - len(chunk))
                if np.abs(np.frombuffer(chunk, dtype=np.int16)).max(initial=0) > 400:
                    last_loud = time.time() + 0.01
                if pos >= len(cur):
                    self.speaking = False
                    self.log("user_speech_end", label=label, speech_end=round(last_loud, 3))
                    if not fut.done():
                        fut.set_result((t_start, last_loud))
                    cur = None
            else:
                chunk = silence
            frame = rtc.AudioFrame(chunk, RATE, 1, FRAME)
            await self.source.capture_frame(frame)
            t_next += 0.01
            delay = t_next - time.perf_counter()
            if delay > 0:
                await asyncio.sleep(delay)


class Ear:
    """Agent audio on/off from the received track's energy."""

    def __init__(self, log: Log):
        self.log = log
        self.on = False
        self.last_on = 0.0
        self.run_start = 0.0  # start of the current stretch of speech (sentence gaps under 0.8 s don't end it)
        self.last_off = time.time()
        self.changed = asyncio.Event()

    async def listen(self, track: rtc.Track) -> None:
        stream = rtc.AudioStream(track, sample_rate=RATE, num_channels=1)
        quiet_since = None
        async for ev in stream:
            a = np.frombuffer(ev.frame.data, dtype=np.int16).astype(np.float32)
            rms = float(np.sqrt(np.mean(a * a))) if a.size else 0.0
            now = time.time()
            if rms >= ON_RMS:
                quiet_since = None
                if not self.on:
                    if now - self.last_off > 0.8:
                        self.run_start = now
                    self.on, self.last_on = True, now
                    self.log("agent_audio_on")
                    self.changed.set()
            elif self.on:
                quiet_since = quiet_since or now
                if now - quiet_since >= OFF_HOLD:
                    self.on, self.last_off = False, quiet_since
                    self.log("agent_audio_off", at=round(quiet_since, 3))
                    self.changed.set()


class Reader:
    """The reading device on the project WebSocket."""

    def __init__(self, lh: Learnhub, log: Log, source: str, page: int):
        self.lh, self.log = lh, log
        self.view = {"source": source, "page": page, "visible_pages": [page],
                     "visible": [{"page": page, "top": 0.0, "bottom": 1.0}]}  # fmt: skip
        self.open_turns: set[str] = set()
        self.chat_id: str | None = None
        self.done_turns: list[dict] = []

    async def handle(self, msg: dict) -> dict:
        t, p = msg.get("type"), msg.get("payload") or {}
        if t == "get_view_state":
            self.log("tool_get_view_state")
            return self.view
        if t in ("navigate", "highlight", "annotate", "clear_annotations"):
            self.log(f"tool_{t}", page=p.get("page"), quote=(p.get("quote") or "")[:80], source=p.get("source"),
                     items=len(p.get("items") or []))  # fmt: skip
            if t == "navigate" and p.get("page"):
                self.set_page(int(p["page"]))  # the reader moved: it reports its new view
            return {"ok": True, "annotation_id": f"ann_{secrets.token_hex(4)}"} if t == "highlight" else {"ok": True}
        raise ValueError(f"unsupported {t}")

    def set_page(self, page: int, push: bool = True) -> None:
        self.view = {**self.view, "page": page, "visible_pages": [page],
                     "visible": [{"page": page, "top": 0.0, "bottom": 1.0}]}  # fmt: skip
        if push:
            asyncio.create_task(self.lh.request("view_state", self.view))

    def on_event(self, type_: str, p: dict) -> None:
        if self.chat_id and p.get("chat_id") != self.chat_id:  # other calls in the same project
            return
        if type_ in ("chat_delta", "chat_tool", "chat_steer"):
            self.open_turns.add(p.get("turn_id"))
        if type_ == "chat_tool":
            self.log("chat_tool", name=p.get("name"), status=p.get("status"), offset=p.get("offset"),
                     turn=p.get("turn_id"))  # fmt: skip
        elif type_ == "chat_done":
            self.open_turns.discard(p.get("turn_id"))
            m = p.get("message") or {}
            self.done_turns.append(m)
            self.log("chat_done", turn=p.get("turn_id"), text=m.get("text"), stopped=m.get("stopped"),
                     spoken=m.get("spoken"), cost=m.get("cost"), model=m.get("model"),
                     tools=[(x.get("name"), x.get("status"), (x.get("args") or {}).get("page")) for x in
                            m.get("tools") or []])  # fmt: skip
        elif type_ == "chat_steer":
            self.log("chat_steer", turn=p.get("turn_id"), text=(p.get("message") or {}).get("text"))


class ReaderConn(Learnhub):
    """Learnhub socket that answers client tool requests with the Reader."""

    book: Reader | None = None

    async def _read(self) -> None:
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                mid = msg.get("id") or ""
                if "ok" in msg and "type" not in msg:
                    fut = self.waiting.get(mid)
                    if fut and not fut.done():
                        fut.set_result(msg)
                    continue
                if mid:
                    asyncio.create_task(self._answer(mid, msg))
                    continue
                for fn in list(self.listeners):
                    fn(msg.get("type", ""), msg.get("payload") or {})
        finally:
            self.closed.set()

    async def _answer(self, mid: str, msg: dict) -> None:
        try:
            res = await self.book.handle(msg)
            out = {"id": mid, "ok": True, "result": res}
        except Exception as e:
            out = {"id": mid, "ok": False, "error": {"code": "client", "message": str(e)}}
        await self.ws.send(json.dumps(out))


class Sim:
    def __init__(self, a):
        self.a = a
        self.log = Log(a.log)
        self.voice = Voice(Path(a.cache), a.tts)
        self.room: rtc.Room | None = None  # made inside the running loop (it binds to the loop it is made in)
        self.ear = Ear(self.log)

    def token(self) -> str:
        meta = json.dumps({"project": self.a.project, "chat_id": self.a.chat, "device": self.a.device,
                           "call_id": f"call_{secrets.token_hex(6)}"})  # fmt: skip
        room = f"lh-{self.a.project}-{self.a.chat}-{secrets.token_hex(3)}"
        self.call_meta = json.loads(meta)
        return (api.AccessToken(os.environ["LIVEKIT_API_KEY"], os.environ["LIVEKIT_API_SECRET"])
                .with_identity(f"sim-{secrets.token_hex(3)}").with_name("learner").with_metadata(meta)
                .with_grants(api.VideoGrants(room_join=True, room=room))
                .with_room_config(api.RoomConfiguration(agents=[api.RoomAgentDispatch(
                    agent_name=os.environ.get("LEARNHUB_VOICE_AGENT_NAME", "learnhub-voice"), metadata=meta)]))
                .to_jwt())  # fmt: skip

    async def run(self, script: dict) -> None:
        a = self.a
        lh = ReaderConn(os.environ.get("LEARNHUB_API_URL", "http://api:8000"),
                        os.environ["LEARNHUB_VOICE_WORKER_TOKEN"], a.project, device=a.device)  # fmt: skip
        reader = Reader(lh, self.log, script.get("source", a.source), int(script.get("page", 1)))
        lh.book = reader
        reader.chat_id = a.chat
        await lh.connect()
        await lh.request("hello", {"device": a.device, "kind": "web"})
        await lh.request("view_state", reader.view)
        lh.on_event(reader.on_event)
        self.reader = reader
        self.room = rtc.Room()

        @self.room.on("track_subscribed")
        def _sub(track, pub, participant):
            if track.kind == rtc.TrackKind.KIND_AUDIO:
                self.log("agent_track", identity=participant.identity)
                asyncio.create_task(self.ear.listen(track))

        await self.room.connect(os.environ["LIVEKIT_URL"], self.token())
        self.t_start = time.time()
        self.log("joined", room=self.room.name, meta=self.call_meta)
        src = rtc.AudioSource(RATE, 1)
        self.mic = Mic(src, self.log)  # feeding silence already: publishing waits for audio
        track = rtc.LocalAudioTrack.create_audio_track("mic", src)
        await self.room.local_participant.publish_track(
            track, rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
        )
        self.log("published")
        # the agent must join (a worker that isn't registered yet never gets the job: fail fast)
        for _ in range(200):
            if any(p.kind == rtc.ParticipantKind.PARTICIPANT_KIND_AGENT
                   for p in self.room.remote_participants.values()):  # fmt: skip
                break
            await asyncio.sleep(0.1)
        else:
            self.log("no_agent")
            raise SystemExit("no agent joined the room within 20 s")
        await self.wait_quiet(quiet=1.5, timeout=8)  # its greeting, if any (the cascade has none)
        steps = script["steps"]
        if a.only:
            lo, _, hi = a.only.partition("-")
            steps = steps[int(lo) : int(hi or lo) + 1]
        t_end = time.time() + a.max_minutes * 60
        pad = next((j for j, st in enumerate(steps) if "pad_to_minutes" in st), None)
        for i, st in enumerate(steps):
            if time.time() > t_end:
                self.log("time_limit")
                break
            late = pad is not None and time.time() - self.t_start >= float(steps[pad]["pad_to_minutes"]) * 60
            if pad is not None and i < pad and late:  # out of time before the checks: go to them
                self.log("skipped", i=i, id=st.get("id"))
                continue
            await self.step(i, st)
        await asyncio.sleep(2)
        self.log("sim_end", tts_cost=round(self.voice.cost, 5))
        await self.room.disconnect()
        await asyncio.sleep(3)  # the worker's hang-up hooks
        await lh.close()

    async def utter(self, st: dict) -> tuple[float, float]:
        parts = st["say"] if isinstance(st["say"], list) else [st["say"]]
        pcm = b""
        for part in parts:
            if isinstance(part, dict) and "pause" in part:
                pcm += bytes(int(RATE * float(part["pause"])) * 2)
            else:
                pcm += await self.voice.pcm(str(part), st.get("voice"))
        text = " ".join(p for p in parts if isinstance(p, str))
        return await self.mic.say(pcm, text)

    async def step(self, i: int, st: dict) -> None:
        self.log("step", i=i, id=st.get("id"), kind=st.get("test"), say=st.get("say"), scroll=st.get("scroll"))
        if "pad_to_minutes" in st:  # idle (as a learner reading) until this many minutes into the call
            left = self.t_start + float(st["pad_to_minutes"]) * 60 - time.time()
            self.log("pad", seconds=round(max(0.0, left), 1))
            if left > 0:
                await asyncio.sleep(left)
        if "sleep" in st:
            await asyncio.sleep(float(st["sleep"]))
        if "scroll" in st and "say" not in st:
            if st.get("after_audio"):
                await self.wait_audio_on(timeout=40)
                await asyncio.sleep(float(st["after_audio"]))
            self.reader.set_page(int(st["scroll"]))
            self.log("scroll", page=int(st["scroll"]))
            await self.wait_quiet(quiet=float(st.get("quiet", 3.0)), timeout=float(st.get("timeout", 45)))
            return
        if "barge_after" in st:
            # wait until the agent has been talking for `barge_after` seconds in one stretch (not a short
            # acknowledgement), then talk over it
            end = time.time() + 90
            while time.time() < end and not (
                self.ear.on and time.time() - self.ear.run_start >= float(st["barge_after"])
            ):
                await asyncio.sleep(0.05)
            self.log("barge", agent_on=self.ear.on, run=round(time.time() - self.ear.run_start, 2))
        if "say" in st:
            t0, t1 = await self.utter(st)
            self.log("said", i=i, start=round(t0, 3), end=round(t1, 3), text=st["say"])
        if st.get("wait", "reply") == "reply":
            await self.wait_quiet(quiet=float(st.get("quiet", 2.5)), timeout=float(st.get("timeout", 60)))

    async def wait_audio_on(self, timeout: float) -> None:
        end = time.time() + timeout
        while not self.ear.on and time.time() < end:
            self.ear.changed.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.ear.changed.wait(), timeout=0.2)

    async def wait_quiet(self, quiet: float, timeout: float) -> None:
        """Until the agent has spoken and then been silent for `quiet` seconds with no tutor turn open."""
        start = time.time()
        end = start + timeout
        heard = False
        while time.time() < end:
            await asyncio.sleep(0.1)
            if self.ear.on:
                heard = True
                continue
            idle = time.time() - max(self.ear.last_off, start)
            if heard and idle >= quiet and not self.reader.open_turns:
                return
        self.log("wait_timeout", heard=heard)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--script", required=True)
    p.add_argument("--project", required=True)
    p.add_argument("--chat", required=True)
    p.add_argument("--device", default="sim-reader")
    p.add_argument("--source", default="thinkpython")
    p.add_argument("--log", required=True)
    p.add_argument("--cache", default="/data/voice-logs/tts-cache")
    p.add_argument("--tts", default=os.environ.get("SIM_TTS", "hexgrad/kokoro-82m:af_heart"))
    p.add_argument("--only", default="", help="step range, e.g. 0-9")
    p.add_argument("--max-minutes", type=float, default=40)
    a = p.parse_args()
    if os.environ.get("SIM_DEBUG"):
        import faulthandler

        faulthandler.dump_traceback_later(float(os.environ["SIM_DEBUG"]), exit=True)
    script = yaml.safe_load(Path(a.script).read_text())
    asyncio.run(Sim(a).run(script))


if __name__ == "__main__":
    main()
