# S9: voice mode — results

Date: 2026-12-05 · Plan: [research note §9](../../docs/research/2026-12-04-voice-mode.md) · Proposed decision: [0022](../../docs/decisions/0022-voice-mode.md)

@@VERDICT@@

## What was built
- **LiveKit server, self-hosted** (`livekit/livekit-server:v1.13.11`) as a Compose service: media on one muxed UDP port (7882) plus ICE/TCP (7881), signalling at `wss://lk.learnhub.5.9.39.154.sslip.io` through our Caddy on 443 (same TLS-ALPN certificate flow as 0018). No TURN. `deploy/compose.voice.yaml`, `deploy/livekit.yaml`.
- **Voice worker** (`apps/voice`, LiveKit Agents 1.9.1) as a second service. It joins a call's room when the api's token dispatches it, connects to the api over the project WebSocket like a device (`LEARNHUB_VOICE_WORKER_TOKEN`), and builds the pipeline from `voice.yaml` for every call:
  - **cascade:** Silero VAD + LiveKit's local turn-detector model → OpenRouter `/audio/transcriptions` → **our tutor via `llm_node`** (a `chat_send` with `voice` to the call's chat; the `chat_delta` text, sentence by sentence and without Markdown, goes to the TTS) → OpenRouter `/audio/speech`. Progress narration from the tutor's tool calls after 3 s of silence; barge-in stops the turn and stores what was heard; while the tutor works silently, an utterance steers the running turn; scrolling away from the page being explained stops the answer and asks.
  - **realtime:** Phonic-1.1 as a thin voice layer (architecture b) with `ask_tutor` / `cancel_tutor` / `whats_on_screen`; tutor progress and settled page changes injected silently (`add_system_message`); the tutor's answer is spoken "in its own words" when the voice layer is quiet; a stale answer (learner scrolled away) is held, not spoken.
- **Server** (`apps/server/learnhub/voice.py`, harness): `GET /api/voice`, `POST /api/p/{p}/voice/token {chat_id?, device}` (one call = one chat; without `chat_id` a new chat, with one the call continues it), voice fields on chat messages (`voice`, `asr`, `call`, `spoken`, `stopped`, `via`), `chat_send` `interrupt` / `spoken` / `cut_turn`, `chat_stop {spoken}`, the voice prompt, a per-call voice profile (`voice.model`, `voice.reasoning`), and worker-only `voice_usage` (ledger), `voice_append` (the realtime layer's own lines, one commit at hang-up), `voice_context` (seed).
- **PC web:** call button and call bar in the chat panel (LiveKit JS SDK, loaded lazily).
- **iPad shell:** `NSMicrophoneUsageDescription`, a media-capture permission delegate for our origin, inline playback without a user gesture, and a `voice_audio_session` bridge request that sets `AVAudioSession` `.playAndRecord` / `.voiceChat` / `.defaultToSpeaker` before getUserMedia. Not compiled locally; the CI builds it (artifact **`learnhub-unsigned-ipa`**).
- **Simulated learner** (`apps/voice/sim`): joins a call headless, speaks scripted utterances through OpenRouter TTS (Kokoro; German via MAI-Voice), inserts thinking pauses and barge-ins, answers the reader's client tools (`navigate`, `highlight`, `annotate`, `get_view_state`) and pushes `view_state` when it "scrolls". It logs everything with timestamps; `sim/analyze.py` turns a run into the numbers below. Scripts: `s9-main.yaml` (53 turns: latency, 10 barge-ins, 10 thinking pauses, 20 named passages, one German turn), `s9-task.yaml` (tests 5–6), `s9-long.yaml` (test 7, 30 minutes), `s9-data.yaml` (test 9).
- **Test book:** Think Python 2e from the S3 corpus (CC BY-NC 3.0), uploaded to a preview project; never committed.

## Providers checked (2026-12-05)
- **OpenRouter audio endpoints exist** and work with our key. `GET /api/v1/audio/transcriptions/models` lists 31 ASR models, `/audio/speech/models` 48 TTS models; non-streaming (one request per utterance / sentence). Avoiding `openai/` and `google/`:
  - ASR, warm latency for a 2 s clip from the VPS: Deepgram Nova-3 0.61 s, AssemblyAI Universal-3.6 0.68 s, xAI Grok STT 2.0 0.71 s, ElevenLabs Scribe v2 0.80 s, Parakeet 0.81 s, Qwen3-ASR 1.17 s. Cost $0.0001–0.0005 per 6 s (Nova-3 $0.0044/min). In the pipeline the spread was 0.4–2 s, so the worker **hedges**: Nova-3 and Grok STT in parallel, first transcript wins.
  - TTS (94 characters, time to first byte from the VPS incl. TLS): Grok Voice TTS 0.88 s / $0.0014, Kokoro 0.91 s / $0.0001, ElevenLabs Flash v2.5 1.04 s / $0.0038, Deepgram Aura-2 1.08 s / $0.0028, Voxtral TTS 2.1 s, MiniMax 3.6 s. Chosen: **Grok Voice TTS** (`eve`), measured TTFB in the pipeline 0.24–0.33 s per sentence on a warm connection.
- **Phonic-1.1** works with our key (LiveKit plugin `livekit-plugins-phonic` 1.9.1).
- **GPT-Live and Gemini Live: not reachable.** OpenRouter has no realtime endpoint (`/realtime` → 404) and `openai/` / `google/` models return 403 for this key; we have no direct OpenAI or Google keys. Skipped, as instructed.
- **Deepgram, Soniox, Cartesia, ElevenLabs direct plugins** are wired as `voice.yaml` options (optional dependency group `extra-providers`) but untested: no keys.

## Tutor time to first token (voice profile)
Same tutor system prompt + voice rules + ~10k tokens of book context, 3 runs each, streamed via OpenRouter:

| model | reasoning | TTFT runs (s) | median |
|---|---|---|---|
| moonshotai/kimi-k3.1-pro (chat default) | low | 7.43, 9.64, 7.94 | **7.94** |
| moonshotai/kimi-k3.1-pro | off | 2.43, 2.18, 2.07 | 2.18 |
| xiaomi/mimo-v2.6-flash | off | 1.09, 0.87, 1.71 | 1.09 |
| deepseek/deepseek-v4.1-flash | low / off | 2.2 / 3.8 (high variance) | 2.2 |
| qwen/qwen4-35b-a3b | off | 4.70, 2.26, 1.57 | 2.26 |
| x-ai/grok-4.7 | low | 2.97, 6.02, 4.51 | 4.51 |

The chat default (Kimi, low reasoning) is unusable for voice at ~8 s. A voice profile is needed (`voice.yaml` `tutor_model` / `tutor_reasoning`). MiMo-v2.6-flash was fastest but **looped on tool calls** in the runs (up to 320 tool calls in one turn retrying a highlight whose quote didn't match, wrong highlights); Kimi with reasoning off is the recommended profile (2.2 s, the chat's own model, sane tool use).

## Runs
All runs on the live VPS (preview stack next to production, own data), with the simulated learner. Host caveat: the VPS is shared, and during the runs other projects kept the load average at **60–85 on 12 cores**. The worker logged "VAD inference is slower than realtime" and blocked-loop warnings; CPU shares for `livekit` and `voice` were raised to 8192 for the final runs. Latency numbers below are therefore **upper bounds** for this host, not for the design.

| run | config | turns | notes |
|---|---|---|---|
| `main-c3` | cascade, MiMo-v2.6-flash (reasoning off) | 12 | first clean run, lower load |
| `main-cascade2` | cascade, MiMo | 46 | concurrent with a Phonic run; MiMo tool loops; superseded |
| `main-kimi-low` | cascade, chat default Kimi (low reasoning) | 12 | control for the voice profile |
| **`main-cascade3`** | **cascade, Kimi (reasoning off), hedged ASR, Grok TTS** | **53** | **the cascade numbers below** |
| `main-phonic` | Phonic-1.1 + tutor (MiMo) | 30 | tests 1, 3, 4 |
| `barge-phonic` | Phonic-1.1 + tutor (Kimi off) | 20 | test 2 |
| `task-phonic`, `task-cascade` | both | 9 each | tests 5, 6 |
| `long-phonic2`, `long-phonic3`, `long-cascade` | both | 30 min each | test 7 |


## Results per test
| # | Test | Pass criterion | Cascade (Kimi, reasoning off) | Phonic-1.1 → tutor |
|---|---|---|---|---|
| 1 | Latency to first word | cascade p50 ≤ 1.5 s, p95 ≤ 2.5 s; S2S ack ≤ 1 s, answer ≤ cascade p50 + 0.5 s | **FAIL**: first agent audio p50 **7.0 s**, p95 8.3 s (n=32). Breakdown p50: end of speech → turn closed 3.4 s, turn → first tutor text 3.1 s, TTS first byte 0.25–0.33 s. 30/32 first sounds were a progress line ("Still working on it."), so first tutor words come later still. Lower-load run with MiMo: p50 4.5 s, p95 5.7 s (EOU 2.1 s, tutor 2.0 s). Chat default Kimi-low: p50 17 s | **FAIL**: first audio (acknowledgement) p50 **2.7 s**, p95 4.2 s (n=19); delegated answer audio p50 **6.5 s**, p95 34 s (n=6) |
| 2 | Barge-in ×10 | audio stops ≤ 300 ms; turn stored `stopped` + `spoken`; next answer addresses it 10/10 | **FAIL** (latency) / pass (data): stop p50 **753 ms**, max 1.43 s, 2/10 ≤ 300 ms; stored `stopped` with `spoken` 8/10 (2 cut answers had finished playing); next answer on topic **10/10** | **FAIL**: stop p50 **785 ms**, max 1.51 s, 3/10 ≤ 300 ms; delegated answer on topic 7/10 (3 times the voice layer answered or dropped it) |
| 3 | Thinking pauses ×10 (1–2.5 s) | ≤ 1 false cut-off | **FAIL**: **2/10** (turn detector + 0.4/2.5 s endpointing). The fragments were merged into one tutor turn when nothing had been said yet | **FAIL**: **5/6** cut off (Phonic's server VAD, defaults) |
| 4 | Tool accuracy ×20 | ≥ 18/20 right page and passage, 0 wrong highlights; highlight ±1 s of its sentence | **FAIL** (narrowly): **18/20** right page, **1 wrong highlight** (p. 45 for "definition of a parameter"); skew: highlights land 0.6–20 s **after** the first audio (p50 6.7 s) because the first audio is a progress line; vs the tutor's own first sentence they land at about the same time (tools run right after the first sentence) | **FAIL**: 8/12 right page, 2 wrong highlights; 4 prompts never reached the tutor; tutor MiMo looped once (320 tool calls) |
| 5 | Long task: narration, small question, redirect | no silence > 4 s; small question answered; redirect within one turn; result in own words, one commit | **FAIL** (silence): longest silence **6.0 s** (3 gaps > 4 s); redirect steered the running turn and the note was rewritten to the section; the small question restarted the task instead of being answered on the side; progress lines were mostly canned fillers | **FAIL** (silence): longest **5.2 s** (2 gaps > 4 s); small question steered and answered, redirect steered, result paraphrased, the turn committed once (but it wrote 7 note files) |
| 6 | Scrolling away (p. 79 → 86, 3 s) | noticed ≤ 5 s; pending task cancelled/confirmed; stale result not spoken unasked | **PARTIAL**: noticed in **2.4 s** and 2.2 s, answer stopped, asked "go on with page N or this page?"; the reply cancelled the task. False trigger once: the tutor's own `navigate` moved the view and counted as scrolling | **PARTIAL**: noticed in **2.4 s** and 2.8 s, asked; stale answer **held** (not spoken). But "forget the note" did not stop the delegated turn: the note was still written |
| 7 | 30 min, ≥ 60 turns: recall 4/5 at min 25–30, 3 rules ≥ 90% | | @@T7C@@ | @@T7P@@ |
| 8 | Switch provider by config only | only `voice.yaml` changes | **PASS**: cascade ↔ Phonic, tutor model, reasoning, ASR (hedged pair) and TTS all switched by editing `voice.yaml` between calls (read per call, no restart); tests 1, 4, 7 reran without code changes. (Bug fixes did land between runs during the spike; the switch itself never needed code.) | same |
| 9 | One call = one chat | transcript, tools, voice fields in `chats/<id>.jsonl`; one commit per turn; memory after idle; "start call" continues the chat | @@T9@@ | |
| 10 | iPad audio, speaker, 10 min | no echo self-interruptions, stable mic, route change | **device only**: checklist [apps/ipad/S9-DEVICE-CHECKLIST.md](../../apps/ipad/S9-DEVICE-CHECKLIST.md) | same |
| 11 | Cost within ±30% of §7, in `costs.jsonl` | | **PASS**: **$1.17/h** measured (37-min call: tutor $0.47, TTS $0.23, ASR $0.02); §7 "cascade, Haiku-class" $0.7–1.7/h. All lines in the ledger (`turn`, `voice_stt`, `voice_tts`) | **PASS**: **$5.2–5.3/h** (Phonic $4.20/h + tutor turns $0.7–1.0/h); §7 $4.5–5. Ledger `voice_realtime` (now from Phonic's billed durations) |


@@DETAILS@@

## Spend
@@SPEND@@

## Recommendation
@@RECO@@

## Open issues
@@ISSUES@@

## How to try it
@@TRY@@

## Reproduce
- Stack: `docker compose -f compose.yaml -f deploy/compose.voice.yaml up -d` with `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LEARNHUB_VOICE_WORKER_TOKEN`, `PHONIC_API_KEY` in `.env` (see `deploy/env.example`), the `lk.<host>` site in Caddy, 7882/udp and 7881/tcp open.
- A run: `docker compose run --rm sim python -m sim.learner --script sim/scripts/s9-main.yaml --project <p> --chat <new chat id> --log /data/voice-logs/run.jsonl`, then `python -m sim.analyze --script sim/scripts/s9-main.yaml --sim /data/voice-logs/run.jsonl --brief` (`--kind task|long` for the other scripts). The sim needs the LiveKit keys, the worker token and `OPENROUTER_API_KEY` in its environment (it mints its own call token, like the call button would).
- Switch providers: edit `voice.yaml` (`mode: cascade|realtime`, `stt`, `tts`, `tutor_model`, `tutor_reasoning`); it applies from the next call.
