"""The tutor models the learner can pick from (contract 11 §Models).

`LEARNHUB_TUTOR_MODELS` is a comma-separated list of model ids: OpenRouter ids, or ids with a provider prefix
(`venice:claude-opus-5-5`, see providers.py). Names, prices and capabilities come from OpenRouter's
`GET /api/v1/models`, cached in memory and in `<data_dir>/openrouter-models.json` (refreshed every 6 hours; a failed
fetch falls back to the cached copy, then to the bare ids); a prefixed provider's from its own `/models`, cached in
`<data_dir>/<provider>-models.json` and refreshed daily. OpenRouter providers that refuse this account (403) are
never offered, even if listed (the rule is OpenRouter's only: Claude through Venice is fine). A provider's balance
(Venice) is fetched for the settings page, cached for 10 minutes. The model a chat uses is in its header
(`chats.Chat.model`); the default for new chats is the one set in Settings (usersettings `tutor.default_model`),
else the last one picked, kept in `<data_dir>/tutor.json`.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from pathlib import Path

import httpx

from .providers import (
    KNOWN_NAMES,
    OPENROUTER_LABEL,
    PROVIDERS,
    Provider,
    api_key,
    base_url,
    parse_balance,
    parse_catalog,
)
from .providers import split as split_provider

log = logging.getLogger("learnhub.tutor")

# These return 403 for the account the tutor runs on: never offer them.
BLOCKED_PREFIXES = ("anthropic/", "openai/", "google/")
REFRESH_SECONDS = 6 * 3600
PROVIDER_REFRESH_SECONDS = 24 * 3600
BALANCE_SECONDS = 600
RETRY_SECONDS = 300


def blocked(model_id: str) -> bool:
    """OpenRouter's 403 providers; ids routed to another provider are never blocked."""
    if split_provider(model_id)[0] is not None:
        return False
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
        self.pcatalog: dict[str, dict[str, dict] | None] = {}  # provider name -> {prefixed id: info}
        self.pfetched: dict[str, float] = {}
        self.pfailed: dict[str, float] = {}
        self.balance: dict[str, tuple[float, float | None]] = {}  # provider name -> (fetched at, USD)

    # ------------------------------------------------------------------------------------------ catalog
    def _load_cache(self) -> None:
        try:
            raw = json.loads(self.cache_path.read_text())
            self.catalog = {m["id"]: m for m in raw.get("data", []) if isinstance(m, dict) and m.get("id")}
            self.fetched_at = float(raw.get("fetched_at") or 0)
        except (OSError, ValueError, KeyError):
            self.catalog = self.catalog or None

    async def refresh(self, force: bool = False) -> None:
        """Fetch the catalogs if they are stale (never in tests, which have no API keys)."""
        await self._refresh_openrouter(force)
        for p in self._used_providers():
            await self._refresh_provider(p, force)

    def _used_providers(self) -> list[Provider]:
        names = {p.name for p in (split_provider(x)[0] for x in allowed_ids(self.s)) if p is not None}
        return [PROVIDERS[n] for n in sorted(names)]

    async def _refresh_openrouter(self, force: bool) -> None:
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

    def _provider_cache(self, p: Provider) -> Path:
        return self.s.data_dir / f"{p.name}-models.json"

    def _provider_catalog(self, p: Provider) -> dict[str, dict]:
        if self.pcatalog.get(p.name) is None:
            try:
                raw = json.loads(self._provider_cache(p).read_text())
                self.pcatalog[p.name] = parse_catalog(p, raw)
                self.pfetched[p.name] = float(raw.get("fetched_at") or 0)
            except (OSError, ValueError, AttributeError):
                pass
        return self.pcatalog.get(p.name) or {}

    async def _refresh_provider(self, p: Provider, force: bool) -> None:
        self._provider_catalog(p)
        now = time.time()
        fresh = now - self.pfetched.get(p.name, 0) < PROVIDER_REFRESH_SECONDS
        if not force and (fresh or now - self.pfailed.get(p.name, 0) < RETRY_SECONDS):
            return
        key = api_key(self.s, p)
        if not key:
            return
        try:
            async with httpx.AsyncClient(timeout=8) as c:
                r = await c.get(base_url(self.s, p) + "/models" + p.catalog_query,
                                headers={"Authorization": f"Bearer {key}"})  # fmt: skip
                r.raise_for_status()
                raw = r.json()
                parsed = parse_catalog(p, raw)
        except Exception as e:  # network, JSON: keep what we have
            log.warning("could not fetch the %s model list: %s", p.label, e)
            self.pfailed[p.name] = now
            return
        self.pcatalog[p.name] = parsed
        self.pfetched[p.name] = now
        try:
            self._provider_cache(p).parent.mkdir(parents=True, exist_ok=True)
            self._provider_cache(p).write_text(json.dumps({"fetched_at": now, "data": raw.get("data") or []}))
        except OSError:
            pass

    async def balances(self) -> list[dict]:
        """`[{provider, usd}]` for the providers in use that report a balance (usd None if it can't be read)."""
        out = []
        for p in self._used_providers():
            key = api_key(self.s, p)
            if not p.balance_path or not key:
                continue
            at, usd = self.balance.get(p.name, (0.0, None))
            if time.time() - at >= (BALANCE_SECONDS if usd is not None else RETRY_SECONDS):
                try:
                    async with httpx.AsyncClient(timeout=5) as c:
                        r = await c.get(base_url(self.s, p) + p.balance_path,
                                        headers={"Authorization": f"Bearer {key}"})  # fmt: skip
                        r.raise_for_status()
                        usd = parse_balance(r.json())
                except Exception as e:
                    log.warning("could not read the %s balance: %s", p.label, e)
                    usd = None
                self.balance[p.name] = (time.time(), usd)
            out.append({"provider": p.label, "usd": usd})
        return out

    def info(self, model_id: str) -> dict:
        """`{id, name, provider, price_in, price_out, vision, tools}`; prices in USD per million tokens (None if
        unknown)."""
        p, _ = split_provider(model_id)
        if p is not None:
            m = self._provider_catalog(p).get(model_id) or {}
            return {
                "id": model_id,
                "name": m.get("name") or KNOWN_NAMES.get(model_id) or model_id,
                "provider": p.label,
                "price_in": m.get("price_in"),
                "price_out": m.get("price_out"),
                "vision": m.get("vision"),
                "tools": m.get("tools"),
            }
        if self.catalog is None:
            self._load_cache()
        m = (self.catalog or {}).get(model_id) or {}
        pricing = m.get("pricing") or {}
        arch = m.get("architecture") or {}
        params = m.get("supported_parameters")
        return {
            "id": model_id,
            "name": _short_name(m.get("name") or model_id),
            "provider": OPENROUTER_LABEL,
            "price_in": _per_million(pricing.get("prompt")),
            "price_out": _per_million(pricing.get("completion")),
            "vision": "image" in (arch.get("input_modalities") or []) if m else None,
            "tools": "tools" in params if isinstance(params, list) else None,
        }

    def list(self) -> list[dict]:
        return [self.info(x) for x in allowed_ids(self.s)]

    def image_price(self, model_id: str) -> float:
        """USD per input image when the catalog has one (OpenRouter `pricing.image`), else 0."""
        if self.catalog is None:
            self._load_cache()
        try:
            return float((((self.catalog or {}).get(model_id) or {}).get("pricing") or {}).get("image") or 0)
        except (TypeError, ValueError):
            return 0.0

    def prices(self, model_id: str) -> tuple[float, float]:
        """Per-million prices for the cost estimate when the provider reports none (the configured ones if unknown)."""
        i = self.info(model_id)
        return (i["price_in"] if i["price_in"] is not None else self.s.tutor_price_input,
                i["price_out"] if i["price_out"] is not None else self.s.tutor_price_output)  # fmt: skip

    def cache_prices(self, model_id: str) -> tuple[float | None, float | None]:
        """Per-million prices of cached input read and written, where the provider's catalog lists them (Venice);
        None where not (the ledger then uses Anthropic's ratios; OpenRouter reports its own costs anyway)."""
        p, _ = split_provider(model_id)
        if p is None:
            return None, None
        m = self._provider_catalog(p).get(model_id) or {}
        return m.get("cache_read"), m.get("cache_write")

    # ------------------------------------------------------------------------------------------ choice
    def resolve(self, model_id: str | None) -> str:
        """The model a chat runs on: its own if still allowed, else the default for new chats."""
        return model_id if model_id and model_id in allowed_ids(self.s) else self.default()

    def fixed_default(self) -> str | None:
        """The default model set in Settings → Tutor, if it is still offered (None: the last one picked)."""
        from ..usersettings import UserSettings

        m = UserSettings(self.s.data_dir).tutor().get("default_model")
        return m if m and m in allowed_ids(self.s) else None

    def default(self) -> str:
        ids = allowed_ids(self.s)
        if fixed := self.fixed_default():
            return fixed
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
