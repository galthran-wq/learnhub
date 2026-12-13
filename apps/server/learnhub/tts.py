"""Pronunciation audio: the tutor's `pronounce` tool and ```pronounce blocks in chats and notes (the web's player).

A block is plain Markdown, so notes stay plain files and a player copies from a chat into a note as text:

    ```pronounce
    ¿Dónde está la estación?
    lang: es
    ipa: /ˈdon.de esˈta la es.taˈθjon/
    ```

`GET /api/tts?text=&lang=` synthesises the text with OpenRouter's `/audio/speech` (the model the voice worker falls
back to: Grok Voice TTS detects the language itself; `lang` keeps the cache apart per language). Each synthesis is
cached by hash(text, lang, model, voice) under `<data_dir>/tts-cache/` (never in the project repos), so replays are
free; "Slow" is the same file played at 0.7x by the player. Every synthesis is one ledger line `kind: "tts"` (cost
from OpenRouter's generation lookup, else estimated per character) and the cost caps apply before it.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
from pathlib import Path

import httpx

from .config import Settings

log = logging.getLogger("learnhub.tts")
MAX_CHARS = 500
LANG_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$")
# USD per character when the generation lookup fails (measured 2026-12-04, spikes/s9-voice/RESULTS.md)
CHAR_PRICE = {"x-ai/grok-voice-tts-1.0": 15e-6, "elevenlabs/eleven-flash-v2.5": 40e-6, "hexgrad/kokoro-82m": 1e-6}


class TtsError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def clean_text(text: str) -> str:
    return " ".join(str(text or "").split())


def norm_lang(lang: str | None) -> str | None:
    """A BCP-47-ish code ("es", "en-GB", "pt-br" -> "pt-BR"), or None when it doesn't look like one."""
    s = str(lang or "").strip().replace("_", "-")
    if not LANG_RE.match(s):
        return None
    head, *rest = s.split("-")
    return "-".join([head.lower(), *[p.upper() if len(p) == 2 else p for p in rest]])


# by script first, then a few telltale Latin letters; the model is asked to pass the language, this is the fallback
_SCRIPTS = [
    (r"[\u3040-\u30ff]", "ja"), (r"[\uac00-\ud7af]", "ko"), (r"[\u4e00-\u9fff]", "zh"), (r"[\u0400-\u04ff]", "ru"),
    (r"[\u0370-\u03ff]", "el"), (r"[\u0590-\u05ff]", "he"), (r"[\u0600-\u06ff]", "ar"), (r"[\u0900-\u097f]", "hi"),
    (r"[\u0e00-\u0e7f]", "th"), (r"[ñ¿¡]", "es"), (r"ß|[äöü].*[äöü]", "de"), (r"[ãõ]", "pt"), (r"[œçèêëîïûù]", "fr"),
    (r"[ąęłńśźż]", "pl"), (r"[ěřůčšž]", "cs"), (r"[ğış]", "tr"), (r"[åø]", "no"),
]  # fmt: skip


def guess_lang(text: str) -> str:
    t = text.lower()
    for pat, code in _SCRIPTS:
        if re.search(pat, t):
            return code
    return "en"


# a few very common words per Latin-script language: a book's language is the one whose words it uses most
_WORDS = {
    "en": "the and of to is in that it was for you with this are not have be on",
    "es": "el la los las que de y en es un una por con para no se lo del",
    "fr": "le la les des et est une un du que pas dans pour vous je il sur",
    "de": "der die das und ist nicht ein eine ich zu mit den sie es auf sich",
    "it": "il lo gli che di e non una per sono è della con mi ti ma questo",
    "pt": "o os as que de e não um uma para com do da em é você eu",
    "nl": "de het een en van is niet dat ik je op te zijn met voor",
    "pl": "i w nie się na że to jest z do jak co tak ale",
    "cs": "a je se na v že to s z do jak ale jsem není",
    "tr": "ve bir bu da de ne için ile çok var değil ben sen",
    "sv": "och att det som en är på för med inte jag har",
}
_WORD_SETS = {k: set(v.split()) for k, v in _WORDS.items()}
_N_SCRIPTS = 9  # the first entries of _SCRIPTS are whole scripts; the rest are telltale Latin letters


def guess_book_lang(text: str) -> str:
    """A whole book's language from a sample of its text (guess_lang is for one phrase: one "café" would make an
    English book French). A non-Latin script when it is a fair share of the letters, else the language whose common
    words come up most; with too few of those, guess_lang."""
    letters = sum(1 for c in text if c.isalpha())
    if not letters:
        return "en"
    for pat, code in _SCRIPTS[:_N_SCRIPTS]:
        if len(re.findall(pat, text)) >= max(20, letters * 0.15):
            if code == "zh" and len(re.findall(_SCRIPTS[0][0], text)) >= 20:
                return "ja"  # kanji with some kana
            return code
    counts = dict.fromkeys(_WORD_SETS, 0)
    for w in re.findall(r"[^\W\d_]+", text.lower()):
        for code, words in _WORD_SETS.items():
            if w in words:
                counts[code] += 1
    best = max(counts.values())
    if best < 3:
        return guess_lang(text)
    top = [c for c, n in counts.items() if n == best]
    g = guess_lang(text)
    return g if g in top else top[0]


def block(text: str, lang: str | None, ipa: str | None = None) -> str:
    """The fenced Markdown block the web renders as a player."""
    lines = ["```pronounce", clean_text(text)]
    if lang:
        lines.append(f"lang: {lang}")
    if ipa and clean_text(ipa):
        lines.append(f"ipa: {clean_text(ipa)}")
    return "\n".join([*lines, "```"])


class Speech:
    """Synthesis with a file cache and the cost ledger (the Tutor's, so the same caps apply)."""

    def __init__(self, s: Settings, ledger, spawn):
        self.s, self.ledger, self.spawn = s, ledger, spawn
        self.dir = s.data_dir / "tts-cache"
        self.locks: dict[str, asyncio.Lock] = {}
        self.cost_delays: tuple[float, ...] = (3, 6, 12)  # the generation's cost shows up a few seconds later

    @property
    def configured(self) -> bool:
        return bool(self.s.openrouter_api_key)

    def key(self, text: str, lang: str) -> str:
        raw = "\x1f".join([text, lang, self.s.tts_model, self.s.tts_voice])
        return hashlib.sha256(raw.encode()).hexdigest()

    def path(self, key: str) -> Path:
        return self.dir / key[:2] / f"{key}.mp3"

    async def audio(self, text: str, lang: str | None) -> tuple[Path, str]:
        """The cached MP3 for this text (synthesised on the first request). Raises TtsError."""
        text = clean_text(text)
        if not text:
            raise TtsError(400, "no text")
        if len(text) > MAX_CHARS:
            raise TtsError(400, f"text too long (at most {MAX_CHARS} characters)")
        lang = norm_lang(lang) or guess_lang(text)
        key = self.key(text, lang)
        p = self.path(key)
        if p.is_file():
            return p, key
        lock = self.locks.setdefault(key, asyncio.Lock())
        async with lock:
            if p.is_file():  # a concurrent request made it
                return p, key
            if not self.configured:
                raise TtsError(503, "text-to-speech is not configured (OPENROUTER_API_KEY)")
            from .tutor.ledger import CostCapReached

            try:
                self.ledger.check()
            except CostCapReached as e:
                raise TtsError(429, str(e)) from e
            data, gen_id = await self.synth(text)
            if not data:
                raise TtsError(502, "the speech service returned no audio")
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(f".{os.getpid()}.tmp")
            tmp.write_bytes(data)
            tmp.replace(p)
            self.spawn(self.record(gen_id, len(text), lang))
        self.locks.pop(key, None)
        return p, key

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self.s.tts_base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {self.s.openrouter_api_key}", "X-Title": "learnhub"},
            timeout=httpx.Timeout(30.0, connect=10.0),
        )

    async def synth(self, text: str) -> tuple[bytes, str | None]:
        """One OpenRouter `/audio/speech` request -> (MP3 bytes, generation id)."""
        body = {"model": self.s.tts_model, "input": text, "response_format": "mp3"}
        if self.s.tts_voice:
            body["voice"] = self.s.tts_voice
        try:
            async with self._client() as c:
                r = await c.post("/audio/speech", json=body)
        except httpx.HTTPError as e:
            raise TtsError(502, f"the speech service is not reachable: {type(e).__name__}") from e
        if r.status_code != 200:
            log.warning("tts %s: %s %s", self.s.tts_model, r.status_code, r.text[:200])
            raise TtsError(502, f"the speech service failed ({r.status_code})")
        return r.content, r.headers.get("x-generation-id")

    async def lookup_cost(self, gen_id: str | None) -> float | None:
        if not gen_id:
            return None
        async with self._client() as c:
            for delay in self.cost_delays:
                await asyncio.sleep(delay)
                try:
                    r = await c.get("/generation", params={"id": gen_id})
                    if r.status_code == 200:
                        return float((r.json().get("data") or {}).get("total_cost") or 0)
                except (httpx.HTTPError, ValueError):
                    pass
        return None

    async def record(self, gen_id: str | None, chars: int, lang: str) -> None:
        cost, how = None, "provider"
        try:
            cost = await self.lookup_cost(gen_id)
        except Exception:
            log.exception("tts cost lookup failed")
        if cost is None:
            cost, how = chars * CHAR_PRICE.get(self.s.tts_model, 30e-6), "estimate"
        self.ledger.add({"kind": "tts", "model": self.s.tts_model, "voice": self.s.tts_voice, "lang": lang,
                         "chars": chars, "requests": 1, "cost": round(cost, 6), "cost_source": how})  # fmt: skip
