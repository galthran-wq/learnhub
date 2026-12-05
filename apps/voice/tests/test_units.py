"""Unit tests for the voice worker's pure parts: voice.yaml, speakable text, sentence buffering, progress lines."""

from lhvoice import config
from lhvoice.speech import SentenceBuffer, progress_line, speakable


def test_config_defaults_and_switch(tmp_path):
    p = tmp_path / "voice.yaml"
    p.write_text("mode: realtime\nrealtime:\n  model: phonic_v1_1\n  tutor_model: x/y\ncascade:\n"
                 "  tts: openrouter:hexgrad/kokoro-82m:af_heart\n  endpointing: {max_delay: 4}\n")  # fmt: skip
    c = config.load(p)
    assert c.mode == "realtime" and c.realtime.tutor_model == "x/y" and c.provider == "phonic:phonic_v1_1"
    assert c.cascade.tts_parts() == ("openrouter", "hexgrad/kokoro-82m", "af_heart")
    assert c.cascade.endpointing == {"min_delay": 0.6, "max_delay": 4}  # merged with the defaults
    assert c.cascade.stt_parts() == ("openrouter", "deepgram/nova-3")
    assert config.load(tmp_path / "missing.yaml").mode == "cascade"


def test_speakable_strips_markup_links_and_math():
    t = "**Recursion** is on [p.65](lh://source/tp?page=65&q=x): see $x^2$ and pp. 25–28."
    assert speakable(t) == "Recursion is on page 65: see x squared and page 25 to 28."


def test_sentence_buffer_waits_for_whole_sentences_and_links():
    b = SentenceBuffer()
    assert b.push("A function that calls itself is recursive") == []
    assert b.push(". See [page") == ["A function that calls itself is recursive."]
    assert b.push(" 65](lh://source/x?page=65). Next") == ["See page 65."]
    assert b.push(" one, e.g. this") == []
    assert b.flush() == ["Next one, e.g. this"]


def test_progress_lines():
    assert progress_line("read_pages", {"source": "b", "start": 70, "end": 75}) == "I'm reading pages 70 to 75."
    assert progress_line("search", {"query": "base case"}) == "Searching the book for base case."
    assert progress_line("navigate", {}) is None


def test_learner_prefs_over_voice_yaml(tmp_path):
    p = tmp_path / "voice.yaml"
    p.write_text("mode: cascade\ncascade:\n  tts: elevenlabs:eleven_flash_v2_5:DEF\n  language: en\n"
                 "  fallback_tts: openrouter:x-ai/grok-voice-tts-1.0:eve\n")  # fmt: skip
    prefs = {"mode": "realtime", "voice_id": "ABC", "speed": 1.5, "language": "de", "tutor_model": "x/y"}
    c = config.apply_prefs(config.load(p), prefs)
    assert c.mode == "realtime" and c.cascade.tts == "elevenlabs:eleven_flash_v2_5:ABC"
    assert c.cascade.speed == 1.2 and c.cascade.language == "de" and c.realtime.language == "de"
    assert c.cascade.tutor_model == "x/y" and c.realtime.tutor_model == "x/y"
    assert c.cascade.tts_parts(c.cascade.fallback_tts) == ("openrouter", "x-ai/grok-voice-tts-1.0", "eve")
    assert config.apply_prefs(config.load(p), None).cascade.tts.endswith(":DEF")
