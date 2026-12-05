"""Model providers by id prefix (tutor/providers.py): routing, Venice's catalog and balance, and the cost estimate
with prompt-cache prices. No network: the catalog comes from its cache file."""

import json

from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.usage import RequestUsage, RunUsage

VENICE_MODELS = {"data": [
    {"id": "claude-opus-5-5", "type": "text", "model_spec": {
        "name": "Claude Opus 5.5",
        "pricing": {"input": {"usd": 4, "diem": 4}, "cache_input": {"usd": 0.2}, "cache_write": {"usd": 5},
                    "output": {"usd": 20}},
        "capabilities": {"supportsVision": True, "supportsFunctionCalling": True}}},
    {"id": "kimi-k3-1-pro", "model_spec": {"name": "Kimi K3.1 Pro", "pricing": {"input": {"usd": 2},
                                                                                 "output": {"usd": 10}}}},
    {"id": "broken", "model_spec": {"pricing": {"input": "x"}}},
    {"no": "id"},
]}  # fmt: skip


def test_split_routes_only_known_prefixes():
    from learnhub.tutor.providers import VENICE, split

    assert split("venice:claude-opus-5-5") == (VENICE, "claude-opus-5-5")
    assert split("moonshotai/kimi-k3.1-pro") == (None, "moonshotai/kimi-k3.1-pro")
    assert split("deepseek/deepseek-r1:free") == (None, "deepseek/deepseek-r1:free")  # an OpenRouter suffix
    assert split("venice:") == (None, "venice:")
    assert split(None) == (None, "")


def test_model_building_by_provider(client):
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.models.openrouter import OpenRouterModel

    from learnhub.tutor.harness import NotConfigured

    tutor = client.app.state.lh.tutor
    tutor.s = tutor.s.model_copy(update={"venice_api_key": "vk-test", "openrouter_api_key": "or-test"})
    m = tutor.model("venice:claude-opus-5-5")
    assert isinstance(m, OpenAIChatModel) and m.model_name == "claude-opus-5-5"
    assert str(m.client.base_url).rstrip("/") == "https://api.venice.ai/api/v1"
    assert isinstance(tutor.model("moonshotai/kimi-k3.1-pro"), OpenRouterModel)
    # Venice settings: no Venice system prompt, no web search, the effort, the chat's cache key
    ms = tutor.model_settings("venice:claude-opus-5-5", "low", "c1")
    assert ms["extra_body"] == {"venice_parameters": {"include_venice_system_prompt": False,
                                                      "enable_web_search": "off"}}  # fmt: skip
    assert ms["openai_reasoning_effort"] == "low" and ms["openai_prompt_cache_key"] == "c1"
    off = tutor.model_settings("venice:claude-opus-5-5", "off")
    assert off["extra_body"]["venice_parameters"]["disable_thinking"] is True and "openai_reasoning_effort" not in off
    assert "openrouter_reasoning" in tutor.model_settings("moonshotai/kimi-k3.1-pro")
    # one key without the other: that provider's models say so; the tutor counts as configured
    tutor.s = tutor.s.model_copy(update={"venice_api_key": "", "openrouter_api_key": "or-test"})
    try:
        tutor.model("venice:claude-opus-5-5")
        raise AssertionError("no error")
    except NotConfigured as e:
        assert "VENICE_API_KEY" in str(e)
    tutor.s = tutor.s.model_copy(update={"venice_api_key": "vk-test", "openrouter_api_key": ""})
    assert tutor.configured


def test_venice_models_are_offered_and_priced_from_the_catalog(client):
    from learnhub.tutor.models import allowed_ids, blocked

    st = client.app.state.lh
    assert not blocked("venice:claude-opus-5-5") and blocked("anthropic/claude-opus-5.5")
    assert allowed_ids(st.s)[-2:] == ["venice:claude-opus-5-5", "venice:claude-sonnet-5-5"]
    # before any catalog: the known names, prices unknown
    t = client.get("/api/tutor").json()
    sonnet = next(m for m in t["models"] if m["id"] == "venice:claude-sonnet-5-5")
    assert sonnet == {"id": "venice:claude-sonnet-5-5", "name": "Claude Sonnet 5.5", "provider": "Venice",
                      "price_in": None, "price_out": None, "vision": None, "tools": None}  # fmt: skip
    assert t["balances"] == []  # no key
    (st.s.data_dir / "venice-models.json").write_text(json.dumps({"fetched_at": 0, **VENICE_MODELS}))
    st.tutor.models.pcatalog.clear()
    opus = next(m for m in client.get("/api/tutor").json()["models"] if m["id"] == "venice:claude-opus-5-5")
    assert opus == {"id": "venice:claude-opus-5-5", "name": "Claude Opus 5.5", "provider": "Venice", "price_in": 4.0,
                    "price_out": 20.0, "vision": True, "tools": True}  # fmt: skip
    models = st.tutor.models
    assert models.prices("venice:claude-opus-5-5") == (4.0, 20.0)
    assert models.cache_prices("venice:claude-opus-5-5") == (0.2, 5.0)
    assert models.cache_prices("moonshotai/kimi-k3.1-pro") == (None, None)  # OpenRouter reports its own cost


def test_cache_price_fallbacks(client):
    st = client.app.state.lh
    s = st.s.model_copy(update={"tutor_models": "venice:kimi-k3-1-pro,venice:claude-haiku-9"})
    st.tutor.models.s = s
    (s.data_dir / "venice-models.json").write_text(json.dumps({"fetched_at": 0, **VENICE_MODELS}))
    m = st.tutor.models
    assert m.cache_prices("venice:kimi-k3-1-pro") == (None, None)  # not listed: the ledger's ratios
    # not in the catalog at all: the configured prices
    assert m.prices("venice:claude-haiku-9") == (s.tutor_price_input, s.tutor_price_output)
    assert m.cache_prices("venice:claude-haiku-9") == (None, None)


def test_parse_catalog_and_balance():
    from learnhub.tutor.providers import VENICE, parse_balance, parse_catalog

    c = parse_catalog(VENICE, VENICE_MODELS)
    assert set(c) == {"venice:claude-opus-5-5", "venice:kimi-k3-1-pro", "venice:broken"}
    assert c["venice:claude-opus-5-5"] == {"name": "Claude Opus 5.5", "price_in": 4.0, "price_out": 20.0,
                                           "cache_read": 0.2, "cache_write": 5.0, "vision": True, "tools": True}  # fmt: skip
    assert c["venice:kimi-k3-1-pro"]["cache_read"] is None and c["venice:kimi-k3-1-pro"]["vision"] is None
    assert c["venice:broken"]["price_in"] is None and c["venice:broken"]["name"] == "broken"
    assert parse_balance({"data": {"balances": {"USD": 204.92021701, "DIEM": 0}}}) == 204.92
    assert parse_balance({"data": {}}) is None and parse_balance({}) is None


def test_balance_is_cached(client, monkeypatch):
    import learnhub.tutor.models as models_mod

    st = client.app.state.lh
    st.tutor.models.s = st.s.model_copy(update={"venice_api_key": "vk-test"})
    calls = []

    class Resp:
        def raise_for_status(self):
            pass

        def json(self):
            return {"data": {"balances": {"USD": 12.345}}}

    class FakeClient:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, headers=None):
            calls.append(url)
            return Resp()

    monkeypatch.setattr(models_mod.httpx, "AsyncClient", FakeClient)
    st.tutor.models.pfetched["venice"] = 1e12  # the catalog counts as fresh: only the balance is fetched
    import asyncio

    assert asyncio.run(st.tutor.models.balances()) == [{"provider": "Venice", "usd": 12.35}]
    assert asyncio.run(st.tutor.models.balances()) == [{"provider": "Venice", "usd": 12.35}]
    assert calls == ["https://api.venice.ai/api/v1/api_keys/rate_limits"]


def test_cost_estimate_prices_cache_reads_and_writes():
    from learnhub.tutor.ledger import responses_usage, run_cost

    def resp(i, o, cr=0, cw=0):
        return ModelResponse(parts=[TextPart("x")], usage=RequestUsage(input_tokens=i, output_tokens=o,
                                                                        cache_read_tokens=cr, cache_write_tokens=cw))  # fmt: skip

    # 1M input of which 600k read from the cache and 300k written to it, 100k output, at Opus 5.5 on Venice
    r = resp(1_000_000, 100_000, cr=600_000, cw=300_000)
    assert run_cost([r], RunUsage(), 4, 20, 0.2, 5) == (4.02, "estimate")
    # without cache prices: Anthropic's ratios (read 0.1x, write 1.25x the input price)
    assert run_cost([r], RunUsage(), 4, 20) == (4.14, "estimate")
    assert run_cost([resp(1_000_000, 0)], RunUsage(), 4, 20) == (4.0, "estimate")  # nothing cached
    # a run without responses: its usage
    assert run_cost([], RunUsage(input_tokens=1_000_000, cache_read_tokens=1_000_000), 4, 20, 0.2, 5) == (
        0.2, "estimate")  # fmt: skip
    u = responses_usage([r, resp(10, 1, cr=5, cw=2)])
    assert u == {"requests": 2, "input_tokens": 1_000_010, "output_tokens": 100_001, "cache_read_tokens": 600_005,
                 "cache_write_tokens": 300_002}  # fmt: skip
