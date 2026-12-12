"""Pronunciation audio (tts.py): GET /api/tts (auth, length limit, cache, cost ledger, caps) and the tutor's
`pronounce` tool (its record in the chat and the block it reports). The provider is mocked: no network."""

import json
import time

import pytest
from tutor_util import Device, Script, done, tool_events, tool_returns, use_model

from learnhub import tts

MP3 = b"ID3\x04fake-mp3-bytes"


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"openrouter_api_key": "test-key"})


@pytest.fixture
def synth(client):
    """The provider call, mocked: counts calls, returns fake MP3 bytes; the cost lookup answers at once."""
    sp = client.app.state.lh.speech
    calls: list[str] = []

    async def fake(text):
        calls.append(text)
        return MP3, "gen-test-1"

    async def cost(gen_id):
        return 0.0005 if gen_id == "gen-test-1" else None

    sp.synth = fake
    sp.lookup_cost = cost
    return calls


def ledger_lines(client) -> list[dict]:
    p = client.app.state.lh.s.data_dir / "costs.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


def wait_for(fn, timeout=3.0):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.02)
    return fn()


def test_requires_login(anon):
    r = anon.get("/api/tts", params={"text": "Hola", "lang": "es"})
    assert r.status_code == 401


def test_synthesises_once_then_serves_the_cache(client, synth):
    q = {"text": "¿Dónde está la estación?", "lang": "es"}
    r = client.get("/api/tts", params=q)
    assert r.status_code == 200, r.text
    assert r.content == MP3 and r.headers["content-type"] == "audio/mpeg"
    assert "max-age=31536000" in r.headers["cache-control"]
    assert synth == ["¿Dónde está la estación?"]
    # the second request (and the same text with other spacing) comes from the cache: no provider call
    r2 = client.get("/api/tts", params={"text": "  ¿Dónde   está la estación? ", "lang": "es"})
    assert r2.status_code == 200 and r2.content == MP3
    assert len(synth) == 1
    # a conditional request for the same audio: 304
    r3 = client.get("/api/tts", params=q, headers={"If-None-Match": r.headers["etag"]})
    assert r3.status_code == 304
    # another language is another file
    client.get("/api/tts", params={"text": "¿Dónde está la estación?", "lang": "pt"})
    assert len(synth) == 2
    # cached under the data dir, not in a project repo
    cache = client.app.state.lh.s.data_dir / "tts-cache"
    assert len(list(cache.rglob("*.mp3"))) == 2


def test_one_ledger_line_per_synthesis(client, synth):
    client.get("/api/tts", params={"text": "Bonjour", "lang": "fr"})
    client.get("/api/tts", params={"text": "Bonjour", "lang": "fr"})  # cached: no charge
    lines = wait_for(lambda: [x for x in ledger_lines(client) if x.get("kind") == "tts"])
    assert len(lines) == 1
    e = lines[0]
    assert e["model"] == "x-ai/grok-voice-tts-1.0" and e["voice"] == "eve" and e["lang"] == "fr"
    assert e["chars"] == 7 and e["cost"] == 0.0005 and e["cost_source"] == "provider" and e["at"]
    assert client.app.state.lh.tutor.ledger.totals()["today"] == 0.0005


def test_cost_estimated_when_the_lookup_fails(client, synth):
    async def none(gen_id):
        return None

    client.app.state.lh.speech.lookup_cost = none
    client.get("/api/tts", params={"text": "Guten Tag", "lang": "de"})
    e = wait_for(lambda: [x for x in ledger_lines(client) if x.get("kind") == "tts"])[0]
    assert e["cost_source"] == "estimate" and e["cost"] == pytest.approx(9 * 15e-6)


def test_length_limit_and_empty_text(client, synth):
    r = client.get("/api/tts", params={"text": "a" * (tts.MAX_CHARS + 1), "lang": "en"})
    assert r.status_code == 400 and "too long" in r.json()["detail"]
    assert client.get("/api/tts", params={"text": "a" * tts.MAX_CHARS, "lang": "en"}).status_code == 200
    assert client.get("/api/tts", params={"text": "   "}).status_code == 400
    assert len(synth) == 1


def test_cost_cap_blocks_new_audio_but_not_the_cache(client, synth):
    client.get("/api/tts", params={"text": "Ciao", "lang": "it"})
    wait_for(lambda: ledger_lines(client))
    client.app.state.lh.tutor.ledger.add({"kind": "turn", "cost": 100.0})
    r = client.get("/api/tts", params={"text": "Grazie mille", "lang": "it"})
    assert r.status_code == 429 and "cap" in r.json()["detail"]
    assert client.get("/api/tts", params={"text": "Ciao", "lang": "it"}).status_code == 200
    assert synth == ["Ciao"]


def test_not_configured_without_a_key(client):
    client.app.state.lh.s.openrouter_api_key = ""
    r = client.get("/api/tts", params={"text": "Hola", "lang": "es"})
    assert r.status_code == 503


def test_provider_request(client, monkeypatch):
    """The real synth(): OpenRouter's /audio/speech with the configured model and voice, MP3 back."""
    import httpx

    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["url"], seen["body"], seen["auth"] = str(req.url), json.loads(req.content), req.headers["authorization"]
        return httpx.Response(200, content=MP3, headers={"x-generation-id": "gen-x", "content-type": "audio/mpeg"})

    sp = client.app.state.lh.speech
    real = sp._client
    monkeypatch.setattr(sp, "_client", lambda: httpx.AsyncClient(base_url=real().base_url, headers=real().headers,
                                                                transport=httpx.MockTransport(handler)))  # fmt: skip

    async def cost(gen_id):
        return 0.0

    sp.lookup_cost = cost
    r = client.get("/api/tts", params={"text": "Hola", "lang": "es"})
    assert r.status_code == 200 and r.content == MP3
    assert seen["url"] == "https://openrouter.ai/api/v1/audio/speech"
    assert seen["body"] == {
        "model": "x-ai/grok-voice-tts-1.0",
        "input": "Hola",
        "response_format": "mp3",
        "voice": "eve",
    }
    assert seen["auth"] == "Bearer test-key"


def test_block_format_and_language_helpers():
    assert tts.block("¿Dónde está la estación?", "es", "/ˈdon.de esˈta/") == (
        "```pronounce\n¿Dónde está la estación?\nlang: es\nipa: /ˈdon.de esˈta/\n```"
    )
    assert tts.block("Hello", "en-GB") == "```pronounce\nHello\nlang: en-GB\n```"
    assert tts.norm_lang("pt_br") == "pt-BR" and tts.norm_lang("ES") == "es" and tts.norm_lang("not a code") is None
    assert tts.guess_lang("¿Qué tal?") == "es"
    assert tts.guess_lang("こんにちは") == "ja" and tts.guess_lang("你好") == "zh" and tts.guess_lang("Привет") == "ru"
    assert tts.guess_lang("Hello there") == "en"


def test_pronounce_tool(client, project):
    script = Script(
        [("pronounce", {"text": "¿Dónde está  la estación?", "language": "es", "ipa": "/ˈdon.de esˈta/"})],
        "Stress the second syllable of *estación*.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        reply, events = dev.chat("How do I say where is the station in Spanish?")
    card = {"text": "¿Dónde está la estación?", "lang": "es", "ipa": "/ˈdon.de esˈta/"}
    ev = [e for e in tool_events(events, "pronounce") if e["status"] == "done"]
    assert ev and ev[0]["card"] == card
    out = tool_returns(script.seen[1][0])["pronounce"][0]
    assert out["block"] == "```pronounce\n¿Dónde está la estación?\nlang: es\nipa: /ˈdon.de esˈta/\n```"
    # the chat file keeps the call with its card: a reloaded chat shows the player where it was
    msg = done(events)
    call = next(t for t in msg["tools"] if t["name"] == "pronounce")
    assert call["card"] == card and call["status"] == "done" and isinstance(call["offset"], int)
    chat = client.get(f"/api/p/{project}/chats/{reply['result']['chat_id']}").json()
    saved = next(t for m in chat["messages"] for t in m.get("tools") or [] if t["name"] == "pronounce")
    assert saved["card"] == card
    # the model is told when to use it
    assert "`pronounce`" in (script.seen[0][1].instructions or "")


def test_pronounce_tool_guesses_a_missing_language_and_rejects_long_text(client, project):
    script = Script(
        [("pronounce", {"text": "Ça va très bien", "language": "??"})],
        [("pronounce", {"text": "x" * 600, "language": "en"})],
        "ok",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        _, events = dev.chat("say it")
    done_ev = [e for e in tool_events(events, "pronounce") if e["status"] != "started"]
    assert done_ev[0]["status"] == "done" and done_ev[0]["card"]["lang"] == "fr"
    assert done_ev[1]["status"] == "error" and "too long" in done_ev[1]["summary"]
