"""voice.yaml: which voice pipeline a call uses, i.e. the server's defaults. Switching provider is a config change
only (S9 test 8). The learner's own settings (the web app's Settings page, stored by the api) arrive in the call's
job metadata and are laid over these with `apply_prefs`.

```yaml
mode: cascade                  # cascade | realtime
cascade:
  stt: elevenlabs:scribe_v2_realtime                  # <provider>:<model>; streaming
  tts: elevenlabs:eleven_flash_v2_5:<voice_id>        # <provider>:<model>:<voice>; WebSocket streaming
  fallback_stt: openrouter:deepgram/nova-3            # used when the primary fails (or has no key)
  fallback_tts: openrouter:x-ai/grok-voice-tts-1.0:eve
  tutor_model: ""                                     # voice profile; "" = the chat's own model
  language: en                                        # en, de, ... or auto
  speed: 1.0                                          # TTS speaking speed (ElevenLabs 0.8-1.2)
  endpointing: {min_delay: 0.6, max_delay: 3.0}       # seconds of silence before the turn ends
  interruption: {min_duration: 0.3}
  max_spoken_sentences: 4                             # a spoken answer stops here even without a `---` line
  progress_after: 8.0                                 # one spoken line from the tool activity after this much quiet
realtime:
  provider: phonic                                    # phonic (tested); gemini_live / gpt_live: not reachable
  model: phonic_v1_1
  voice: ""                                           # provider default
  tutor_model: ""
```
Providers: `elevenlabs` (ELEVEN_API_KEY), `openrouter` (OPENROUTER_API_KEY, batch ASR and TTS). `deepgram`, `soniox`,
`cartesia` map to the LiveKit plugins (optional dependency group `extra-providers`): config options, untested.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

import yaml

DEFAULT_PATH = Path(os.environ.get("LEARNHUB_VOICE_CONFIG", "/config/voice.yaml"))


@dataclass
class Cascade:
    stt: str = "openrouter:deepgram/nova-3"
    tts: str = "openrouter:x-ai/grok-voice-tts-1.0:eve"
    fallback_stt: str = ""
    fallback_tts: str = ""
    tutor_model: str = ""
    tutor_reasoning: str = ""  # off | minimal | low | ...; "" = the server's setting for that model
    language: str = "en"
    speed: float = 1.0
    endpointing: dict = field(default_factory=lambda: {"min_delay": 0.6, "max_delay": 3.0})
    interruption: dict = field(default_factory=lambda: {"min_duration": 0.3})
    max_spoken_sentences: int = 4
    progress_after: float = 8.0
    detector: str = "model"  # model (turn-detector on the transcript) | vad (silence only)
    vad: dict = field(default_factory=lambda: {"min_silence_duration": 0.45, "activation_threshold": 0.5})

    def stt_parts(self, spec: str | None = None) -> tuple[str, str]:
        p, _, m = (spec or self.stt).partition(":")
        return p, m

    def tts_parts(self, spec: str | None = None) -> tuple[str, str, str]:
        p, _, rest = (spec or self.tts).partition(":")
        model, _, voice = rest.rpartition(":") if rest.count(":") else (rest, "", "")
        return p, model, voice


@dataclass
class Realtime:
    provider: str = "phonic"
    model: str = "phonic_v1_1"
    voice: str = ""
    tutor_model: str = ""
    tutor_reasoning: str = ""
    language: str = "en"
    reseed_minutes: float = 10.0


@dataclass
class VoiceConfig:
    mode: str = "cascade"
    cascade: Cascade = field(default_factory=Cascade)
    realtime: Realtime = field(default_factory=Realtime)
    log_dir: str = "/data/voice-logs"

    @property
    def provider(self) -> str:
        if self.mode == "realtime":
            return f"{self.realtime.provider}:{self.realtime.model}"
        return f"{self.cascade.stt} > tutor > {self.cascade.tts}"


def _merge(cls, data: dict | None):
    obj = cls()
    for k, v in (data or {}).items():
        if hasattr(obj, k):
            cur = getattr(obj, k)
            setattr(obj, k, {**cur, **v} if isinstance(cur, dict) and isinstance(v, dict) else v)
    return obj


def apply_prefs(cfg: VoiceConfig, prefs: dict | None) -> VoiceConfig:
    """The learner's voice settings (job metadata `voice`: mode, voice_id, speed, language, tutor_model) over
    voice.yaml.
    The voice id replaces the ElevenLabs TTS voice; the others apply to both modes where they make sense."""
    p = prefs or {}
    if p.get("mode") in ("cascade", "realtime"):
        cfg.mode = p["mode"]
    c = cfg.cascade
    if isinstance(p.get("voice_id"), str) and p["voice_id"]:
        prov, model, _ = c.tts_parts()
        if prov == "elevenlabs":
            c.tts = f"{prov}:{model}:{p['voice_id']}"
    if isinstance(p.get("speed"), int | float) and not isinstance(p.get("speed"), bool):
        c.speed = min(1.2, max(0.8, float(p["speed"])))
    if isinstance(p.get("language"), str) and p["language"]:
        c.language = p["language"]
        cfg.realtime.language = p["language"] if p["language"] != "auto" else cfg.realtime.language
    if isinstance(p.get("tutor_model"), str) and p["tutor_model"]:
        c.tutor_model = cfg.realtime.tutor_model = p["tutor_model"]
    return cfg


def load(path: Path | str | None = None) -> VoiceConfig:
    """Read voice.yaml (re-read for every call, so a change applies from the next call without a restart)."""
    p = Path(path) if path else DEFAULT_PATH
    data = yaml.safe_load(p.read_text()) if p.is_file() else {}
    data = data or {}
    cfg = VoiceConfig(mode=str(data.get("mode") or "cascade"), cascade=_merge(Cascade, data.get("cascade")),
                      realtime=_merge(Realtime, data.get("realtime")))  # fmt: skip
    if data.get("log_dir"):
        cfg.log_dir = str(data["log_dir"])
    if cfg.mode not in ("cascade", "realtime"):
        raise ValueError(f"voice.yaml: mode must be cascade or realtime, not {cfg.mode!r}")
    return cfg
