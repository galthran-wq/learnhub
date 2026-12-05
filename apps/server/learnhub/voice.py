"""Voice calls (spike S9, research note 2026-12-04-voice-mode): LiveKit room tokens and the voice worker's hooks.

- `POST /api/p/{p}/voice/token {chat_id?, device}` -> `{url, token, room, chat_id, mode, provider}`: a LiveKit token
  for one call. One call = one chat: without `chat_id` a new chat is created; with one, the call continues it. The
  token dispatches the voice worker (agent `voice_agent_name`) into the room with `{project, chat_id, device}` as
  its job metadata, so the worker's tutor turns go to that chat and its client tools to that device.
- The worker connects to the project WebSocket with `voice_worker_token` like any device (`kind: "voice-worker"`)
  and sends `chat_send` with `voice: {...}` (harness.py). Three requests are only for it: `voice_usage` (one ledger
  line per ASR / TTS / realtime charge) and `voice_append` (the realtime voice layer's own small-talk lines, stored
  in the chat at hang-up in one commit) and `voice_context` (the chat summary and last messages, to seed it).
- The learner's voice settings (usersettings.py, the Settings page) go into the job metadata as `voice`, on top of
  voice.yaml (the defaults), so a change applies from the next call. `GET /api/voice/voices` lists the TTS voices.
- Sentence-gated visual tools: a voice turn's `navigate` / `highlight` / `annotate` / `clear_annotations` /
  `walkthrough_step` waits (at most `voice_gate_max_hold`) until the worker reports, with `voice_playhead`, that the
  speech has reached the sentence before the call (`at`: the call's place in the turn's streamed text). So the page
  moves when the tutor starts saying the sentence that leads to it, not when the model wrote it. Every gated call is
  announced with a `voice_gate` event (`waited`, `forced`), which the worker uses to drop speech the screen has left.

The LiveKit JWT is HS256 with the API key as issuer (LiveKit's access token format), built here without a client
library.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from pathlib import Path

import httpx

from .hub import Conn, ToolError
from .tutor import chats as chatmod
from .usersettings import UserSettings, voice_defaults
from .util import now_iso

WORKER_SESSION = "voice-worker"
TOKEN_TTL = 6 * 3600
USAGE_KINDS = {"stt", "tts", "realtime"}
GATED = {"navigate", "highlight", "annotate", "clear_annotations", "walkthrough_step"}  # what moves the screen
VOICES_TTL = 600.0
# ElevenLabs' default ("premade") voices, usable with any key: the list when the key may not read the voice library
PREMADE = [
    {"id": i, "name": n, "labels": {"gender": g, "accent": a}}
    for i, n, g, a in (
        ("21m00Tcm4TlvDq8ikWAM", "Rachel", "female", "American"),
        ("EXAVITQu4vr4xnSDxMaL", "Sarah", "female", "American"),
        ("FGY2WhTYpPnrIDTdsKH5", "Laura", "female", "American"),
        ("XrExE9yKIg1WjnnlVkGX", "Matilda", "female", "American"),
        ("cgSgspJ2msm6clMCkdW9", "Jessica", "female", "American"),
        ("pFZP5JQG7iQjIQuC4Bku", "Lily", "female", "British"),
        ("Xb7hH8MSUJpSbSDYk0k2", "Alice", "female", "British"),
        ("XB0fDUnXU5powFXDhCwa", "Charlotte", "female", "Swedish"),
        ("9BWtsMINqrJLrRacOk9x", "Aria", "female", "American"),
        ("SAz9YHcvj6GT2YYXdXww", "River", "neutral", "American"),
        ("pNInz6obpgDQGcFmaJgB", "Adam", "male", "American"),
        ("nPczCjzI2devNBz1zQrb", "Brian", "male", "American"),
        ("cjVigY5qzO86Huf0OWal", "Eric", "male", "American"),
        ("iP95p4xoKVk53GoZ742B", "Chris", "male", "American"),
        ("TX3LPaxmHKxFdv7VOQHJ", "Liam", "male", "American"),
        ("bIHbv24MWmeRgasZH58o", "Will", "male", "American"),
        ("CwhRBWXzGAHq8TQ4Fs17", "Roger", "male", "American"),
        ("JBFqnCBsd6RMkjVDRZzb", "George", "male", "British"),
        ("onwK4e9ZLuTAKqWW03F9", "Daniel", "male", "British"),
        ("N2lVS1w4EtoT3dr4eOWO", "Callum", "male", "Transatlantic"),
    )
]


class Playhead:
    """How far the speech of one voice turn has got: `heard` = the place in the turn's streamed text up to which
    everything that will be spoken has started playing."""

    def __init__(self) -> None:
        self.heard = 0
        self.changed = asyncio.Event()

    def advance(self, n: int) -> None:
        if n > self.heard:
            self.heard = n
            self.changed.set()
            self.changed = asyncio.Event()


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def livekit_jwt(api_key: str, api_secret: str, claims: dict, ttl: int = TOKEN_TTL) -> str:
    now = int(time.time())
    body = {**claims, "iss": api_key, "nbf": now - 5, "exp": now + ttl}
    head = _b64(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    payload = _b64(json.dumps(body, separators=(",", ":")).encode())
    sig = hmac.new(api_secret.encode(), f"{head}.{payload}".encode(), hashlib.sha256).digest()
    return f"{head}.{payload}.{_b64(sig)}"


def read_config(path: Path | None, mode: str | None = None) -> dict:
    """mode and provider from voice.yaml (a tiny reader: top-level `mode:` and the `<mode>:` block's `provider:`);
    `mode` reads another mode's block (the learner's setting)."""
    out = {"mode": mode or "cascade", "provider": "unknown"}
    if not path or not Path(path).is_file():
        return out
    text = Path(path).read_text(encoding="utf-8", errors="replace")
    m = re.search(r"^mode:\s*([A-Za-z_-]+)", text, re.M)
    if m and not mode:
        out["mode"] = m.group(1)
    block = re.search(rf"^{re.escape(out['mode'])}:\s*\n((?:[ \t]+.*\n?|\s*\n)*)", text, re.M)
    if block:
        p = re.search(r"^[ \t]+(?:provider|stt):\s*['\"]?([^'\"\n#]+)", block.group(1), re.M)
        if p:
            out["provider"] = p.group(1).strip()
    return out


class Voice:
    def __init__(self, state):
        self.st = state
        self.s = state.s
        state.hub.on("voice_usage", self.on_usage)
        state.hub.on("voice_append", self.on_append)
        state.hub.on("voice_context", self.on_context)
        state.hub.on("voice_playhead", self.on_playhead)
        self.settings = UserSettings(state.s.data_dir)
        self.playheads: dict[tuple[str, str, str], Playhead] = {}
        self._voices: tuple[float, list[dict]] | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.s.livekit_url and self.s.livekit_api_key and self.s.livekit_api_secret)

    def status(self) -> dict:
        out = {"enabled": self.enabled, **read_config(self.s.voice_config)}
        mode = self.settings.voice().get("mode")
        if mode and mode != out["mode"]:
            out["mode"] = mode
            out["provider"] = read_config(self.s.voice_config, mode)["provider"]
        return out

    def defaults(self) -> dict:
        return voice_defaults(self.s.voice_config)

    async def voices(self) -> list[dict]:
        """The ElevenLabs voices this key can use (cached for ten minutes)."""
        if not self.s.elevenlabs_api_key:
            raise LookupError("no ElevenLabs key on the server")
        if self._voices and time.monotonic() - self._voices[0] < VOICES_TTL:
            return self._voices[1]
        out: list[dict] = []
        token = None
        async with httpx.AsyncClient(base_url="https://api.elevenlabs.io", timeout=15,
                                     headers={"xi-api-key": self.s.elevenlabs_api_key}) as c:  # fmt: skip
            for _ in range(5):
                params = {"page_size": 100, **({"next_page_token": token} if token else {})}
                r = await c.get("/v2/voices", params=params)
                if r.status_code in (401, 403) and "voices_read" in r.text:
                    # a key restricted to speech (no voices_read permission): ElevenLabs' default voices
                    self._voices = (time.monotonic(), PREMADE)
                    return PREMADE
                if r.status_code != 200:
                    raise LookupError(f"ElevenLabs answered {r.status_code}")
                d = r.json()
                for v in d.get("voices") or []:
                    item = {"id": v.get("voice_id"), "name": v.get("name") or v.get("voice_id")}
                    if v.get("description"):
                        item["description"] = str(v["description"])[:200]
                    if v.get("preview_url"):
                        item["preview_url"] = v["preview_url"]
                    labels = {k: v["labels"][k] for k in ("gender", "accent", "age", "use_case")
                              if isinstance(v.get("labels"), dict) and v["labels"].get(k)}  # fmt: skip
                    if labels:
                        item["labels"] = labels
                    if item["id"]:
                        out.append(item)
                token = d.get("next_page_token")
                if not d.get("has_more") or not token:
                    break
        out.sort(key=lambda x: x["name"].lower())
        self._voices = (time.monotonic(), out)
        return out

    def is_worker_token(self, token: str | None) -> bool:
        want = self.s.voice_worker_token
        return bool(want and token and len(want) >= 16 and hmac.compare_digest(want, token))

    async def token(self, ws, chat_id: str | None, device: str) -> dict:
        if not self.enabled:
            raise LookupError("voice is not configured")
        tutor = self.st.tutor
        if chat_id:
            if chatmod.load(ws, chat_id) is None:  # an id the panel made up for a chat not sent yet: create it
                chat = chatmod.Chat(id=chat_id, title="New chat", model=tutor.models.default())
                await ws.put(chatmod.chat_path(chat_id), chat.dumps(), if_none_match="*")
        else:
            chat_id = (await tutor.create_chat(ws)).id
        call_id = "call_" + secrets.token_hex(6)
        room = f"lh-{ws.project}-{chat_id}-{call_id[5:]}"
        meta_d = {"project": ws.project, "chat_id": chat_id, "device": device, "call_id": call_id}
        prefs = {k: v for k, v in self.settings.voice().items() if v is not None}
        if prefs:  # the learner's voice settings, on top of the worker's voice.yaml
            meta_d["voice"] = prefs
        meta = json.dumps(meta_d)
        claims = {
            "sub": f"learner-{secrets.token_hex(4)}",
            "name": "learner",
            "metadata": meta,
            "video": {"roomJoin": True, "room": room, "canPublish": True, "canSubscribe": True, "canPublishData": True},
            "roomConfig": {"agents": [{"agentName": self.s.voice_agent_name, "metadata": meta}]},
        }
        tok = livekit_jwt(self.s.livekit_api_key, self.s.livekit_api_secret, claims)
        return {"url": self.s.livekit_url, "token": tok, "room": room, "chat_id": chat_id, "call_id": call_id,
                **{k: v for k, v in self.status().items() if k != "enabled"}}  # fmt: skip

    # ------------------------------------------------------------------------------------- sentence-gated tools
    async def gate(self, project: str, chat_id: str, turn_id: str, name: str, at: int, text: str, emit) -> None:
        """Hold a visual client tool of a voice turn until its sentence starts playing (see the module doc)."""
        need = len(text[:at].rstrip())  # the speech must reach the end of what the tutor said before the call
        ph = self.playheads.setdefault((project, chat_id, turn_id), Playhead())
        t0 = time.monotonic()
        forced = False
        while ph.heard < need:
            if not self.worker_connected(project):  # the call ended (hang-up, app in the background): no speech
                forced = True
                break
            left = self.s.voice_gate_max_hold - (time.monotonic() - t0)
            if left <= 0:
                forced = True
                break
            try:
                await asyncio.wait_for(ph.changed.wait(), left)
            except TimeoutError:
                forced = True
                break
        await emit("voice_gate", {"chat_id": chat_id, "turn_id": turn_id, "name": name, "at": at, "need": need,
                                  "heard": ph.heard, "waited": round(time.monotonic() - t0, 3),
                                  "forced": forced})  # fmt: skip

    def worker_connected(self, project: str) -> bool:
        """A voice worker is on the project's socket (a call is live)."""
        return any(c.session_id == WORKER_SESSION for c in self.st.hub.conns.get(project, {}).values())

    def turn_ended(self, project: str, chat_id: str, turn_id: str) -> None:
        self.playheads.pop((project, chat_id, turn_id), None)

    async def on_playhead(self, conn: Conn, p: dict) -> dict:
        """{chat_id, turn_id, heard}: the worker's speech has started everything up to `heard` (streamed text)."""
        self._worker(conn)
        key = (conn.project, str(p.get("chat_id") or ""), str(p.get("turn_id") or ""))
        if key[2] not in {r.turn_id for k, r in self.st.tutor.running.items() if k[0] == key[0]}:
            return {"ok": False}  # a turn that has ended: nothing waits on it
        heard = p.get("heard")
        if isinstance(heard, int) and heard >= 0:
            self.playheads.setdefault(key, Playhead()).advance(heard)
        return {"ok": True}

    # ------------------------------------------------------------------------------------- worker-only requests
    def _worker(self, conn: Conn) -> None:
        if conn.session_id != WORKER_SESSION:
            raise ToolError("forbidden", "voice worker only")

    async def on_context(self, conn: Conn, p: dict) -> dict:
        """What a realtime voice layer is seeded with: {chat_id, last?} -> {title, summary?, messages: [{role,
        text}]} (the chat's latest summary and its last `last` messages, default 10, text clipped)."""
        self._worker(conn)
        chat = chatmod.load(self.st.workspace(conn.project), str(p.get("chat_id") or ""))
        if chat is None:
            raise ToolError("not_found", "no such chat")
        n = max(0, min(int(p.get("last") or 10), 40))
        msgs = [m for m in chat.messages if m.get("text")][-n:] if n else []
        summ = chat.latest("summary")
        return {"title": chat.title, "summary": summ["text"] if summ else None,
                "messages": [{"role": m["role"], "text": m["text"][:1500]} for m in msgs]}  # fmt: skip

    async def on_usage(self, conn: Conn, p: dict) -> dict:
        """One ledger line for a voice charge: {kind: stt|tts|realtime, model, chat_id?, call_id?, seconds?, chars?,
        cost, cost_source?}. Replies with the totals and whether a cap is reached (the worker hangs up then)."""
        self._worker(conn)
        kind = str(p.get("kind") or "")
        if kind not in USAGE_KINDS:
            raise ToolError("bad_request", "kind must be stt, tts or realtime")
        entry = {"project": conn.project, "kind": f"voice_{kind}", "model": str(p.get("model") or "")[:120],
                 "cost": round(float(p.get("cost") or 0), 6),
                 "cost_source": str(p.get("cost_source") or "provider")[:20]}  # fmt: skip
        for k in ("chat_id", "call_id"):
            if isinstance(p.get(k), str):
                entry["chat" if k == "chat_id" else "call"] = p[k][:64]
        for k in ("seconds", "chars", "requests"):
            if isinstance(p.get(k), int | float):
                entry[k] = round(float(p[k]), 3) if k == "seconds" else int(p[k])
        ledger = self.st.tutor.ledger
        ledger.add(entry)
        try:
            ledger.check()
            capped = None
        except Exception as e:
            capped = str(e)
        return {"totals": ledger.totals(), "cap_reached": capped}

    async def on_append(self, conn: Conn, p: dict) -> dict:
        """The realtime voice layer's own lines (small talk the tutor didn't answer), stored at hang-up:
        {chat_id, call: {id, mode, provider, started, ended?}, messages: [{role, text, at?, tools?}]} -> one commit."""
        self._worker(conn)
        chat_id = p.get("chat_id")
        msgs = p.get("messages") if isinstance(p.get("messages"), list) else []
        if not isinstance(chat_id, str) or not msgs:
            return {"stored": 0}
        ws = self.st.workspace(conn.project)
        call = p.get("call") if isinstance(p.get("call"), dict) else {}
        via = f"realtime:{str(call.get('provider') or 'unknown')[:40]}"
        tutor = self.st.tutor
        key = (conn.project, chat_id)
        cur = tutor.running.get(key)
        if cur is not None:  # never interleave with a running turn's file write
            import asyncio

            await asyncio.wait([cur.task])
        async with ws.ai_turn(f"voice call {str(call.get('id') or '')}".strip()) as turn:
            chat = chatmod.load(ws, chat_id)
            if chat is None:
                raise ToolError("not_found", "no such chat")
            n = 0
            for m in msgs[:500]:
                if not isinstance(m, dict) or m.get("role") not in ("user", "assistant") or not m.get("text"):
                    continue
                e = {"type": "message", "id": chatmod.new_msg_id("v"), "role": m["role"], "turn_id": "",
                     "text": str(m["text"])[:4000], "voice": True, "via": via,
                     "at": str(m.get("at") or now_iso())}  # fmt: skip
                if isinstance(m.get("tools"), list):
                    e["tools"] = m["tools"][:20]
                chat.entries.append(e)
                n += 1
            if call:
                chat.entries.append({"type": "call", **{k: call[k] for k in ("id", "mode", "provider", "started",
                                                                              "ended") if k in call}})  # fmt: skip
            await turn.put(chatmod.chat_path(chat_id), chat.dumps())
        return {"stored": n, "commit": turn.commit}
