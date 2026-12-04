"""End-of-turn detection for the cascade: Silero VAD plus LiveKit's local turn-detector model on the transcript.

The model (livekit/turn-detector, LiveKit Model License, runs locally on CPU) reads the transcript after each VAD
pause: a sentence that sounds unfinished ("so the kernel is…") keeps the turn open up to `endpointing.max_delay`, a
finished one closes it after `min_delay`. This is what keeps thinking pauses from cutting the learner off (S9 test 3).
`detector: vad` in voice.yaml turns it off (pure silence timeout).
"""

from __future__ import annotations


def turn_detector(c):
    kind = getattr(c, "detector", None) or "model"
    if kind == "vad":
        return "vad"
    from livekit.plugins.turn_detector.multilingual import MultilingualModel

    return MultilingualModel()
