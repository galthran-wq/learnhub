"""The voice worker: a LiveKit Agents server that the learnhub api dispatches into each call's room.

Run: `python -m lhvoice.worker start` (LiveKit's CLI; `download-files` fetches the VAD and turn-detector models).
Environment: LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET (the self-hosted server), LEARNHUB_API_URL
(http://api:8000), LEARNHUB_VOICE_WORKER_TOKEN, ELEVEN_API_KEY, OPENROUTER_API_KEY, PHONIC_API_KEY,
LEARNHUB_VOICE_CONFIG.

Job metadata (set by the api's token, server voice.py): {project, chat_id, device, call_id, voice?}. voice.yaml is read
for every call and the learner's settings (`voice`) are laid over it, so a change applies from the next call.
The agent participant publishes `lh.phase` (listening | thinking | speaking) for the call UI.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import time

from livekit.agents import AgentServer, AgentSession, JobContext, JobProcess, cli
from livekit.plugins import silero, turn_detector  # noqa: F401  (registers the model download)

from . import config as cfgmod
from .call import Call
from .learnhub import Learnhub

log = logging.getLogger("lhvoice")
AGENT_NAME = os.environ.get("LEARNHUB_VOICE_AGENT_NAME", "learnhub-voice")
PHONIC_PER_MIN = 0.07  # USD (research note §7); Phonic reports durations, not prices

server = AgentServer(num_idle_processes=int(os.environ.get("LEARNHUB_VOICE_IDLE_PROCS", "1")))


def prewarm(proc: JobProcess) -> None:
    proc.userdata["vad"] = silero.VAD.load()
    # imported here, not on the first call (it blocked the event loop for ~0.7 s there)
    from livekit.plugins.turn_detector import multilingual  # noqa: F401

    from . import cascade, turn  # noqa: F401


server.setup_fnc = prewarm


# USD estimates for ElevenLabs (it reports no prices; plan credits): Flash/Turbo TTS per character, Scribe realtime
# per second of audio. The ledger marks them "estimate".
EL_TTS_PER_CHAR = 0.05 / 1000
EL_STT_PER_SEC = 0.40 / 3600


def _one_stt(call: Call, spec: str, vad):
    c = call.cfg.cascade
    sp, sm = c.stt_parts(spec)
    lang = None if c.language == "auto" else c.language
    if sp == "elevenlabs":
        from livekit.plugins import elevenlabs

        # streaming (Scribe v2 realtime over a WebSocket); LiveKit's VAD commits the transcript at the end of speech
        kw = {"api_key": os.environ.get("ELEVEN_API_KEY", ""), "model": sm or "scribe_v2_realtime"}
        if lang:
            kw["language_code"] = lang
        return elevenlabs.STT(**kw)
    if sp == "openrouter":
        from livekit.agents import stt as lkstt

        from .openrouter import STT

        batch = STT(api_key=os.environ.get("OPENROUTER_API_KEY", ""), model=sm, language=lang or "en",
                    on_usage=call.usage)  # fmt: skip
        return lkstt.StreamAdapter(stt=batch, vad=vad)
    if sp == "deepgram":  # untested: no key
        from livekit.plugins import deepgram

        return deepgram.STT(model=sm or "nova-3", language=lang or "en")
    if sp == "soniox":  # untested: no key
        from livekit.plugins import soniox

        return soniox.STT()
    raise ValueError(f"unknown stt provider {sp!r}")


def _one_tts(call: Call, spec: str):
    c = call.cfg.cascade
    tp, tm, tv = c.tts_parts(spec)
    if tp == "elevenlabs":
        from livekit.plugins import elevenlabs

        kw = {
            "api_key": os.environ.get("ELEVEN_API_KEY", ""),
            "model": tm or "eleven_flash_v2_5",
            "auto_mode": True,
            "voice_settings": elevenlabs.VoiceSettings(stability=0.5, similarity_boost=0.75, speed=c.speed),
        }
        if tv:
            kw["voice_id"] = tv
        if c.language and c.language not in ("auto", "en"):
            kw["language"] = c.language
        return elevenlabs.TTS(**kw)
    if tp == "openrouter":
        from .openrouter import TTS

        return TTS(api_key=os.environ.get("OPENROUTER_API_KEY", ""), model=tm, voice=tv,
                   speed=c.speed if c.speed != 1.0 else None, on_usage=call.usage)  # fmt: skip
    if tp == "cartesia":  # untested: no key
        from livekit.plugins import cartesia

        return cartesia.TTS(model=tm or "sonic-3", voice=tv or None)
    raise ValueError(f"unknown tts provider {tp!r}")


def _has_key(spec: str) -> bool:
    env = {"elevenlabs": "ELEVEN_API_KEY", "openrouter": "OPENROUTER_API_KEY"}.get(spec.partition(":")[0])
    return not env or bool(os.environ.get(env))


_el_tts: tuple[float, bool] | None = None  # (checked at, allowed): the probe below, per worker process


async def _el_tts_allowed(call: Call, spec: str) -> bool:
    """Whether the ElevenLabs key may synthesize (an ElevenLabs key can be restricted to speech-to-text: then every
    sentence would first fail and retry before the fallback took over). One tiny request, remembered 10 minutes."""
    global _el_tts
    if _el_tts and time.monotonic() - _el_tts[0] < 600:
        return _el_tts[1]
    import httpx

    _, model, voice = call.cfg.cascade.tts_parts(spec)
    ok = True
    try:
        async with httpx.AsyncClient(timeout=8) as c:
            r = await c.post(f"https://api.elevenlabs.io/v1/text-to-speech/{voice or 'EXAVITQu4vr4xnSDxMaL'}",
                             params={"output_format": "pcm_16000"}, json={"text": ".", "model_id": model},
                             headers={"xi-api-key": os.environ.get("ELEVEN_API_KEY", "")})  # fmt: skip
        ok = r.status_code == 200
        if not ok:
            call.log("tts_unavailable", provider="elevenlabs", status=r.status_code, detail=r.text[:200])
    except httpx.HTTPError as e:  # unreachable now: let the FallbackAdapter decide per sentence
        call.log("tts_probe_failed", error=str(e)[:200])
        return True
    _el_tts = (time.monotonic(), ok)
    return ok


async def _stt_tts(call: Call, vad):
    """The configured STT (or its fallback when it has no key) and TTS with its fallback behind LiveKit's
    FallbackAdapter (it switches on the first error, e.g. a used-up ElevenLabs quota)."""
    from livekit.agents import tts as lktts

    c = call.cfg.cascade
    stts = [_one_stt(call, x, vad) for x in (c.stt, c.fallback_stt) if x and _has_key(x)][:1]
    specs = [x for x in (c.tts, c.fallback_tts) if x and _has_key(x)]
    if len(specs) > 1 and specs[0].startswith("elevenlabs:") and not await _el_tts_allowed(call, specs[0]):
        specs = specs[1:]
    ttss = [_one_tts(call, x) for x in specs]
    if not stts or not ttss:
        raise RuntimeError("no usable STT or TTS (missing keys?)")
    # STT: the first usable one, not a FallbackAdapter: the adapter only flushes when every STT in it can, and
    # ElevenLabs' realtime transcript is committed by that flush at the end of speech (manual commit)
    stt = stts[0]
    tts = ttss[0] if len(ttss) == 1 else lktts.FallbackAdapter(ttss, max_retry_per_tts=0)
    call.log("pipeline", stt=f"{type(stts[0]).__module__}.{type(stts[0]).__name__}", tts=specs)
    return stt, tts


def _el_usage(call: Call, m) -> None:
    """Ledger lines for ElevenLabs from LiveKit's metrics (the OpenRouter adapters report their own)."""
    md = getattr(m, "metadata", None)
    prov = (getattr(md, "model_provider", None) or getattr(m, "label", "") or "").lower()
    if "elevenlabs" not in prov:
        return
    model = getattr(md, "model_name", None) or "elevenlabs"
    if type(m).__name__ == "TTSMetrics" and m.characters_count:
        call.usage("tts", f"elevenlabs/{model}", round(m.characters_count * EL_TTS_PER_CHAR, 6), "estimate",
                   chars=m.characters_count)  # fmt: skip
    elif type(m).__name__ == "STTMetrics" and m.audio_duration:
        call.usage("stt", f"elevenlabs/{model}", round(m.audio_duration * EL_STT_PER_SEC, 6), "estimate",
                   seconds=round(m.audio_duration, 2))  # fmt: skip


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    meta = json.loads(ctx.job.metadata or "{}")
    cfg = cfgmod.apply_prefs(cfgmod.load(), meta.get("voice"))
    project, chat_id, device = meta["project"], meta["chat_id"], meta["device"]
    call_id = meta.get("call_id") or f"call_{int(time.time())}"
    lh = Learnhub(os.environ.get("LEARNHUB_API_URL", "http://api:8000"),
                  os.environ["LEARNHUB_VOICE_WORKER_TOKEN"], project)  # fmt: skip
    await lh.connect()
    call = Call(lh=lh, cfg=cfg, project=project, chat_id=chat_id, device=device, call_id=call_id)
    call.log("call_start", mode=cfg.mode, provider=cfg.provider, chat=chat_id, device=device, room=ctx.room.name,
             tutor_model=call.tutor_model, prefs=meta.get("voice"))  # fmt: skip
    await ctx.connect()
    if cfg.mode == "realtime":
        call.view.start()  # the realtime layer is told the page silently; the cascade's tutor reads it per turn

    started = time.time()
    history: list[dict] = []  # realtime: the voice layer's lines from sessions that ended (restarts)
    cur: dict = {}

    def wire(session: AgentSession) -> None:
        session.on("agent_state_changed", lambda ev: call.log("agent_state", state=ev.new_state))
        session.on("user_state_changed", lambda ev: call.log("user_state", state=ev.new_state))
        session.on("user_input_transcribed",
                   lambda ev: call.log("transcript", final=ev.is_final, text=ev.transcript))  # fmt: skip
        session.on("metrics_collected", lambda ev: (call.log("metrics", **_metrics(ev.metrics)),
                                                    _el_usage(call, ev.metrics)))  # fmt: skip
        session.on("conversation_item_added", lambda ev: call.log(
            "item", role=getattr(ev.item, "role", None), text=(getattr(ev.item, "text_content", "") or "")[:300],
            interrupted=getattr(ev.item, "interrupted", None)))  # fmt: skip

    if cfg.mode == "realtime":
        from .realtime import RealtimeAgent, build_model, history_lines, seed_text

        async def start_realtime(restart: int = 0) -> None:
            """A realtime session; when the provider drops it (S9: Phonic closed with a 4506 I/O timeout after a few
            minutes) a new one is started, seeded again from the chat, so the call goes on."""
            agent = RealtimeAgent(call, seed=await seed_text(call))
            session = AgentSession(llm=build_model(call))
            agent.session_ref = session
            cur.update(session=session, agent=agent)
            call.view.listeners[:] = [agent.on_view]
            session.on("agent_state_changed", lambda ev: agent.on_agent_state(ev.old_state, ev.new_state))
            wire(session)

            def on_close(ev) -> None:
                history.extend(history_lines(session))
                reason = str(getattr(ev, "reason", ""))
                call.log("session_close", reason=reason, error=str(getattr(ev, "error", "") or "")[:300])
                learner_here = any(p.kind != 4 for p in ctx.room.remote_participants.values())  # 4: agent
                if reason.lower().endswith("error") and learner_here and restart < 5:
                    call.log("session_restart", n=restart + 1)
                    asyncio.get_running_loop().create_task(start_realtime(restart + 1))

            session.on("close", on_close)
            await session.start(agent=agent, room=ctx.room)
            if restart:
                session.generate_reply(instructions="The connection dropped for a moment. Say in a few words that "
                                       "you're back and ask the learner to repeat their last question.")  # fmt: skip

        await start_realtime()
    else:
        from .cascade import CascadeAgent, PlaceholderLLM
        from .turn import turn_detector

        c = cfg.cascade
        vad = ctx.proc.userdata.get("vad") or silero.VAD.load()
        if c.vad:
            vad = silero.VAD.load(**{k: v for k, v in c.vad.items()})
        stt, tts = await _stt_tts(call, vad)
        agent = CascadeAgent(call)
        session = AgentSession(
            stt=stt, vad=vad, tts=tts, llm=PlaceholderLLM(), use_tts_aligned_transcript=False,
            turn_handling={
                "turn_detection": turn_detector(c),
                "endpointing": c.endpointing,
                "interruption": {"mode": "vad", **c.interruption},
                "preemptive_generation": {"enabled": False},  # it would send chat_send before the turn ends
            },
            user_away_timeout=None,
        )  # fmt: skip
        cur.update(session=session, agent=agent)
        session.on("conversation_item_added", lambda ev: agent.on_item(ev.item))
        wire(session)

        async def publish_phase() -> None:
            """`lh.phase` for the call UI: thinking while the tutor works silently, speaking while audio plays."""
            last = None
            while True:
                ph = agent.phase()
                if ph != last:
                    with contextlib.suppress(Exception):
                        await ctx.room.local_participant.set_attributes({"lh.phase": ph})
                        call.log("phase", phase=ph)
                        last = ph
                await asyncio.sleep(0.1)

        phase_task = asyncio.create_task(publish_phase())

        async def stop_phase() -> None:
            phase_task.cancel()

        ctx.add_shutdown_callback(stop_phase)

    def on_cap(msg: str) -> None:
        call.log("cost_cap", message=msg)
        cur["session"].say("The cost cap is reached, so I'm hanging up.")
        asyncio.get_running_loop().call_later(4, lambda: asyncio.ensure_future(ctx.room.disconnect()))

    call.on_cap = on_cap

    async def shutdown() -> None:
        dur = time.time() - started
        call.log("call_end", seconds=round(dur, 1))
        if cfg.mode == "realtime":
            secs, how = await phonic_seconds(started), "provider"
            if secs is None:  # Phonic's own durations unavailable: the call's wall-clock time
                secs, how = dur, "estimate"
            call.usage("realtime", f"phonic/{cfg.realtime.model}", round(secs / 60 * PHONIC_PER_MIN, 4), how,
                       seconds=round(secs, 1))  # fmt: skip
            try:
                lines = history + history_lines(cur["session"])
                rec = {**call.call_record(), "ended": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                await lh.request("voice_append", {"chat_id": chat_id, "call": rec, "messages": lines}, timeout=30)
            except Exception as e:
                log.warning("voice_append failed: %s", e)
        await asyncio.sleep(0.5)
        await lh.close()

    ctx.add_shutdown_callback(shutdown)
    if cfg.mode == "cascade":
        await cur["session"].start(agent=cur["agent"], room=ctx.room)


async def phonic_seconds(since: float) -> float | None:
    """Billed seconds of this call's Phonic conversations (a restart makes a new one), from Phonic's API."""
    try:
        from phonic import AsyncPhonic

        await asyncio.sleep(3)  # the last conversation's duration is set when it closes
        r = await AsyncPhonic(api_key=os.environ.get("PHONIC_API_KEY")).conversations.list()
        convs = [c for c in r.conversations if c.started_at and c.started_at.timestamp() >= since - 5]
        return sum((c.duration_ms or 0) for c in convs) / 1000 if convs else None
    except Exception as e:
        log.warning("phonic durations: %s", e)
        return None


def _metrics(m) -> dict:
    out = {"type": type(m).__name__}
    keys = ("ttft", "ttfb", "duration", "end_of_utterance_delay", "transcription_delay", "on_user_turn_completed_delay",
            "audio_duration", "characters_count", "speech_id")  # fmt: skip
    for k in keys:
        v = getattr(m, k, None)
        if v is not None:
            out[k] = round(v, 4) if isinstance(v, float) else v
    return out


if __name__ == "__main__":
    cli.run_app(server)
