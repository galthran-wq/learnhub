"""ASR and TTS over OpenRouter's audio endpoints (one key for the whole cascade).

- `POST /api/v1/audio/transcriptions` (multipart: model, file) -> `{text, usage: {seconds, cost}}`. Not streaming:
  LiveKit runs it per utterance behind Silero VAD (stt.StreamAdapter).
- `POST /api/v1/audio/speech` (JSON: model, voice, input, response_format=pcm) -> streamed 24 kHz mono s16le. The
  cost isn't in the response: it is looked up from `GET /api/v1/generation?id=<X-Generation-Id>` a few seconds later
  (estimated from the characters when that fails).

Every charge is reported through `on_usage(kind, model, cost, cost_source, seconds=…, chars=…)` (the ledger).
"""

from __future__ import annotations

import asyncio
import io
import logging
import time
import wave
from collections.abc import Callable

import httpx
from livekit import rtc
from livekit.agents import APIConnectionError, APIConnectOptions, APIStatusError, stt, tts, utils
from livekit.agents.types import DEFAULT_API_CONNECT_OPTIONS, NOT_GIVEN, NotGivenOr

log = logging.getLogger("lhvoice.openrouter")
BASE = "https://openrouter.ai/api/v1"
TTS_RATE = 24000
# USD per character when the generation lookup fails (measured 2026-12-04, see spikes/s9-voice/RESULTS.md)
TTS_CHAR_PRICE = {"x-ai/grok-voice-tts-1.0": 15e-6, "elevenlabs/eleven-flash-v2.5": 40e-6,
                  "hexgrad/kokoro-82m": 1e-6, "deepgram/aura-2": 30e-6}  # fmt: skip

UsageFn = Callable[..., None]


def _client(key: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url=BASE,
        headers={"Authorization": f"Bearer {key}", "X-Title": "learnhub"},
        timeout=httpx.Timeout(30.0, connect=10.0),
        limits=httpx.Limits(max_keepalive_connections=8, keepalive_expiry=120),
    )


def _wav(frames: list[rtc.AudioFrame]) -> bytes:
    frame = rtc.combine_audio_frames(frames)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(frame.num_channels)
        w.setsampwidth(2)
        w.setframerate(frame.sample_rate)
        w.writeframes(bytes(frame.data))
    return buf.getvalue()


class STT(stt.STT):
    def __init__(self, *, api_key: str, model: str, language: str = "en", on_usage: UsageFn | None = None):
        super().__init__(capabilities=stt.STTCapabilities(streaming=False, interim_results=False))
        self.model_id, self.language, self.on_usage = model, language, on_usage
        self._http = _client(api_key)

    @property
    def model(self) -> str:
        return self.model_id

    @property
    def provider(self) -> str:
        return "openrouter"

    async def _one(self, model: str, data: bytes, timeout: float) -> tuple[str, str]:
        t0 = time.perf_counter()
        try:
            r = await self._http.post("/audio/transcriptions", data={"model": model},
                                      files={"file": ("speech.wav", data, "audio/wav")}, timeout=timeout)  # fmt: skip
        except httpx.HTTPError as e:
            raise APIConnectionError(str(e)) from e
        if r.status_code != 200:
            raise APIStatusError(r.text[:300], status_code=r.status_code, body=r.text[:300])
        out = r.json()
        usage = out.get("usage") or {}
        log.info("stt %s %.0f ms: %r", model, (time.perf_counter() - t0) * 1000, (out.get("text") or "")[:80])
        if self.on_usage:
            self.on_usage("stt", model, float(usage.get("cost") or 0), "provider",
                          seconds=float(usage.get("seconds") or 0))  # fmt: skip
        return model, (out.get("text") or "").strip()

    async def _recognize_impl(self, buffer, *, language: NotGivenOr[str] = NOT_GIVEN,
                              conn_options: APIConnectOptions) -> stt.SpeechEvent:  # fmt: skip
        """`model` may list several models joined by `|`: they run in parallel and the first answer wins (hedging
        against OpenRouter's latency spread; every request is paid)."""
        data = _wav(buffer if isinstance(buffer, list) else [buffer])
        tasks = [asyncio.create_task(self._one(m, data, conn_options.timeout)) for m in self.model_id.split("|")]
        text, err = None, None
        for fut in asyncio.as_completed(tasks):
            try:
                _, text = await fut
                break
            except Exception as e:
                err = e
        if text is None:
            raise err or APIConnectionError("no transcript")
        lang = language if isinstance(language, str) else self.language
        return stt.SpeechEvent(
            type=stt.SpeechEventType.FINAL_TRANSCRIPT,
            alternatives=[stt.SpeechData(language=lang, text=text, confidence=1.0 if text else 0.0)],
        )

    async def aclose(self) -> None:
        await self._http.aclose()


class TTS(tts.TTS):
    def __init__(self, *, api_key: str, model: str, voice: str, speed: float | None = None,
                 on_usage: UsageFn | None = None):  # fmt: skip
        super().__init__(capabilities=tts.TTSCapabilities(streaming=False), sample_rate=TTS_RATE, num_channels=1)
        self.model_id, self.voice, self.speed, self.on_usage = model, voice, speed, on_usage
        self._key = api_key
        self._http = _client(api_key)

    @property
    def model(self) -> str:
        return self.model_id

    @property
    def provider(self) -> str:
        return "openrouter"

    def synthesize(self, text: str, *, conn_options: APIConnectOptions = DEFAULT_API_CONNECT_OPTIONS):
        return _Chunked(tts=self, input_text=text, conn_options=conn_options)

    async def cost_later(self, gen_id: str | None, chars: int) -> None:
        cost, how = None, "provider"
        if gen_id:
            for delay in (3, 6, 12):
                await asyncio.sleep(delay)
                try:
                    r = await self._http.get("/generation", params={"id": gen_id})
                    if r.status_code == 200:
                        cost = float((r.json().get("data") or {}).get("total_cost") or 0)
                        break
                except Exception:
                    pass
        if cost is None:
            cost, how = chars * TTS_CHAR_PRICE.get(self.model_id, 30e-6), "estimate"
        if self.on_usage:
            self.on_usage("tts", self.model_id, cost, how, chars=chars)

    async def aclose(self) -> None:
        await self._http.aclose()


class _Chunked(tts.ChunkedStream):
    def __init__(self, *, tts: TTS, input_text: str, conn_options: APIConnectOptions):
        super().__init__(tts=tts, input_text=input_text, conn_options=conn_options)
        self._t: TTS = tts

    async def _run(self, output_emitter: tts.AudioEmitter) -> None:
        body = {"model": self._t.model_id, "input": self._input_text, "response_format": "pcm"}
        if self._t.voice:
            body["voice"] = self._t.voice
        if self._t.speed:
            body["speed"] = self._t.speed
        gen_id = None
        try:
            async with self._t._http.stream("POST", "/audio/speech", json=body,
                                            timeout=self._conn_options.timeout) as r:  # fmt: skip
                if r.status_code != 200:
                    txt = (await r.aread()).decode(errors="replace")[:300]
                    raise APIStatusError(txt, status_code=r.status_code, body=txt)
                gen_id = r.headers.get("x-generation-id")
                output_emitter.initialize(request_id=gen_id or utils.shortuuid(), sample_rate=TTS_RATE,
                                          num_channels=1, mime_type="audio/pcm")  # fmt: skip
                carry = b""
                async for chunk in r.aiter_bytes():
                    chunk = carry + chunk
                    cut = len(chunk) - (len(chunk) % 2)
                    carry = chunk[cut:]
                    if cut:
                        output_emitter.push(chunk[:cut])
                output_emitter.flush()
        except httpx.HTTPError as e:
            raise APIConnectionError(str(e)) from e
        finally:
            if gen_id:
                asyncio.create_task(self._t.cost_later(gen_id, len(self._input_text)))
