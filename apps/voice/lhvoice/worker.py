"""The voice worker: a LiveKit Agents server that the learnhub api dispatches into each call's room.

Run: `python -m lhvoice.worker start` (LiveKit's CLI; `download-files` fetches the VAD and turn-detector models).
Environment: LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET (the self-hosted server), LEARNHUB_API_URL
(http://api:8000), LEARNHUB_VOICE_WORKER_TOKEN, OPENROUTER_API_KEY, PHONIC_API_KEY, LEARNHUB_VOICE_CONFIG.

Job metadata (set by the api's token, server voice.py): {project, chat_id, device, call_id}. voice.yaml is read for
every call, so switching cascade <-> realtime or a provider applies from the next call.
"""

from __future__ import annotations

import asyncio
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


server.setup_fnc = prewarm


def _stt_tts(call: Call):
    c = call.cfg.cascade
    sp, sm = c.stt_parts()
    tp, tm, tv = c.tts_parts()
    key = os.environ.get("OPENROUTER_API_KEY", "")
    if sp == "openrouter":
        from .openrouter import STT

        stt = STT(api_key=key, model=sm, language=c.language, on_usage=call.usage)
    elif sp == "deepgram":  # untested: no key
        from livekit.plugins import deepgram

        stt = deepgram.STT(model=sm or "nova-3", language=c.language)
    elif sp == "soniox":  # untested: no key
        from livekit.plugins import soniox

        stt = soniox.STT()
    else:
        raise ValueError(f"unknown stt provider {sp!r}")
    if tp == "openrouter":
        from .openrouter import TTS

        tts = TTS(api_key=key, model=tm, voice=tv, on_usage=call.usage)
    elif tp == "cartesia":  # untested: no key
        from livekit.plugins import cartesia

        tts = cartesia.TTS(model=tm or "sonic-3", voice=tv or None)
    elif tp == "elevenlabs":  # untested: no key
        from livekit.plugins import elevenlabs

        tts = elevenlabs.TTS(model=tm or "eleven_flash_v2_5", voice_id=tv or None)
    else:
        raise ValueError(f"unknown tts provider {tp!r}")
    return stt, tts


@server.rtc_session(agent_name=AGENT_NAME)
async def entrypoint(ctx: JobContext) -> None:
    meta = json.loads(ctx.job.metadata or "{}")
    cfg = cfgmod.load()
    project, chat_id, device = meta["project"], meta["chat_id"], meta["device"]
    call_id = meta.get("call_id") or f"call_{int(time.time())}"
    lh = Learnhub(os.environ.get("LEARNHUB_API_URL", "http://api:8000"),
                  os.environ["LEARNHUB_VOICE_WORKER_TOKEN"], project)  # fmt: skip
    await lh.connect()
    call = Call(lh=lh, cfg=cfg, project=project, chat_id=chat_id, device=device, call_id=call_id)
    call.log("call_start", mode=cfg.mode, provider=cfg.provider, chat=chat_id, device=device, room=ctx.room.name,
             tutor_model=call.tutor_model)  # fmt: skip
    await ctx.connect()
    call.view.start()

    if cfg.mode == "realtime":
        from .realtime import RealtimeAgent, build_model, history_lines, seed_text

        agent = RealtimeAgent(call, seed=await seed_text(call))
        session = AgentSession(llm=build_model(call))
        agent.session_ref = session
        call.view.listeners.append(agent.on_view)
        session.on("agent_state_changed", lambda ev: agent.on_agent_state(ev.old_state, ev.new_state))
    else:
        from .cascade import CascadeAgent, PlaceholderLLM
        from .turn import turn_detector

        c = cfg.cascade
        stt, tts = _stt_tts(call)
        agent = CascadeAgent(call)
        vad = ctx.proc.userdata.get("vad") or silero.VAD.load()
        if c.vad:
            vad = silero.VAD.load(**{k: v for k, v in c.vad.items()})
        session = AgentSession(
            stt=stt, vad=vad, tts=tts, llm=PlaceholderLLM(),
            turn_handling={
                "turn_detection": turn_detector(c),
                "endpointing": c.endpointing,
                "interruption": {"mode": "vad", **c.interruption},
                "preemptive_generation": {"enabled": False},  # it would send chat_send before the turn ends
            },
            user_away_timeout=None,
        )  # fmt: skip
        session.on("conversation_item_added", lambda ev: agent.on_item(ev.item))
        call.view.listeners.append(lambda old, new: agent.on_view(session, old, new))

    def on_cap(msg: str) -> None:
        call.log("cost_cap", message=msg)
        session.say("The cost cap is reached, so I'm hanging up.")
        asyncio.get_running_loop().call_later(4, lambda: asyncio.ensure_future(ctx.room.disconnect()))

    call.on_cap = on_cap
    session.on("agent_state_changed", lambda ev: call.log("agent_state", state=ev.new_state))
    session.on("user_state_changed", lambda ev: call.log("user_state", state=ev.new_state))
    session.on("user_input_transcribed",
               lambda ev: call.log("transcript", final=ev.is_final, text=ev.transcript))  # fmt: skip
    session.on("metrics_collected", lambda ev: call.log("metrics", **_metrics(ev.metrics)))
    session.on("conversation_item_added", lambda ev: call.log(
        "item", role=getattr(ev.item, "role", None), text=(getattr(ev.item, "text_content", "") or "")[:300],
        interrupted=getattr(ev.item, "interrupted", None)))  # fmt: skip

    started = time.time()

    async def shutdown() -> None:
        dur = time.time() - started
        call.log("call_end", seconds=round(dur, 1))
        if cfg.mode == "realtime":
            minutes = dur / 60
            call.usage("realtime", f"phonic/{cfg.realtime.model}", round(minutes * PHONIC_PER_MIN, 4), "estimate",
                       seconds=round(dur, 1))  # fmt: skip
            try:
                lines = history_lines(session)
                rec = {**call.call_record(), "ended": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                await lh.request("voice_append", {"chat_id": chat_id, "call": rec, "messages": lines}, timeout=30)
            except Exception as e:
                log.warning("voice_append failed: %s", e)
        await asyncio.sleep(0.5)
        await lh.close()

    ctx.add_shutdown_callback(shutdown)
    await session.start(agent=agent, room=ctx.room)
    if cfg.mode == "realtime":
        # Phonic bills per minute: report the running minutes so the caps also stop a long call
        async def meter() -> None:
            while True:
                await asyncio.sleep(60)
                call.log("meter", minutes=round((time.time() - started) / 60, 2))

        asyncio.create_task(meter())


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
