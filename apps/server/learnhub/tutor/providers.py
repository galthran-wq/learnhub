"""Model providers besides OpenRouter, chosen by a prefix on the model id: `venice:claude-opus-5-5` runs on Venice.

A model id without a known prefix is an OpenRouter id (or whatever `tutor_base_url` points at), as before. Each
provider here speaks the OpenAI chat API; its key comes from the setting named in `key_setting`, its catalog (names,
prices per million tokens, capabilities) from `GET <base_url>/models`, parsed by `parse_catalog`.

To add one: an entry in PROVIDERS, a key setting in config.py, and a `parse_catalog` branch if its catalog differs.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Provider:
    name: str  # the id prefix, before ":"
    label: str  # shown in the picker
    base_url: str
    key_setting: str  # the Settings field holding the API key
    env: str  # the environment variable named in "not configured" messages
    catalog_query: str = ""  # appended to /models
    balance_path: str | None = None  # GET -> the account balance in USD (see `parse_balance`)


VENICE = Provider(
    name="venice",
    label="Venice",
    base_url="https://api.venice.ai/api/v1",
    key_setting="venice_api_key",
    env="VENICE_API_KEY",
    catalog_query="?type=text",
    balance_path="/api_keys/rate_limits",
)
PROVIDERS: dict[str, Provider] = {p.name: p for p in (VENICE,)}
OPENROUTER_LABEL = "OpenRouter"

# names for the picker before the catalog has been fetched (or when it can't be)
KNOWN_NAMES = {
    "venice:claude-opus-5-5": "Claude Opus 5.5",
    "venice:claude-sonnet-5-5": "Claude Sonnet 5.5",
    "venice:claude-haiku-5-5": "Claude Haiku 5.5",
}


def split(model_id: str | None) -> tuple[Provider | None, str]:
    """`venice:claude-opus-5-5` -> (VENICE, "claude-opus-5-5"); an id without a known prefix -> (None, id).
    OpenRouter ids may contain ":" themselves (`…:free`), so only a known prefix counts."""
    model_id = model_id or ""
    head, sep, rest = model_id.partition(":")
    p = PROVIDERS.get(head) if sep else None
    return (p, rest) if p and rest else (None, model_id)


def api_key(s, p: Provider) -> str:
    return (getattr(s, p.key_setting, None) or "").strip()


def base_url(s, p: Provider) -> str:
    return (getattr(s, f"{p.name}_base_url", None) or p.base_url).rstrip("/")


def provider_settings(s, effort: str | None, cache_key: str | None = None) -> dict:
    """pydantic-ai model settings for a Venice request: Venice adds no system prompt of its own and never searches
    the web; `effort` goes out as `reasoning_effort` ("off": `disable_thinking`); `cache_key` (the chat id) is the
    `prompt_cache_key` that keeps a chat's requests on a warm cache. Claude's prompt caching is automatic on Venice
    (it marks the system prompt, the last assistant reply and the newest tool result), so no `cache_control`."""
    venice = {"include_venice_system_prompt": False, "enable_web_search": "off"}
    out: dict = {"max_tokens": s.tutor_max_tokens, "extra_body": {"venice_parameters": venice}}
    if effort == "off":
        venice["disable_thinking"] = True
    elif effort:
        out["openai_reasoning_effort"] = effort
    if cache_key:
        out["openai_prompt_cache_key"] = cache_key
    return out


def parse_catalog(p: Provider, raw: dict) -> dict[str, dict]:
    """A provider's `/models` answer -> {prefixed id: {name, price_in, price_out, cache_read, cache_write, vision,
    tools}}, prices in USD per million tokens (None if missing)."""
    out: dict[str, dict] = {}
    for m in raw.get("data") or []:
        if not isinstance(m, dict) or not m.get("id"):
            continue
        spec = m.get("model_spec") if isinstance(m.get("model_spec"), dict) else {}
        pricing = spec.get("pricing") if isinstance(spec.get("pricing"), dict) else {}
        caps = spec.get("capabilities") if isinstance(spec.get("capabilities"), dict) else {}
        out[f"{p.name}:{m['id']}"] = {
            "name": spec.get("name") or m.get("name") or m["id"],
            "price_in": _usd(pricing.get("input")),
            "price_out": _usd(pricing.get("output")),
            "cache_read": _usd(pricing.get("cache_input")),
            "cache_write": _usd(pricing.get("cache_write")),
            "vision": caps.get("supportsVision") if isinstance(caps.get("supportsVision"), bool) else None,
            "tools": caps.get("supportsFunctionCalling")
            if isinstance(caps.get("supportsFunctionCalling"), bool)
            else None,
        }
    return out


def parse_balance(raw: dict) -> float | None:
    """Venice's rate_limits answer: `data.balances.USD`."""
    try:
        return round(float(raw["data"]["balances"]["USD"]), 2)
    except (KeyError, TypeError, ValueError):
        return None


def _usd(v) -> float | None:
    if isinstance(v, dict):
        v = v.get("usd")
    try:
        return None if v is None or isinstance(v, bool) else float(v)
    except (TypeError, ValueError):
        return None
