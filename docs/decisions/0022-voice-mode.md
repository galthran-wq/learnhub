# 0022: Voice mode: self-hosted LiveKit, a cascade around our tutor by default, Phonic as an optional voice layer
Status: proposed · Date: 2026-12-05 · S9 failed its latency, barge-in and pause criteria for both configs; this records the direction, not a go for voice in the MVP

## Context
- Spike S9 ([results](../../spikes/s9-voice/RESULTS.md)) built voice calls on the [voice-mode research](../research/2026-12-04-voice-mode.md): a self-hosted LiveKit server and a LiveKit Agents worker next to the stack (0018), a cascade with our tutor as the LLM step, and Phonic-1.1 as a speech-to-speech voice layer that delegates to the tutor (architecture b), switched by `voice.yaml`.
- Keys available: OpenRouter and Phonic. GPT-Live and Gemini Live are not reachable with them (OpenRouter has no realtime endpoint; `openai/` and `google/` return 403).
- The VPS is shared and often heavily loaded by other projects.

## Decision
- **Transport:** keep the self-hosted LiveKit server (one muxed UDP port 7882 and ICE/TCP 7881, signalling at `lk.<host>` through our Caddy). The voice worker runs as a Compose service with high CPU shares.
- **One call = one chat.** The api mints the LiveKit token and dispatches the worker with `{project, chat_id, device}`; the worker talks to the api over the project WebSocket like a device (`voice_worker_token`), so every turn is a normal tutor turn: same tools, steering, commits and cost ledger. Voice fields on chat messages: `voice`, `asr`, `call`, `spoken`, `stopped`, `via`.
- **Default mode: the cascade**, with a **voice profile**: a fast model with reasoning off for voice turns (`voice.yaml` `tutor_model` / `tutor_reasoning`), not the chat's own model when that one is slow to its first token.
- **Phonic-1.1 stays an optional mode** (architecture b), not the default and never the brain.
- **Streaming ASR and TTS from ElevenLabs** (updated after the first real call, see the results' "Voice rework"): Scribe v2 realtime over a WebSocket, committed by LiveKit's VAD at the end of speech, and Flash v2.5 over the multi-stream WebSocket. OpenRouter's batch ASR/TTS stay as the fallback in `voice.yaml` (`fallback_stt` / `fallback_tts`); the worker checks once per 10 minutes that the ElevenLabs key may synthesize and otherwise goes straight to the fallback TTS.
- **Voice and screen stay together:** spoken answers are short (1–3 sentences; detail after a `---` line is shown in the chat, not spoken); speech is paced one sentence ahead; a voice turn's visual client tools (navigate, highlight, annotate, clear_annotations, walkthrough_step) wait, at most 4 s, until the sentence leading to them starts playing (`voice_playhead` from the worker); speech the screen has left is dropped. No canned fillers: a thinking state in the UI, and at most one spoken line per turn from the running tool after 8 s of quiet. Scrolling never interrupts; it only feeds the next turn's view context.
- **The learner's voice settings** (mode, TTS voice, speed, language, voice model) live in `<data_dir>/settings.json` (the account's, next to `account.json`; not a project's workspace, since it is about the person, not study material). The api puts them into the call's job metadata over `voice.yaml`, which stays the server default; they apply from the next call. The web app has a Settings page (`/settings`, Cmd+K "Settings" / "Voice settings").

## Alternatives considered
- **Phonic as the default voice:** quicker to acknowledge, but in S9 it kept a third of the book questions from the tutor, cut 5 of 6 thinking pauses, cost about 4.5× the cascade per hour, and its session dropped twice in 30-minute runs (see the results).
- **LiveKit Cloud:** not needed; self-hosting worked with the two opened ports.
- **Pipecat inside the api process:** no Phonic plugin; LiveKit's worker model kept voice out of the api process.

## Consequences
- Contract 11 gains the voice fields and four worker-only requests (`voice_usage`, `voice_append`, `voice_context`, `voice_playhead`); `chat_send` gains `voice`, `interrupt`, `spoken`, `cut_turn`; `chat_stop` gains `spoken`; events `chat_user` (a voice transcript, at once) and `voice_gate` (a held visual tool was applied: `waited`, `forced`); a voice turn's `chat_tool` carries `at` (its place in the streamed text). REST: `GET /api/settings`, `PUT /api/settings/voice`, `GET /api/voice/voices`.
- The cost ledger has `voice_stt`, `voice_tts` and `voice_realtime` lines; the existing caps apply.
- iPad: the WKWebView panel needs the microphone permission, the media-capture delegate, inline playback and the `voice_audio_session` bridge request (`.playAndRecord` / `.voiceChat`).

## Revisit when
- Device tests (S9 test 10) show echo or route problems in WKWebView: move audio to the LiveKit Swift SDK.
- The tutor's first token stays the biggest part of the latency (the voice rework's runs): try a faster voice model per Settings, or a short first sentence from a small model while the tutor thinks.
- GPT-Live, Gemini Live or a newer S2S model becomes reachable and holds up over 30-minute sessions.
- The host's load makes calls stutter even with CPU shares: give the worker dedicated cores or another host.
