"""The learner's own settings (the web app's Settings page), one JSON file in the server data dir.

`<data_dir>/settings.json` = `{"voice": {mode?, voice_id?, speed?, language?, tutor_model?},
"tutor": {default_model?}}`. It sits next to
`account.json` and `sessions.json` because it belongs to the account (one learner, decision 0019), not to a project:
a project is a git repo of study material, and a voice preference is neither study material nor per project. A
missing field means "the server default", which comes from `voice.yaml` (the deploy's defaults); the api passes the
merged values to the voice worker in the call's job metadata, so a change applies from the next call.

Sections: `voice`, and `tutor` (`default_model`: the model new chats start on; unset = the one picked last).
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path

import yaml

MODES = {"cascade": "Standard (fast tutor voice)", "realtime": "Phonic realtime"}
LANGUAGES = {
    "en": "English", "de": "German", "fr": "French", "es": "Spanish", "it": "Italian", "pt": "Portuguese",
    "nl": "Dutch", "pl": "Polish", "ru": "Russian", "uk": "Ukrainian", "tr": "Turkish", "ja": "Japanese",
    "zh": "Chinese", "auto": "Detect automatically",
}  # fmt: skip
SPEED = {"min": 0.8, "max": 1.2, "step": 0.05}  # ElevenLabs voice_settings.speed (its range)
VOICE_KEYS = ("mode", "voice_id", "speed", "language", "tutor_model")
TUTOR_KEYS = ("default_model",)
_VOICE_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")


class SettingsError(ValueError):
    pass


def voice_defaults(path: Path | None) -> dict:
    """The deploy's defaults from voice.yaml: mode, and the cascade's TTS voice, speed, language, voice model."""
    data: dict = {}
    if path and Path(path).is_file():
        try:
            data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
        except yaml.YAMLError:
            data = {}
    c = data.get("cascade") if isinstance(data.get("cascade"), dict) else {}
    tts = str(c.get("tts") or "")
    voice_id = tts.split(":")[2] if tts.startswith("elevenlabs:") and tts.count(":") >= 2 else ""
    return {
        "mode": str(data.get("mode") or "cascade"),
        "voice_id": voice_id,
        "speed": float(c.get("speed") or 1.0),
        "language": str(c.get("language") or "en"),
        "tutor_model": str(c.get("tutor_model") or ""),
    }


class UserSettings:
    def __init__(self, data_dir: Path):
        self.path = Path(data_dir) / "settings.json"

    def load(self) -> dict:
        try:
            d = json.loads(self.path.read_text())
            return d if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def voice(self) -> dict:
        v = self.load().get("voice")
        return {k: (v or {}).get(k) for k in VOICE_KEYS}

    def update_voice(self, patch: dict, models: list[str]) -> dict:
        """Merge a partial update (None resets a field to the default) after validating it."""
        cur = {k: v for k, v in self.voice().items() if v is not None}
        for k, v in patch.items():
            if k not in VOICE_KEYS:
                raise SettingsError(f"unknown voice setting {k!r}")
            if v is None or v == "":
                cur.pop(k, None)
                continue
            cur[k] = _check(k, v, models)
        data = self.load()
        data["voice"] = cur
        self._write(data)
        return self.voice()

    def tutor(self) -> dict:
        t = self.load().get("tutor")
        return {k: (t if isinstance(t, dict) else {}).get(k) for k in TUTOR_KEYS}

    def update_tutor(self, patch: dict, models: list[str]) -> dict:
        cur = {k: v for k, v in self.tutor().items() if v is not None}
        for k, v in patch.items():
            if k not in TUTOR_KEYS:
                raise SettingsError(f"unknown tutor setting {k!r}")
            if v is None or v == "":
                cur.pop(k, None)
            elif v not in models:
                raise SettingsError("that model is not offered")
            else:
                cur[k] = v
        data = self.load()
        data["tutor"] = cur
        self._write(data)
        return self.tutor()

    def _write(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".settings-")
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=1)
        os.replace(tmp, self.path)


def _check(k: str, v, models: list[str]):
    if k == "mode":
        if v not in MODES:
            raise SettingsError("mode must be cascade or realtime")
        return v
    if k == "voice_id":
        if not isinstance(v, str) or not _VOICE_ID.fullmatch(v):
            raise SettingsError("bad voice id")
        return v
    if k == "speed":
        if isinstance(v, bool) or not isinstance(v, int | float) or not SPEED["min"] <= float(v) <= SPEED["max"]:
            raise SettingsError(f"speed must be between {SPEED['min']} and {SPEED['max']}")
        return round(float(v), 2)
    if k == "language":
        if v not in LANGUAGES:
            raise SettingsError("unknown language")
        return v
    if k == "tutor_model":
        if v not in models:
            raise SettingsError("that model is not offered")
        return v
    raise SettingsError(k)


def options() -> dict:
    return {"modes": [{"id": k, "label": v} for k, v in MODES.items()],
            "languages": [{"id": k, "label": v} for k, v in LANGUAGES.items()], "speed": SPEED}  # fmt: skip
