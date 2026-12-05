"""A live smoke test of the Venice provider (real API, real money: a few cents). Skipped unless LH_LIVE_VENICE=1;
the key comes from VENICE_API_KEY or the env file named by LH_VENICE_ENV_FILE (never printed).

    LH_LIVE_VENICE=1 LH_VENICE_ENV_FILE=/path/to/.env uv run pytest tests/test_venice_live.py -s
"""

import json
import os

import pytest
from tutor_util import Device, done, tool_events, upload_book

pytestmark = pytest.mark.skipif(os.environ.get("LH_LIVE_VENICE") != "1", reason="live Venice test (LH_LIVE_VENICE=1)")
MODEL = os.environ.get("LH_LIVE_VENICE_MODEL", "venice:claude-opus-5-5")


def _key() -> str:
    if os.environ.get("VENICE_API_KEY"):
        return os.environ["VENICE_API_KEY"]
    path = os.environ.get("LH_VENICE_ENV_FILE", "")
    if path:
        with open(path) as f:
            for line in f:
                if line.startswith("VENICE_API_KEY="):
                    return line.split("=", 1)[1].strip()
    pytest.skip("no VENICE_API_KEY")


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"venice_api_key": _key(), "cost_cap_daily_usd": 0, "cost_cap_monthly_usd": 0})


def _ledger(client) -> list[dict]:
    return [json.loads(x) for x in (client.app.state.lh.s.data_dir / "costs.jsonl").read_text().splitlines()]


def test_live_turns(client, project):
    upload_book(client, project)
    st = client.app.state.lh
    t = client.get("/api/tutor").json()
    opus = next(m for m in t["models"] if m["id"] == MODEL)
    print("\nmodel:", opus, "balances:", t["balances"])
    assert opus["provider"] == "Venice" and opus["price_in"] and opus["price_out"]
    assert t["balances"][0]["provider"] == "Venice" and t["balances"][0]["usd"] is not None

    with Device(client, project) as dev:
        reply, events = dev.chat(
            "Please do exactly this, briefly: navigate to page 2 of the book, highlight the sentence "
            "'A recursive function needs a base case.' there, then read page 3 and tell me in one sentence what it "
            "is about.",
            chat_id="c-live", model=MODEL,
        )  # fmt: skip
        assert reply["ok"], reply
        names = [e["name"] for e in tool_events(events)]
        print("tools:", names)
        errors = [e for e in events if e["type"] == "chat_error"]
        assert not errors, errors
        deltas = [e for e in events if e["type"] == "chat_delta"]
        print("deltas:", len(deltas), "answer:", done(events)["text"][:300])
        assert {"navigate", "highlight", "read_pages"} <= set(names)
        assert len(deltas) > 1  # streamed

        # a second turn: the prompt prefix should come from the cache; and the vision tool
        reply, events = dev.chat(
            "Now look at page 1 as an image with view_page and tell me in a few words what its heading says.",
            chat_id="c-live", model=MODEL,
        )  # fmt: skip
        assert reply["ok"], reply
        names = [e["name"] for e in tool_events(events)]
        print("tools:", names, "answer:", done(events)["text"][:300])
        assert "view_page" in names

    lines = _ledger(client)
    for x in lines:
        print("ledger:", {k: x.get(k) for k in ("kind", "model", "requests", "input_tokens", "output_tokens",
                                                 "cache_read_tokens", "cache_write_tokens", "cost", "cost_source")})  # fmt: skip
    turns = [x for x in lines if x["kind"] == "turn"]
    assert len(turns) == 2 and all(x["model"] == MODEL and x["cost"] > 0 for x in turns)
    assert all(x["cost_source"] == "estimate" for x in turns)
    assert turns[1]["cache_read_tokens"] > 0
    print(f"total spend: ${sum(x['cost'] for x in lines):.4f}")
    assert st.tutor.models.info(MODEL)["name"]
