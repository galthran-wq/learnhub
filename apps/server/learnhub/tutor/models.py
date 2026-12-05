"""The tutor models the learner can pick from (contract 11 §Models).

`LEARNHUB_TUTOR_MODELS` is a comma-separated list of OpenRouter ids. Names, prices and capabilities come from
OpenRouter's `GET /api/v1/models`, cached in memory and in `<data_dir>/openrouter-models.json` (refreshed every
6 hours; a failed fetch falls back to the cached copy, then to the bare ids). Providers that refuse this account
(403) are never offered, even if listed. The model a chat uses is in its header (`chats.Chat.model`); the default for
new chats is the last one picked, kept in `<data_dir>/tutor.json`.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from pathlib import Path

import httpx

log = logging.getLogger("learnhub.tutor")

# These return 403 for the account the tutor runs on: never offer them.
BLOCKED_PREFIXES = ("anthropic/", "openai/", "google/")
REFRESH_SECONDS = 6 * 3600
# Venice models (not in OpenRouter's catalog): name, USD per million tokens, capabilities
VENICE = {
    "venice:claude-opus-5-5": {
        "name": "Claude Opus 5.5",
        "price_in": 4.0,
        "price_out": 20.0,
        "vision": True,
        "tools": True,
    },
    "venice:claude-sonnet-5-5": {
        "name": "Claude Sonnet 5.5",
        "price_in": 2.0,
        "price_out": 10.0,
        "vision": True,
        "tools": True,
    },
}
RETRY_SECONDS = 300


def blocked(model_id: str) -> bool:
    return model_id.lower().startswith(BLOCKED_PREFIXES)


def allowed_ids(s) -> list[str]:
    """The configured list, in order, without duplicates or blocked providers; the configured default comes first
    if it is missing from the list."""
    ids = [x.strip() for x in (s.tutor_models or "").split(",") if x.strip()]
    if s.tutor_model and s.tutor_model not in ids:
        ids.insert(0, s.tutor_model)
    return [x for x in dict.fromkeys(ids) if not blocked(x)]


class Models:
    def __init__(self, s):
        self.s = s
        self.cache_path: Path = s.data_dir / "openrouter-models.json"
        self.prefs_path: Path = s.data_dir / "tutor.json"
        self.catalog: dict[str, dict] | None = None
        self.fetched_at = 0.0
        self.failed_at = 0.0
        self.lock = threading.Lock()

    # ------------------------------------------------------------------------------------------ catalog
    def _load_cache(self) -> None:
        try:
            raw = json.loads(self.cache_path.read_text())
            self.catalog = {m["id"]: m for m in raw.get("data", []) if isinstance(m, dict) and m.get("id")}
            self.fetched_at = float(raw.get("fetched_at") or 0)
        except (OSError, ValueError, KeyError):
            self.catalog = self.catalog or None

    async def refresh(self, force: bool = False) -> None:
        """Fetch the catalog if it is stale (never in tests, which have no API key and no base URL to reach)."""
        if self.catalog is None:
            self._load_cache()
        now = time.time()
        if not force and (now - self.fetched_at < REFRESH_SECONDS or now - self.failed_at < RETRY_SECONDS):
            return
        if not (self.s.openrouter_api_key or "").strip() or "openrouter.ai" not in self.s.tutor_base_url:
            return
        try:
            async with httpx.AsyncClient(timeout=6) as c:
                r = await c.get(self.s.tutor_base_url.rstrip("/") + "/models")
                r.raise_for_status()
                data = [m for m in r.json().get("data", []) if isinstance(m, dict) and m.get("id")]
        except Exception as e:  # network, JSON: keep what we have
            log.warning("could not fetch the OpenRouter model list: %s", e)
            self.failed_at = now
            return
        self.catalog = {m["id"]: m for m in data}
        self.fetched_at = now
        try:
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            self.cache_path.write_text(json.dumps({"fetched_at": now, "data": data}))
        except OSError:
            pass

    def info(self, model_id: str) -> dict:
        """`{id, name, price_in, price_out, vision, tools}`; prices in USD per million tokens (None if unknown)."""
        if model_id in VENICE:
            return {"id": model_id, **VENICE[model_id]}
        if self.catalog is None:
            self._load_cache()
        m = (self.catalog or {}).get(model_id) or {}
        pricing = m.get("pricing") or {}
        arch = m.get("architecture") or {}
        params = m.get("supported_parameters")
        return {
            "id": model_id,
            "name": _short_name(m.get("name") or model_id),
            "price_in": _per_million(pricing.get("prompt")),
            "price_out": _per_million(pricing.get("completion")),
            "vision": "image" in (arch.get("input_modalities") or []) if m else None,
            "tools": "tools" in params if isinstance(params, list) else None,
        }

    def list(self) -> list[dict]:
        return [self.info(x) for x in allowed_ids(self.s)]

    def prices(self, model_id: str) -> tuple[float, float]:
        """Per-million prices for the cost estimate when the provider reports none (the configured ones if unknown)."""
        i = self.info(model_id)
        return (i["price_in"] if i["price_in"] is not None else self.s.tutor_price_input,
                i["price_out"] if i["price_out"] is not None else self.s.tutor_price_output)  # fmt: skip

    # ------------------------------------------------------------------------------------------ choice
    def resolve(self, model_id: str | None) -> str:
        """The model a chat runs on: its own if still allowed, else the default for new chats."""
        return model_id if model_id and model_id in allowed_ids(self.s) else self.default()

    def default(self) -> str:
        ids = allowed_ids(self.s)
        try:
            last = json.loads(self.prefs_path.read_text()).get("model")
        except (OSError, ValueError, AttributeError):
            last = None
        if last in ids:
            return last
        return self.s.tutor_model if self.s.tutor_model in ids else (ids[0] if ids else self.s.tutor_model)

    def remember(self, model_id: str) -> None:
        with self.lock:
            try:
                prefs = json.loads(self.prefs_path.read_text())
                if not isinstance(prefs, dict):
                    prefs = {}
            except (OSError, ValueError):
                prefs = {}
            prefs["model"] = model_id
            self.prefs_path.parent.mkdir(parents=True, exist_ok=True)
            self.prefs_path.write_text(json.dumps(prefs))


def _per_million(v) -> float | None:
    try:
        return round(float(v) * 1e6, 4)
    except (TypeError, ValueError):
        return None


def _short_name(name: str) -> str:
    """'MoonshotAI: Kimi K3.1 Pro' -> 'Kimi K3.1 Pro'."""
    return name.split(": ", 1)[1] if ": " in name else name
