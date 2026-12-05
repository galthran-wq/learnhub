# S9: voice mode — results

Date: 2026-12-05 · Plan: [research note §9](../../docs/research/2026-12-04-voice-mode.md) · Proposed decision: [0022](../../docs/decisions/0022-voice-mode.md)

**Verdict: the architecture works end to end, but neither config passes S9.** Self-hosted LiveKit, the worker, one call = one chat, the tutor as the cascade's LLM step, config-only provider switching and the cost ledger all work (tests 8, 9, 11 pass; test 7 passes for the cascade). **Latency, barge-in and thinking pauses fail for both** (tests 1–3); tool accuracy is at the edge for the cascade (18/20, one wrong highlight) and fails for Phonic; tests 5–6 are partial. Phonic's sessions dropped twice in 30-minute runs. The shared, heavily loaded VPS (load 60–85 on 12 cores) inflated every timing. **Recommendation: keep the cascade as the default with a Kimi-reasoning-off voice profile, keep self-hosted LiveKit, keep Phonic optional; don't build voice into the MVP until a streaming ASR and guaranteed CPU bring tests 1–3 within reach.** Device checks (test 10, feel) are for you: [checklist](../../apps/ipad/S9-DEVICE-CHECKLIST.md).

| # | Test | Cascade | Phonic → tutor |
|---|---|---|---|
| 1 | Latency to first word | FAIL (p50 7.0 s, p95 8.3 s) | FAIL (ack p50 2.7 s; answer p50 6.5 s) |
| 2 | Barge-in | FAIL (stop p50 753 ms; data 8/10, answers 10/10) | FAIL (stop p50 785 ms; 7/10) |
| 3 | Thinking pauses | FAIL (2/10 cut) | FAIL (5/6 cut) |
| 4 | Tool accuracy | FAIL, narrowly (18/20, 1 wrong) | FAIL (8/12, 2 wrong) |
| 5 | Long task + redirect | FAIL (max silence 6.0 s) | FAIL (max silence 5.2 s) |
| 6 | Scrolling away | PARTIAL (noticed 2.2–2.4 s) | PARTIAL (noticed 2.4–2.8 s) |
| 7 | 30-min session | PASS (recall 5/5, rules 97–100%) | FAIL (session dropped; 0/5) |
| 8 | Config-only switch | PASS | PASS |
| 9 | One call = one chat | PASS after a fix | PASS after a fix |
| 10 | iPad speaker, 10 min | device checklist | device checklist |
| 11 | Cost ±30% of §7 | PASS ($1.17/h) | PASS ($5.2–5.3/h) |


## Voice rework (2026-12-05, after the first real call)
The first real call showed four problems: slow, canned fillers ("Still working on it.") in the wrong places, the voice ~30 s behind the screen (the tutor had navigated to chapter 2 while the TTS still read older text), and scrolling interrupting the tutor. What changed:
- **Streaming ASR/TTS from ElevenLabs:** Scribe v2 realtime (WebSocket; LiveKit's VAD commits the transcript at the end of speech) and Flash v2.5 over the multi-stream WebSocket (LiveKit's ElevenLabs plugin 1.9.1 supports both; no own adapter needed). OpenRouter stays as `fallback_stt` / `fallback_tts` in `voice.yaml`.
- **Short spoken answers:** the voice prompt asks for 1–3 spoken sentences, then a `---` line and the detail, which is shown in the chat and never spoken (the worker stops voicing at the rule, or after 4 sentences).
- **Sentence-gated visual tools:** speech is paced one sentence ahead of playback; when a sentence starts playing the worker reports the playhead (`voice_playhead`), and a voice turn's navigate / highlight / annotate / clear_annotations / walkthrough step waits for the sentence that leads to it (at most 4 s, then it is applied anyway and the speech before it is dropped).
- **No fillers:** the call UI shows a thinking state (`lh.phase`); after 8 s of quiet, at most one spoken line per turn, made from the tool the tutor is running.
- **Scrolling never interrupts**, in both modes; the view only goes into the next turn's context. Only the learner's speech or the stop button interrupts.
- **Voice settings** (Settings page, `/settings`, ⌘K): mode, TTS voice, speed, language, voice model; stored in `<data_dir>/settings.json`, applied from the next call; `voice.yaml` stays the server default.
- **Call UI:** an orb (canvas + WebAudio analysers on the mic and the tutor's track) replaces the composer during a call, with only mute and end call; the call starts from a button at the composer's right; the learner's transcript shows when it is final.

**The ElevenLabs key is restricted:** it has speech-to-text but lacks the `text_to_speech` and `voices_read` permissions (and it is a free-tier key: 10,000 credits a month, which Scribe realtime also draws from; ~20 minutes of simulated calls used ~790 credits). The worker checks once per 10 minutes whether the key may synthesize and otherwise uses the fallback TTS (Grok Voice via OpenRouter), so the runs below used **ElevenLabs ASR + Grok TTS**; Settings lists ElevenLabs' default voices. Once the permission is added, nothing else needs to change.

### Before / after (same host, same script)
`s9-main.yaml` steps 0–15 (10 latency samples, 3 barge-ins, 3 thinking pauses, 6 named passages). Before: the live stack at `c538f16` (OpenRouter hedged batch ASR, Grok TTS, fillers). After: this branch as a preview next to it (own data). The host's load average was 40–50 on 12 cores during both.

| | Before | After |
|---|---|---|
| End of speech → first sound (any) | p50 5.1 s, p95 5.6 s (8/10 were fillers or progress lines) | p50 7.5 s, p95 12.6 s (no fillers; 2/10 were the one progress line after 8 s) |
| End of speech → first tutor words | p50 **10.7 s**, p95 23.0 s | p50 **7.5 s**, p95 16.2 s |
| End of speech → turn closed | p50 1.64 s | p50 1.89 s (final transcript 0.49 s after speech; the rest is the turn detector, 0.1–2 s) |
| Turn closed → tutor's first text | p50 8.7 s | p50 3.9 s (max 14 s when it calls tools first) |
| Barge-in: audio stops | p50 811 ms (0/3 ≤ 300 ms) | p50 473 ms (1/3 ≤ 300 ms) |
| Barge-in: stored stopped + spoken / answer on topic | 2/3 / 3/3 | 3/3 / 2/3 |
| Thinking pauses cut | 2/3 | 2/3 |
| Named passages right page / wrong highlights | 6/6 / 0 | 6/6 / 0 |
| Screen vs voice | tools landed 0.7–12.7 s after the first sound and **2.4–10.4 s before the tutor's first words** | 14 gated tools: when text came first, applied **0.07 s** (p50) after their sentence started; when the tutor acted before saying anything, the screen led its first sentence by 2.4 s (p50); \|skew\| p95 3.2 s, max 3.5 s; no forced holds, nothing dropped |
| Test 6, scrolling away (p. 79 → 86, p. 73 → 88) | S9: stopped and asked after 2.2–2.4 s | not interrupted either time; the next question was answered about the new page (while, p. 86; break, p. 88) |

What this means: the tutor's words come ~3 s sooner at the median and ~7 s sooner in the tail, and the screen now moves with the sentence that leads to it instead of tens of seconds ahead. The first *sound* is later because the fillers are gone. Most of the remaining time is the tutor itself (Kimi, reasoning off) calling tools before it says anything; the next levers are the voice model (now in Settings) and ElevenLabs Flash once the key allows it (first audio 0.47–0.5 s after a sentence with Grok here; ElevenLabs Flash typically ~0.1–0.3 s). Runs: `before-main`, `after-main`, `after-task`, `after-smoke3` in the `voice-logs` volume.

Spend for these runs: $0.55 by the ledgers (tutor turns $0.34, ASR $0.07, TTS $0.13), ElevenLabs free-tier credits ~790.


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
- **OpenRouter audio endpoints exist** and work with our key. `GET /api/v1/audio/transcriptions/models` lists 32 ASR models, `/audio/speech/models` 44 TTS models; non-streaming (one request per utterance / sentence). Avoiding `openai/` and `google/`:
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
| 7 | 30 min, ≥ 60 turns: recall 4/5 at min 25–30, 3 rules ≥ 90% | | **PASS** (with a caveat): 60 turns in 29 min; at minutes 25–26 it recalled **5/5** facts (name as the ASR heard it, "Maura"; goal, misconception, page 77, parameter vs argument). Rules: German word **100%**, page number **100%**, ≤ 3 sentences **58/60 (97%)** for the tutor's own text, but only 33/60 when the worker's progress fillers ("Still working on it.") are counted as part of the answer | **FAIL**: the Phonic session **dropped twice** (4506 "WebSocket input/output timed out": after 4 min in one run, after 22 min in the other); the worker's restart didn't fire in that run (a case bug, fixed since, not re-run), so minutes 25–30 had no voice: recall **0/5**. Before the drop: German-word rule 10%, page rule 34%, ≤ 3 sentences 64% (the voice layer doesn't apply rules it hands to the tutor) |
| 8 | Switch provider by config only | only `voice.yaml` changes | **PASS**: cascade ↔ Phonic, tutor model, reasoning, ASR (hedged pair) and TTS all switched by editing `voice.yaml` between calls (read per call, no restart); tests 1, 4, 7 reran without code changes. (Bug fixes did land between runs during the spike; the switch itself never needed code.) | same |
| 9 | One call = one chat | transcript, tools, voice fields in `chats/<id>.jsonl`; one commit per turn; memory after idle; "start call" continues the chat | **PASS after a fix**: every call's turns are in `chats/<id>.jsonl` with `voice: true`, `asr` and the `call` record on user messages (54/54 in the 53-turn run), `voice: true` on answers, tool calls in `tools`, cut answers `stopped` + `spoken` (15/15), the Phonic layer's own lines with `via: "realtime:phonic…"` plus a `call` entry in one `ai: voice call …` commit. One commit per turn held until a barge-in cancelled a turn mid-commit and left a stale `.git/index.lock`; from then on commits failed (23 turns of that run stayed uncommitted). Fixed (shielded commit, no cancel while saving) and re-checked: one commit per turn again. Memory consolidation ran after each call went idle (`ai: memory from chat …` commits; preview idle set to 180 s). A second call started from the 53-turn chat continued it: "What was the last thing we discussed?" → "you summing up recursion: it needs a base case and progress toward it… page 65" | same server path; Phonic lines stored via `voice_append` |
| 10 | iPad audio, speaker, 10 min | no echo self-interruptions, stable mic, route change | **device only**: checklist [apps/ipad/S9-DEVICE-CHECKLIST.md](../../apps/ipad/S9-DEVICE-CHECKLIST.md) | same |
| 11 | Cost within ±30% of §7, in `costs.jsonl` | | **PASS**: **$1.17/h** measured (37-min call: tutor $0.47, TTS $0.23, ASR $0.02); §7 "cascade, Haiku-class" $0.7–1.7/h. All lines in the ledger (`turn`, `voice_stt`, `voice_tts`) | **PASS**: **$5.2–5.3/h** (Phonic $4.20/h + tutor turns $0.7–1.0/h); §7 $4.5–5. Ledger `voice_realtime` (now from Phonic's billed durations) |


## Findings behind the table
- **Where the cascade's time goes** (final run, p50): VAD silence 0.35 s, then batch ASR through OpenRouter 0.4–2 s (hedging two models trims the tail), then the turn detector and endpointing, together **3.4 s** from the end of speech to a closed turn on this loaded host (2.1 s in the lighter-load run); then the tutor **3.1 s** to its first text (it often reads or navigates first); then TTS 0.25–0.33 s. The cascade can only reach the §9 target with a **streaming ASR** (final transcript ~0.1 s after speech instead of a 0.5–2 s upload), a **dedicated or unloaded CPU** for VAD and the turn model, and a tutor first token under ~1 s. None of those is available with an OpenRouter-only setup on this shared VPS.
- **The tutor as the LLM step works.** Every voice turn is a normal tutor turn: same tools (navigate/highlight/annotate reached the reader as client tools), steering, ledger, memory. The voice prompt (short spoken sentences, no Markdown, first sentence before any tool call) was followed; answers to "in detail" prompts are still long.
- **Barge-in mechanics work; the 300 ms target doesn't.** LiveKit stops playout after `min_duration` of learner speech (0.2 s) plus VAD onset and transport: 0.5–1.4 s in practice. The data side is right: the cut answer is stored `stopped: true` with `spoken` = what had played (also when the answer had finished generating and was still playing: `cut_turn`), and the next turn's history shows "[the learner interrupted here]", so 10/10 follow-ups addressed the interruption.
- **Steering vs stop:** while the tutor works silently, an utterance steers the running turn (redirect "only section 3.2" worked within the turn). If the learner keeps talking before hearing anything, the fragments become one turn (a steer would only be read after a full answer to the first fragment). A steer that the turn never read (`steers_unused`) is sent as a turn of its own.
- **Phonic as a voice layer:** fast to acknowledge (2.7 s p50 here, 0.4–1 s in quiet moments) and natural, but it **answered some book questions itself or dropped them** (4/12 named-passage prompts never reached the tutor), its **turn-taking cut 5/6 thinking pauses**, LiveKit's Phonic plugin does not support `interrupt()` or mid-session instruction updates, and **one 30-minute session died after 4 minutes** (Phonic WebSocket closed with 4506 "input/output timed out"; LiveKit then sat silent). The worker now restarts and reseeds a dropped realtime session.
- **Voice profile matters more than the voice stack.** Kimi with low reasoning: 8–17 s to first audio. MiMo-v2.6-flash: fastest, but looped on failed highlights (up to 320 tool calls in one turn) and made wrong highlights. Kimi with reasoning off: 18/20 named passages, one wrong highlight.
- **Self-hosted LiveKit was fine:** one UDP port and ICE/TCP through the firewall, signalling through our Caddy, no TURN; media connected every time (worker, simulated learner, browsers via the public host candidate 5.9.39.154:7882); LiveKit used ~1–2% CPU. The worker used 0.5–1 core per call and ~1.6 GB with the turn model loaded.
- **A server bug surfaced and was fixed:** a turn cancelled by a barge-in while committing killed `git` mid-write; the stale `.git/index.lock` made every later commit in that project fail (turns stayed in the working tree). The AI-turn commit now runs shielded and `chat_stop` / `interrupt` don't cancel a turn that is saving.


## Spend
Budget $10. Actual, from the providers:
- **Phonic: 51.97 billed minutes = $3.64** (Phonic's conversation durations at $0.07/min). The preview ledger shows $5.94 for Phonic because the worker first estimated from wall-clock time and could not see sessions that had already died; it now records Phonic's own billed seconds.
- **OpenRouter credits: about $1.55** (key usage: $0.68 on 2026-12-04 UTC after the spike started, $0.87 on 2026-12-05 UTC; the key is shared with the main app, so this is an upper bound for the spike).
- **Kimi (BYOK at the provider, not in OpenRouter credits): $1.56** by the ledger's catalog-price estimate (OpenRouter's BYOK counter shows $3.40 for the day across the whole key).
- Preview ledger (`<data_dir>/costs.jsonl` of `api-voice`): turns Kimi $1.56, MiMo $0.39, DeepSeek $0.04, TTS $0.86 (1228 sentences), ASR $0.08 (523 requests, both hedged models), Phonic $5.94 (estimate, see above): **$8.86** total.
- **Total ≈ $6.8** (upper bound ≈ $8.6 if all of the day's BYOK usage were the spike's). Under the $10 cap.


## Recommendation
- **Cascade vs Phonic: the cascade stays the default** (research note recommendation confirmed), but **neither config passes the latency, barge-in or pause tests on this host**. The cascade is right where it matters for a tutor: tool accuracy 18/20 with every turn a real tutor turn, data model correct, $1.2/h. Phonic is quicker to say *something*, but it bypassed the tutor on a third of the book prompts, cut learners off in pauses, cost ~4.5× more, and its session dropped once. Keep Phonic as an optional mode (pronunciation practice), not a default.
- **Voice profile: Kimi-k3.1-pro with reasoning off** for voice turns (`tutor_model` / `tutor_reasoning` in `voice.yaml`). Not the chat default with reasoning (8 s to first token), not MiMo (tool loops).
- **Self-hosted LiveKit: OK.** Keep it (two ports, our Caddy, no TURN so far). Give the voice worker guaranteed CPU (CPU shares are set; dedicated cores would be better) because VAD and the turn model run in real time on a host that is often at load 60–80.
- **Before a voice MVP:** a streaming ASR key (Deepgram Flux or Soniox: removes ~1–2 s), playback-gated highlights (hold visual tool calls until TTS reaches their sentence), fewer canned fillers (narrate only from real tool events), and Phonic-side VAD tuning if Phonic stays. Then rerun tests 1–3 here, and the device checklist.
- A **proposed** decision records this: [0022](../../docs/decisions/0022-voice-mode.md).


## Open issues
- **Latency, barge-in and pauses fail** for both configs (tests 1–3); see the recommendation for the fixes to try. Host load makes the numbers worse than the design.
- **OpenRouter has no streaming ASR**; batch ASR adds 0.5–2 s per turn. Deepgram/Soniox/Cartesia/ElevenLabs direct plugins are wired but untested (no keys).
- **Highlights vs speech:** tools run when the tutor generates them, so highlights lead the spoken sentence when the tutor calls tools first, and lag behind the progress fillers. Playback-gated client tools are not built.
- **Phonic:** sessions can drop (4506 I/O timeout; restart/reseed added but not yet exercised by a drop); the voice layer sometimes answers book questions itself; "forget it" did not cancel a running delegated turn; LiveKit's plugin can't `interrupt()` or update instructions mid-session.
- **MiMo-v2.6-flash tool loops** (320 tool calls in one turn) show the harness needs a cap on repeated failing calls per turn, independent of voice.
- **Web panel:** a voice user's transcript appears only when the turn ends (no event carries the user message); realtime small-talk lines (`voice_append`) are not broadcast until the chat is reopened.
- **Concurrent calls in one project** share MEMORY.md and, until the fix above, could end up with a stale git lock. One call at a time per project is the expected use anyway.
- **iPad:** the native changes are compiled by CI only; nothing has run on a device yet (test 10).
- **Test 5:** the "small question while a task runs" restarted the task instead of being answered on the side when the task had produced no tutor text yet (the fragment-merge rule); progress lines are mostly canned fillers.


## How to try it
**PC (live, since the voice rework):** in the app, open a book and the tutor panel; with the composer empty, the **voice button** sits at its right (where send is). Allow the microphone. Talk; the orb at the bottom of the panel shows who is talking (blue: you, warm: the tutor, a slow pulse: thinking), the tutor answers in a few sentences, moves and highlights the book as it says so, and longer detail appears in the chat. Mute and end call sit next to the orb. Starting a call from an existing chat continues that chat. Headphones are recommended on PC.
- Voice, speed, language, voice model and Phonic: **Settings** (⌘K → "Voice settings"); they apply from the next call. `deploy/voice/voice.yaml` holds the server defaults.

**iPad:** install the CI artifact **`learnhub-unsigned-ipa`** from the PR's latest `ipad` workflow run, set the server to `https://voice.learnhub.5.9.39.154.sslip.io` at login, and follow [apps/ipad/S9-DEVICE-CHECKLIST.md](../../apps/ipad/S9-DEVICE-CHECKLIST.md) (test 10 and the subjective feel).

**What runs on the VPS (not in git, removable):** `compose.override.yaml` and `s9/` in `/home/processing/learnhub-deploy` add `livekit`, `voice` and `api-voice` (images `learnhub-voice:s9`, `learnhub-api:s9` built from this branch, own volumes `repos-voice`, `server-voice`, `voice-logs`); two site blocks were appended to that clone's `deploy/Caddyfile` (`lk.` and `voice.` hosts) and Caddy was reloaded without a restart. The production `api`, `caddy`, `seaweedfs` and `sandbox` containers were not restarted or changed. To remove: delete `compose.override.yaml` and `s9/`, `docker compose rm -sf livekit voice api-voice`, `git checkout deploy/Caddyfile`, then `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`. Note: `deploy.sh`'s fast-forward pull will refuse if `main` changes `deploy/Caddyfile` while that local edit is there (e.g. when this PR is merged): restore the file first.


## Reproduce
- Stack: `docker compose -f compose.yaml -f deploy/compose.voice.yaml up -d` with `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LEARNHUB_VOICE_WORKER_TOKEN`, `PHONIC_API_KEY` in `.env` (see `deploy/env.example`), the `lk.<host>` site in Caddy, 7882/udp and 7881/tcp open.
- A run: `docker compose run --rm sim python -m sim.learner --script sim/scripts/s9-main.yaml --project <p> --chat <new chat id> --log /data/voice-logs/run.jsonl`, then `python -m sim.analyze --script sim/scripts/s9-main.yaml --sim /data/voice-logs/run.jsonl --brief` (`--kind task|long` for the other scripts). The sim needs the LiveKit keys, the worker token and `OPENROUTER_API_KEY` in its environment (it mints its own call token, like the call button would).
- Switch providers: edit `voice.yaml` (`mode: cascade|realtime`, `stt`, `tts`, `tutor_model`, `tutor_reasoning`); it applies from the next call.
