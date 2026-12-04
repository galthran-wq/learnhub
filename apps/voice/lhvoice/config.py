"""voice.yaml: which voice pipeline a call uses. Switching provider is a config change only (S9 test 8).

```yaml
mode: cascade                  # cascade | realtime
cascade:
  stt: openrouter:deepgram/nova-3                     # <provider>:<model>
  tts: openrouter:x-ai/grok-voice-tts-1.0:eve         # <provider>:<model>:<voice>
  tutor_model: ""                                     # voice profile; "" = the chat's own model
  language: en
  endpointing: {min_delay: 0.6, max_delay: 3.0}       # seconds of silence before the turn ends
  interruption: {min_duration: 0.3}
  narration_after: 3.0                                # progress line after this much silence in a turn
realtime:
  provider: phonic                                    # phonic (tested); gemini_live / gpt_live: not reachable
  model: phonic_v1_1
  voice: ""                                           # provider default
  tutor_model: ""
```
Providers: `openrouter` (tested, one key). `deepgram`, `soniox`, `cartesia`, `elevenlabs` map to the LiveKit plugins
(optional dependency group `extra-providers`, keys from DEEPGRAM_API_KEY etc.): config options, untested.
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
    tutor_model: str = ""
    tutor_reasoning: str = ""  # off | minimal | low | ...; "" = the server's setting for that model
    language: str = "en"
    endpointing: dict = field(default_factory=lambda: {"min_delay": 0.6, "max_delay": 3.0})
    interruption: dict = field(default_factory=lambda: {"min_duration": 0.3})
    narration_after: float = 3.0
    detector: str = "model"  # model (turn-detector on the transcript) | vad (silence only)
    vad: dict = field(default_factory=lambda: {"min_silence_duration": 0.45, "activation_threshold": 0.5})

    def stt_parts(self) -> tuple[str, str]:
        p, _, m = self.stt.partition(":")
        return p, m

    def tts_parts(self) -> tuple[str, str, str]:
        p, _, rest = self.tts.partition(":")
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
