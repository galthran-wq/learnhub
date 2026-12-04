# Voice mode: speech-to-speech vs cascade, frameworks, clients, cost

Date: 2026-12-04 · Method: web research (Artificial Analysis, David AI DIAL, Sierra τ-Voice, vendor docs and AsyncAPI specs, LiveKit plugin source on GitHub, third-party write-ups) · Evidence: mixed (labelled below)

Goal: talk with the tutor while reading, with the tutor moving and highlighting the book as it speaks. Switch speech providers by config.

## Summary
- **Default: a cascade.** VAD + semantic turn detection → streaming ASR → **our existing tutor** (unchanged: memory, skills, quote verification, one commit per turn) → streaming TTS. One brain, no context-length degradation in the voice layer, every turn lands in `chats/<id>.jsonl` as today.
- **Speech-to-speech (S2S) is an optional mode**, used as a thin voice layer that delegates to the tutor (architecture b). It's mainly for pronunciation practice and the most natural turn-taking. Try **Phonic-1.1** first (best independent scores, LiveKit plugin, silent context injection, async tools), then **Gemini 4 Live** (cheapest, fastest first audio, 99 languages, but a preview with 15-minute sessions).
- **Framework: LiveKit Agents** (Apache-2.0) with a **self-hosted LiveKit server** on the VPS. It has cascade and realtime plugins behind one `AgentSession`, has the only maintained Phonic plugin, and has native Swift and JS client SDKs. Needs **7881/tcp + one UDP port (7882)** in the firewall. Signalling goes through our Caddy on 443. No TURN at first.
- **Cost per study hour (rough):** cascade ≈ $2–3 (Sonnet 5.5) or ≈ $1–1.5 (Haiku 5.5); Phonic ≈ $4.20 + tutor tokens; GPT-Live ≈ $3 + backend; Grok ≈ $4.80; Gemini 4 Live ≈ $1–4 depending on context growth.
- **Main risks:** the tutor's time to first token in voice (1–2.5 s with our context), S2S quality falling off in long sessions (the user's GPT-Live experience; there are no public long-session evals of commercial models), timing highlights to speech, and audio on WKWebView (echo cancellation, audio session).

## 1. Quality of the speech-to-speech models

### Independent scores
Artificial Analysis (AA) Speech to Speech page, read 2026-12-04 (verified). The index weighs four parts equally: Big Bench Audio (reasoning), τ-Voice 2.0 (agentic tool use), Arena Elo (blind human preference) and Task Success. TTFA = time to first audio.

| Model | AA index | Big Bench Audio | τ-Voice 2.0 | Arena Elo | Task success | TTFA | AA cost / h input audio |
|---|---|---|---|---|---|---|---|
| **Phonic 1.1 (High)** | **89.1** | 99.5 | **82.8** | 1050 | 92.9 | 0.80 s | $4.20 |
| Phonic 1 (High) | 87.1 | 98.9 | 79.9 | 1007 | 92.3 | 0.61 s | $4.20 |
| Grok Voice 3.0 | 86.9 | 98.5 | 71.6 | 1050 | 94.5 | 0.81 s | $4.80 |
| **Gemini 4 Live (High)** (preview, 2026-12-02) | 83.4 | 98.3 | 75.0 | 945 | 90.7 | **0.39 s** | $4.15 |
| GPT-Live-1 (Astra, medium) | 83.2 | 90.1 | 74.5 | 1004 | 88.1 | 1.34 s | $5.83 |
| Gemini 3.8 Live Extended Thinking | 82.6 | 97.7 | 68.6 | 949 | 87.8 | 1.35 s | $3.50 |
| GPT-Live-1 (Sol, low) | 80.1 | 89.0 | 59.3 | 1019 | 90.7 | 1.24 s | $4.47 |
| Eleven Realtime v1 Max | 77.3 | 98.8 | 47.6 | 995 | 86.2 | 0.57 s | $4.80 |
| GPT-Realtime-2.1 High | 75.2 | 95.8 | 45.7 | 940 | 92.5 | 1.21 s | $10.75 |
| Qwen Audio 3.0 Realtime Plus | 69.5 | 99.2 | 54.6 | 814 | 87.5 | 1.54 s | $4.42 |
| Ming-3.0-audio-flash (open, MIT, 126B MoE) | — | **99.8** | — | — | — | 1.12 s | self-host (8×80 GB) |
| StepAudio 3 Realtime | — | 99.7 | — | — | — | 8.83 s | — |
| Step-Audio R1.1 Realtime | — | 97.6 | — | — | — | 1.53 s | — |

- **Turn-taking (David AI DIAL, 9,055 live calls with human raters; v1.2, 2026-11-18):** share of calls with *no* turn-taking defect: Phonic-1.1 53.7%, Phonic-1 40.8%, Grok Voice 3.0 38.2%, GPT-Live-1 Astra 35.9%, Eleven v1 Max 30.0%, Gemini 3.8 Live 14.4%. These numbers come from the Phonic-1.1 post, and DIAL's own ranking matches their order (vendor, cross-checked with third-party). Even the best model has a defect in almost half of its calls.
- **Groundedness (DIAL Business):** GPT-Live 1 96.7–97.5%, GPT-Realtime-2.1 97.8–99.5%, Grok Voice 3.0 76–88%, Gemini 3.8 Live 79–80%, Gemini 3.1 Flash Live 45–65% (verified, DIAL page). Groundedness matters for a tutor reading from a book. On this measure OpenAI's models lead and Grok and Gemini trail.
- **τ-Voice criticism:** its simulated user reads a transcript instead of hearing audio. A rerun with listening users scored lower (third-party, Veris). τ-Entity (capturing exact values): even the best model gets only 34% across all conditions; Korean 3.5–8.5%, Mandarin 12.5–24.5% (vendor: Sierra). So exact strings in non-English languages are weak everywhere. That's relevant to language textbooks.

### Long sessions and context (the key criterion for tutoring)
- **No public eval measures commercial S2S models over 20–60-minute sessions.** DIAL calls last 2–8 minutes, τ-Voice tasks are short, and AA's questions are single questions.
- **Research says they degrade.** FD-LHB (arXiv 2610.32349): every full-duplex model tested eventually collapses (repetition, silence, gibberish) or runs out of context, which can happen "within minutes"; these are open models. "Style Amnesia" (arXiv 2512.23578): attention to a style instruction falls from about 8% at turn 1 to under 0.6% by turn 4. AudioAgentBench (arXiv 2612.04598): over 75 turns, instruction following and state tracking decline. All third-party.
- **GPT-Live in practice:** developers report the frontend "lacks context", sometimes fails to delegate or speaks before delegating, and conversations get "stuck" as they grow (anecdotal, OpenAI forum). This matches the user's own experience ("quite stupid", instruction following degraded early). GPT-Live summarizes older history in the background and swaps engines at 90% of 128k (verified, docs). That's opaque.
- **Conclusion:** don't make an S2S model the tutor's brain. If S2S is used, keep its own context short: its instructions, a rolling summary and the last few exchanges. Our tutor holds the book, memory and reasoning, and the S2S session is reset or reseeded every N minutes.

### Multilingual
| | Languages | Notes |
|---|---|---|
| Phonic | 51 (verified, docs) | `multilingual_mode`: auto allows at most 2 extra languages; "request" recommended |
| Gemini Live | 99 (verified) | switches language mid-conversation; native-audio context 128k |
| Grok Voice | 20+ (verified) | auto-detects; `language_hint` |
| GPT-Live | voices for en, pt, es, de, fr, hi, ja, ko (verified) | accents inconsistent in French (anecdotal) |
| Cascade | ASR: Soniox 60+, ElevenLabs Scribe ~99, Deepgram Flux Multilingual 10; TTS: Cartesia 42, ElevenLabs Flash 32 | pick per language; swap by config |

## 2. Architectures

| | (a) S2S is the brain | (b) S2S voice + our tutor as delegate | (c) Cascade: ASR → tutor → TTS |
|---|---|---|---|
| Reasoning, long context | S2S model's own (weakest link, degrades) | tutor's; S2S context kept short | tutor's |
| Memory, skills, walkthrough | must be re-expressed as S2S prompt + tools | stay in the tutor; S2S calls `ask_tutor` | unchanged |
| Quote verification | server still verifies every tool call (S2S quotes come from audio transcripts, so expect more refusals) | done inside the tutor turn | unchanged |
| One commit per turn | needs a new rule: commit per S2S reply that changed files | each delegation is one tutor turn = one commit; small talk appended to the chat | unchanged |
| Latency to first word | 0.4–0.8 s | 0.4–0.8 s for small talk; delegated answers take as long as the tutor turn, with S2S filler meanwhile | ~1–2.5 s (§3.3) |
| Prosody, pronunciation, barge-in | best | best | good with a semantic turn detector; no pronunciation hearing |
| Provider lock-in | high (prompts tuned per model) | medium (a small voice prompt + 3 tools per provider) | low (ASR and TTS are commodities) |
| Failure seen in practice | context loss (user's GPT-Live test) | voice layer answers instead of delegating, or speaks before the result (GPT-Live forum) | slow first word; reads Markdown or math badly unless prompted for voice |

**Recommendation: (c) by default, (b) as an optional mode.** (a) is rejected.

### What (b) needs from a provider (the user's key requirement)
The voice layer must stay aware of (1) background tutor work and (2) what the user is doing in the reader:
- **Silent context injection**: push progress ("reading pp. 70–75") and throttled view events ("settled on p. 70 for 2 s", "selected 'Satz 3.2'", "opened note X") without forcing a spoken reply.
- **Async tools**: start `ask_tutor` and keep talking; the result arrives later and is spoken in the model's own words.
- **Cancellation**: cancel or redirect a running task by voice; drop stale results when the user has scrolled away.

| Provider | Silent injection | Async / non-blocking tools | Cancel | Mid-session prompt change | Notes |
|---|---|---|---|---|---|
| **Phonic** | `add_system_message` ("does not make the assistant speak") (verified, AsyncAPI) | `execution_mode: async`; results enter context without forcing a reply; "wait for response" option; sync tools are cancelled by user speech unless `uninterruptible` (verified) | sync: server sends `tool_call_interrupted`; async: we cancel our own work and ignore the result | `update_system_prompt`, `update_tools_subset`, `reset` (verified) | Tool output ≤ 16,000 chars; WS tool timeout 1–180 s; max session 2 h. LiveKit plugin maps system and developer messages to `add_system_message` but does **not** support `update_instructions` mid-session, `interrupt()` or `truncate()` (verified, plugin source) |
| **GPT-Live-1.1** | `session.thinking.append` (silent), `session.commentary.append` (spoken, paraphrased), `session.instructions.append`; ≤ 500 tokens each (verified) | built in: `session.delegation.created` → our backend (client delegation) → append the result | interrupting does **not** cancel backend work; app must stop it (verified) | instructions append only; no `session.update`/`response.cancel` (anecdotal) | Delegation events carry no request text, so the app rebuilds it from transcripts. Pipecat supports client delegation to any LLM via `BackendLLMWorker`; LiveKit has a GPT-Live plugin |
| **Gemini 4 / 3.8 Live** | `send_client_content(turn_complete=False)`; Gemini 4 adds `send_context_update` (instructions + tools) (verified) | `NON_BLOCKING` by default; response `scheduling`: `INTERRUPT` / `WHEN_IDLE` / `SILENT` (verified). On Gemini 4 at LOW/MEDIUM/HIGH thinking, scheduling isn't supported | server discards pending calls on barge-in and reports their IDs (verified) | yes (Gemini 4) | Sessions: 15 min audio-only unless context compression is on; one connection lasts about 10 min, so resume (verified). Free tier data may be used by Google: use the paid tier |
| **Grok Voice 3.0** | `conversation.item.create` without `response.create` (inferred from OpenAI-compatible flow, not documented) | not documented: flow waits for `function_call_output` + `response.create` (verified) | not documented | per-response `instructions` | $0.004 per injected text message adds up with frequent view events |
| OpenAI GPT-Realtime-2.x | `conversation.item.create` (system) without `response.create` | async function calling (model keeps talking while a call is pending) | — | `session.update` | Lower τ-Voice (46%) and price ~2–3× the others |

**LiveKit / Pipecat layer on top:**
- LiveKit Agents ≥ 1.6 (2026-06-11) has **async tools**: `ctx.update()` progress, a `CANCELLABLE` flag with an auto-exposed `cancel_task` tool; by default interruption does not cancel tool work (verified, LiveKit blog). Known bug: with realtime models, a background tool result is dropped if the user speaks while it runs (anecdotal, livekit/agents #8489, 1.8.11). S9 must test this.
- Pipecat: `cancel_on_interruption=False` makes a call async; `cancellable_by_llm=True` adds `cancel_<name>`; late results are injected as a developer message (verified, docs).

### How (b) would look with any provider
- The voice model gets a short prompt and three tools:
  - `ask_tutor(request)`, async: runs one tutor turn in the same chat with the reading device's `device`, so the tutor's client tools go to the reader as today;
  - `cancel_tutor()`;
  - `show(step)`: fires the already verified actions of step *n* of the tutor's answer, so the highlight lands when the voice reaches it.
- Tutor progress (`chat_tool` events) and throttled view changes are injected silently. A rule in the voice prompt: if the user leaves the page a running task is about, ask whether to keep going, or cancel it.
- The S2S session is reseeded from a summary every ~10 min, or when the provider's session expires.

## 3. Cascade design (the default)

### 3.1 Hooking our tutor in as the LLM step
- The LiveKit voice worker runs as its own Compose service from the `api` image. It joins the user's LiveKit room and connects to `api` over the internal project WebSocket like any client.
- Override `Agent.llm_node`: on each end of turn, send `chat_send {chat_id, text: <transcript>, device: <reading device>, voice: true}` and yield the `chat_delta` text into TTS. `llm_node` may yield `str` chunks; an external backend is a documented use case (verified, LiveKit docs). LiveKit's own `chat_ctx` is used only for the last user transcript; history stays on our server.
- **Interruption:** LiveKit truncates playout at the interruption point and keeps one `SpeechHandle`. The worker sends `chat_stop`, and the server stores the assistant message with `stopped: true` plus the text actually spoken. Whether the `llm_node` generator is cancelled on interruption isn't documented: test in S9.
- **Barge-in during a long tool loop:** today a second `chat_send` gets `busy`. Voice needs either stop-and-restart, or the harness's steering (spec 04) to feed the new utterance into the running turn. Steering is better for "no, the other theorem".
- **Progress narration:** the worker speaks short templated lines from `chat_tool` events ("Reading pages 70 to 75") once a turn has been silent for more than ~2 s.
- **A voice skill** (`tutor/skills/voice.md`):
  - short spoken sentences; no Markdown, tables or raw LaTeX (say "x squared");
  - citations are actions, not links: `navigate`/`highlight` before the sentence that discusses the passage;
  - one idea per turn.
- **Timing highlights to speech:** the tutor's tool calls run as soon as they're generated, while TTS lags a few seconds behind. For the MVP, accept the lead and measure it in S9. Later: in voice mode the server holds visual client tools and the worker releases each one when TTS playback reaches its position in the text (LiveKit's timed transcripts give the playback position).
- **View state** is already pushed by the device and read per turn. In voice mode, use the last pushed `view_state` instead of the 3 s `get_view_state` round trip.

### 3.2 Turn detection
| Detector | Type | Languages | Licence | Notes |
|---|---|---|---|---|
| Pipecat Smart Turn v3.2 | audio (Whisper-tiny + classifier, 8 MB CPU) | 23 | BSD-2 | ~10–100 ms on CPU (vendor); 94% on real speech, 1% false cut-offs (third-party, Speko) |
| LiveKit turn detector v1 (audio+semantic) | audio | 14 | LiveKit Model License | full model runs on LiveKit Inference (cloud); a mini model runs locally; better than Smart Turn in one third-party table (Evalgent), worse in another (Speko). The earlier text model is deprecated |
| Deepgram Flux (built into the ASR) | ASR-integrated end of turn | en + 10 (multilingual) | commercial | "<400 ms" end-of-turn (vendor) |
| Silero VAD | voice activity only | any | MIT | always on, under the turn detector |

Self-hosted, the local LiveKit mini model or Smart Turn (it can run inside LiveKit as a custom detector) are the candidates. Studying involves long thinking pauses ("hmm… so the kernel is…"), so allow a long maximum wait and test the false cut-off rate in S9.

### 3.3 Latency budget (time from end of speech to first audio)
| Stage | Realistic | Source |
|---|---|---|
| End-of-turn decision (VAD silence + turn model) | 200–500 ms | third-party budgets; Flux "<400 ms" (vendor) |
| ASR final transcript after end of speech | 60–120 ms | Coval: Scribe v3 Live 82 ms, AssemblyAI 95 ms, Flux 121 ms (third-party) |
| Tutor TTFT via OpenRouter | **0.7–2.5 s** | Sonnet 5.5: 0.68 s at 1k tokens, 1.17 s at 10k, ~7 s at 100k, low effort (third-party, Ravoid); OpenRouter p50 "latency" 1.25 s Haiku 5.5, 1.99 s Sonnet 5.5 (verified) |
| First sentence to TTS first audio | 80–300 ms | Coval TTFA: Inworld Flash 2 81 ms, ElevenLabs Flash v2.5 ~190 ms, Cartesia Sonic 3.6 ~290 ms (third-party) |
| WebRTC both ways | 50–150 ms | LiveKit (vendor) |
| **Total** | **~1.2–3 s** | vs ~0.4–0.8 s for S2S |

How to get toward ~1.2 s:
- low or no effort for voice turns;
- a stable, cached prompt prefix (system, skills, PROJECT.md, MEMORY.md), with the page text after the cache breakpoint;
- a smaller voice context (last ~10 messages plus summary);
- LiveKit **preemptive generation** on the interim transcript (saves 100–300 ms, but costs tokens on false ends of turn);
- send the first sentence to TTS as soon as it's complete (LiveKit `FlushSentinel`);
- a short spoken acknowledgement after ~800 ms of tutor silence ("Let me look at that page"). Use it sparingly: canned filler gets annoying (anecdotal).
- Haiku 5.5 as an optional "voice model" for chit-chat, with Sonnet for explanations, is a later idea. Don't route automatically in v1.

### 3.4 ASR and TTS to try (swappable LiveKit plugins)
| | Candidates | Price |
|---|---|---|
| ASR | Deepgram Flux (en) / Flux Multilingual; Soniox RT (60+ langs, cheapest); ElevenLabs Scribe v3 Live (fastest final, ~99 langs); AssemblyAI Universal-Streaming | $0.12–0.47/h (third-party price tables) |
| TTS | Cartesia Sonic 3.6 (42 langs); ElevenLabs Flash v2.5 (32 langs); Inworld TTS Flash 2 (fastest TTFA) | ~$0.02–0.05 per spoken minute |

### 3.5 Pronunciation
- A cascade can't *hear* pronunciation. ASR word confidence is a weak signal.
- **Azure Pronunciation Assessment** (streaming, ~$1/h, same rate as Azure STT; prosody add-on $0.30/h) scores accuracy, fluency, completeness and prosody against a reference text. Phoneme *names* are given only for en-US (IPA) and zh-CN; other locales get scores without names (third-party, citing Azure docs). It would be a server tool `assess_pronunciation(reference_text)` fed the last user utterance by the worker.
- S2S models hear audio and can comment on pronunciation naturally, but no eval measures how accurate that feedback is.
- **Proposal:** a `pronunciation` skill that switches the call to an S2S agent. In LiveKit, an agent handoff can carry its own `llm` (a realtime model); verify in S9. Azure scores can be given to it as a tool. Same room, same chat file.

## 4. Frameworks

| | LiveKit Agents | Pipecat | Provider-native only |
|---|---|---|---|
| Licence | Apache-2.0 (server, agents, SDKs); turn-detector weights under the LiveKit Model License | BSD-2 (framework, Smart Turn) | n/a |
| Transport | LiveKit SFU (WebRTC) self-hosted or Cloud | SmallWebRTC (P2P from our process, aiortc), WebSocket, Daily, LiveKit | provider WebRTC (OpenAI, Gemini) or WebSocket via our server |
| S2S plugins | OpenAI Realtime, **GPT-Live**, **Gemini Live**, **Grok**, **Phonic** (Python + Node, maintained in livekit/agents), Nova Sonic, Ultravox, Azure… | OpenAI Realtime, GPT-Live (client delegation), Gemini Live, Grok, Nova Sonic, Ultravox, Inworld… **no Phonic** (verified, docs index) | one at a time; write each adapter yourself |
| Cascade | STT/LLM/TTS plugins, turn detector, preemptive generation, interruptions | same, Smart Turn | n/a |
| Async tools | yes (≥ 1.6), `CANCELLABLE` | yes, `cancellable_by_llm` | provider-specific |
| Our tutor as the LLM | override `llm_node` | custom `LLMService` processor | n/a |
| Clients | JS, **Swift**, Android, Flutter, Unity | JS/React, iOS, Android (smaller) | provider JS only |
| Process model | LiveKit server + agent worker (separate service) | can run inside FastAPI | inside FastAPI |
| Ops on this VPS | a UDP port + a TCP port; signalling via Caddy | P2P WebRTC needs a UDP range or TURN for the server peer; WebSocket transport needs nothing new | WebSocket relay through Caddy: nothing new |

**Recommendation: LiveKit Agents, self-hosted LiveKit server.** It has the most S2S plugins (including Phonic), a cascade with the same session API, and mature native and JS clients. An SFU in front of the worker also means the browser plays the agent as a *remote WebRTC track*, which Chrome's echo canceller handles by default. Chrome cancels only PeerConnection audio unless the new `echoCancellation: "all"` mode is used (verified, blink-dev intent, Chrome 141). A plain WebSocket audio relay played through WebAudio would echo on PC speakers.

Pipecat is the fallback. It would run inside the `api` process, has excellent async-tool semantics and GPT-Live client delegation, but has no Phonic and weaker native clients.

Switching providers by config: one `voice.yaml` per workspace or server, e.g. `mode: cascade | realtime`, `stt: soniox`, `tts: cartesia:<voice>`, `realtime: phonic:phonic-1.1 | google:gemini-4-live | openai:gpt-live-1.1`. The worker builds the `AgentSession` from it.

### Self-hosting LiveKit on the shared VPS
- **Signalling:** `wss://lk.<host>` → `livekit:7880` through our Caddy on 443 (a second sslip hostname, same TLS-ALPN certificate flow as 0018).
- **Media:** open **7882/udp** (`rtc.udp_port`: one muxed UDP port instead of 50000–60000) and **7881/tcp** (ICE/TCP fallback for networks that block UDP). Run with `network_mode: host` or set `rtc.node_ip` / `use_external_ip`.
- **TURN:** skip at first. Home Wi-Fi and mobile networks allow UDP, and ICE/TCP covers most of the rest. If needed: embedded TURN/UDP on 3478 and TURN/TLS on **5349** with the Caddy-issued certificate mounted. TURN/TLS on 443 would need Caddy layer-4 SNI routing, a custom Caddy build: not worth it. Port 80 is not needed.
- **Resources:** one room with two participants is negligible for the server. The agent worker needs roughly 0.5–1 GB RAM and one core (Silero VAD + local turn model) (estimate).
- **LiveKit Cloud as a shortcut for S9:** the free Build plan has 5,000 WebRTC minutes, 1,000 agent-session minutes and 5 concurrent sessions (verified, pricing page). The worker can still run on our VPS. Audio then passes through LiveKit's servers (DTLS-SRTP, decrypted at the SFU).

## 5. Clients
- **iPad, the recommended first step: the LiveKit JS SDK in the chat panel (WKWebView).** It's the same code as the PC. WebRTC and getUserMedia work in WKWebView (iOS 14.3+). Needed:
  - Info.plist `NSMicrophoneUsageDescription`;
  - a `WKUIDelegate.webView(_:requestMediaCapturePermissionFor:…)` that grants our origin. If the delegate never calls its handler, getUserMedia hangs silently (third-party);
  - `allowsInlineMediaPlayback = true` and `mediaTypesRequiringUserActionForPlayback = []`;
  - **before** getUserMedia, the shell activates `AVAudioSession` as `.playAndRecord`, mode `.voiceChat`, `.defaultToSpeaker`. Without voiceChat mode the hardware echo canceller is off and speaker playback leaks into the mic (third-party, Capacitor #8176). Keep `echoCancellation: true`: turning it off also turns off AGC and the mic level collapses (WebKit 179411; HA #193 on iPadOS 26).
  - An unsigned sideloaded app needs no entitlement for any of this.
- **Background:** WKWebView capture stops when the app leaves the foreground. That's fine for reading. `UIBackgroundModes: audio` only helps native audio.
- **Fallback: the LiveKit Swift SDK in the shell.** Use it if WKWebView audio fails S9 (echo, route changes, Bluetooth, background). It's more robust (VPIO echo cancellation, route handling) but adds a native voice UI and bridge events (`voice_state`).
- **PC:** the LiveKit JS SDK in the chat panel; Chrome, Firefox and Safari are fine. Recommend headphones for long sessions anyway.
- Client tools keep working unchanged: the worker sends `chat_send` with the reading device's name, so `navigate`/`highlight`/`annotate` reach the iPad's native reader as today.

## 6. Sessions and data
- **One call = one chat.** "Start a call" from a chat continues *that* chat. The cascade needs nothing special: the tutor already loads the last 30 messages plus summary. An S2S session is seeded with the summary and the last ~10 messages: GPT-Live allows ≤ 128 messages / 8,192 tokens; the Phonic plugin folds history into the system prompt; Gemini has `initial_history_in_client_content`.
- **Storage** in `chats/<id>.jsonl` (optional fields added to the contract-11 shapes):
  - user: `voice: true`, `text` = final transcript, `asr: {provider, lang?, confidence?}`;
  - assistant: `voice: true`, `text` = what the tutor generated, `spoken` = what was actually played if it was cut off, `stopped`;
  - S2S small-talk turns: `{role, text, voice: true, via: "realtime:<provider>"}`, with tool calls in `tools`;
  - a call record on the first message: `call: {id, mode, provider, started, ended?}`.
  - No audio is stored by default.
- **Commits:** cascade, one turn = one commit as today. In S2S mode, each `ask_tutor` delegation is a tutor turn and commits itself. Small-talk lines are appended to the chat and committed with the next turn or at hang-up (`ai: voice call …`). `undo` never touches `chats/`.
- **Memory:** unchanged. Consolidation runs when the chat is idle 900 s after hang-up and reads the transcript like any chat. Transcripts are noisier, so the consolidation prompt should tolerate ASR errors.

## 7. Cost per study hour (estimates; Dec 2026 list prices)
Assumptions: 60 min call, the tutor speaks ~40%, ~80 voice turns, ~15k-token cached context per turn.

| Option | Voice cost / h | Brain cost / h | ≈ Total |
|---|---|---|---|
| **Cascade, Sonnet 5.5** ($2/$10 per M) | ASR $0.12–0.47 + TTS ~$0.5–1.2 | ~$0.7–1.5 (cache reads, tool rounds) | **$2–3** |
| Cascade, Haiku 5.5 ($0.10/$0.50 per M, OpenRouter listing) | same | < $0.1 | **$0.7–1.7** |
| Phonic-1.1 | $4.20 ($0.07/min; silence over 10 s billed 95% off) | + tutor turns for delegations | **~$4.5–5** |
| GPT-Live-1.1 | $3.00 active, $1.20 standby (WebRTC) | + backend (our tutor) | **~$3.5–4.5** |
| Grok Voice 3.0 | $4.80 + $0.004 per injected text message | + tutor | **~$5–6** |
| Gemini 4 Live | $0.30 in + ~$0.43 out at list rates, but context is re-billed per turn (AA benchmark: $4.15/h) | + tutor | **~$1–4.5** |
| LiveKit self-hosted | $0 | | |

The existing caps apply (default $5/day, $60/month): an hour a day of voice fits only with the cascade. Voice costs should go into the same `costs.jsonl` ledger.

**Privacy:** book text already goes to the tutor's model provider. Voice adds:
- ASR vendors get the user's audio;
- TTS vendors get the tutor's text, which includes quotes;
- S2S vendors get the audio plus any page text we inject.

Retention:
- Phonic offers zero data retention per conversation (`data_retention_policy`) (verified);
- OpenAI `store` defaults to false, with ZDR for eligible orgs (verified);
- the Gemini paid tier doesn't train on data, but the free tier may (verified, Google terms);
- Grok retention is not documented (unknown).

Send only the visible page text to S2S providers, never whole chapters.

## 8. Risks
| Risk | Mitigation |
|---|---|
| Cascade first word too slow (>2.5 s) with the full tutor context | voice skill + low effort + cached prefix + preemptive generation + filler; measure in S9 |
| S2S degrades in long sessions | voice-layer-only role, short context, reseed every ~10 min; S9 30-min test |
| Voice layer answers itself instead of calling `ask_tutor` | strict prompt + tool-choice tests in S9; prefer the cascade |
| Highlights out of sync with speech | MVP: accept the lead; later: playback-gated client tools |
| Turn detector cuts off thinking pauses | long max wait; measure false cut-offs |
| WKWebView audio (echo, routing) | AVAudioSession voiceChat; Swift SDK fallback |
| Framework bugs with realtime + background tools (#8489) | pin versions; S9 test |
| Gemini 4 Live is a preview; Phonic is a young company | config switch; cascade as default |
| Cost overruns | caps include voice; Phonic's silence discount; prefer cascade |

## 9. Proposed spike S9: voice mode
**Setup:**
- LiveKit server self-hosted on the VPS (fallback: LiveKit Cloud free tier);
- one voice worker with `voice.yaml` switching between **cascade** (Soniox or Deepgram ASR → our tutor via `llm_node` → Cartesia or ElevenLabs TTS) and **Phonic-1.1** in architecture (b);
- Gemini 4 Live as the third config if time allows;
- clients: the JS SDK in the PC chat panel and in the iPad WKWebView panel.

**Script:**
- a fixed 30-turn study script on a test textbook (S3 corpus), English plus one other language;
- run by the user on device, with a TTS-driven "simulated learner" for the repeatable parts;
- all events logged with timestamps (end of speech, first audio, tool call sent and acknowledged, highlight shown).

| # | Test | Pass |
|---|---|---|
| 1 | Latency to first word (end of user speech → first agent audio), 30 turns | Cascade: p50 ≤ 1.5 s, p95 ≤ 2.5 s. S2S: p50 ≤ 0.9 s for small talk; delegated answers have a spoken acknowledgement ≤ 1 s and the answer ≤ cascade p50 + 0.5 s |
| 2 | Barge-in: the user interrupts 10 times mid-sentence | Agent audio stops ≤ 300 ms after the user starts; the tutor turn is stopped (`stopped: true`, `spoken` = what was heard); the next answer addresses the interruption 10/10 |
| 3 | Thinking pauses: 10 utterances with 1–2.5 s mid-sentence pauses | ≤ 1 false cut-off |
| 4 | Tool accuracy: 20 prompts that need `navigate` / `highlight` / `annotate` on named passages | ≥ 18/20 correct page and passage, 0 wrong highlights (refusals are fine); highlight shown ≤ 1 s before or after the sentence that refers to it (record the skew) |
| 5 | Long delegated task (e.g. "make a map of chapter 3"): progress narration, then the user redirects mid-way ("only section 3.2") | No silence > 4 s while it runs; a small question asked meanwhile is answered; the redirect cancels or steers the task within one turn; the result is spoken in the agent's own words and committed once |
| 6 | Scrolling away: during an explanation of p. 70, the user scrolls to p. 85 and stays for 3 s | The agent notices within 5 s (pauses, or asks whether to continue); a pending task about p. 70 is cancelled or confirmed, and its stale result isn't spoken unasked |
| 7 | 30-minute session (≥ 60 turns): context retention and instruction following | At minutes 25–30, the agent correctly recalls 4/5 facts from minutes 1–5 (the user's stated goal, a misconception, a page, a term), and still follows 3 rules set at the start (e.g. "answer in ≤ 3 sentences", "speak <language> for vocabulary", "always cite the page") in ≥ 90% of checked turns. Run for the cascade and the S2S config; record the S2S drop-off |
| 8 | Switch provider by config: cascade ↔ Phonic (↔ Gemini) | Only `voice.yaml` changes (no code changes); tests 1, 4 and 7 rerun without changes |
| 9 | Data: one call = one chat | The transcript, tool calls and `voice` fields are in `chats/<id>.jsonl`; one commit per tutor turn; memory consolidation picks up the call after idle; "start call" from an existing chat continues it with context |
| 10 | iPad audio in WKWebView with the speaker on, 10 min | No echo-triggered self-interruptions; mic level stable; survives a route change (headphones in and out) |
| 11 | Cost | Measured $ per hour within ±30% of §7, logged in `costs.jsonl` |

**Fail handling:**
- 1 fails for the cascade: try a voice-only context profile (Haiku 5.5, fewer messages) before giving up on it.
- 7 fails for S2S: keep S2S only for the pronunciation skill.
- 10 fails: move audio to the LiveKit Swift SDK.

## Sources
Quality and evals:
- https://artificialanalysis.ai/speech-to-speech · https://artificialanalysis.ai/articles/announcing-the-artificial-analysis-speech-to-speech-index
- https://research.withdavid.ai/blog/dial · https://phonic.ai/blog/phonic-1-1 · https://phonic.ai/blog/phonic-1
- https://sierra.ai/blog/tau-voice-benchmarking-real-time-voice-agents-on-real-world-tasks · https://sierra.ai/blog/tau-entity-can-voice-agents-get-the-details-right · https://veris.ai/blog/tau-voice-is-an-unrealistic-benchmark
- https://arxiv.org/abs/2610.32349 · https://arxiv.org/html/2610.34991 · https://arxiv.org/html/2512.23578 · https://arxiv.org/pdf/2612.04598
- https://community.openai.com/t/introducing-gpt-live-1-in-the-api/1396471
- https://rits.shanghai.nyu.edu/ai/inclusionai-open-sources-ming-3-0-audio-a-126b-audio-llm/

Provider docs:
- Phonic: https://docs.phonic.ai/llms.txt · https://docs.phonic.ai/asyncapi.yaml · https://docs.phonic.ai/docs/build/tools/tools_overview.md · https://docs.phonic.ai/docs/build/tools/websocket_tools.md · https://docs.phonic.ai/docs/build/tools/how_tools_execute.md · https://docs.phonic.ai/docs/build/agents/supported_languages.md · https://phonic.ai/
- OpenAI GPT-Live: https://developers.openai.com/api/docs/guides/live · https://developers.openai.com/api/docs/guides/live-delegation · https://developers.openai.com/api/docs/guides/live-conversations · https://tokencost.app/blog/gpt-live-1-api-pricing-per-minute
- Gemini Live: https://aistudio.google.com/docs/live-api/tools · https://aistudio.google.com/docs/live-api/capabilities · https://www.digitalapplied.com/blog/gemini-4-live-vs-gpt-live-1-1-vs-grok-voice-3-cost
- Grok: https://docs.grok.com/docs/guides/voice/agent · https://kie.ai/blog/grok-voice-3-0-pricing

Frameworks:
- https://docs.livekit.io/agents/models/realtime/ · https://docs.livekit.io/agents/models/realtime/plugins/phonic/ · https://github.com/livekit/agents/tree/main/livekit-plugins/livekit-plugins-phonic · https://docs.livekit.io/agents/build/nodes/ · https://livekit.com/blog/async-tools-voice-agents · https://github.com/livekit/agents/issues/8489 · https://docs.livekit.io/home/self-hosting/ports-firewall/ · https://livekit.com/pricing
- https://docs.pipecat.ai/llms.txt · https://docs.pipecat.ai/pipecat/learn/function-calling.md · https://docs.pipecat.ai/api-reference/server/services/s2s/openai-live.md
- https://www.offnote.co/writings/slow-tool-calls-in-voice-agents

Cascade parts:
- https://benchmarks.speko.ai/turntaking/ · https://www.evalgent.com/blog/end-of-turn-detection-flux-silero-turn-detector
- https://micdrop.dev/blog/top-speech-to-text-apis-voice-agents · https://www.dograh.com/hub/blogs/best-stt-apis-voice-agents · https://www.coval.ai/blog/time-to-first-audio-ttfa-benchmark/
- https://openrouter.ai/compare/anthropic/claude-haiku-5.5/anthropic/claude-sonnet-5.5 · https://ravoid.com/blog/time-to-first-token/
- https://www.marktechpost.com/2026/08/30/lowest-latency-inference-apis-for-voice-and-realtime-agents-a-time-to-first-token-ttft-first-benchmark/
- https://api.toneperfect.app/blog/pronunciation-assessment-api-pricing-compared/ · https://azure.microsoft.com/en-us/pricing/details/speech/

Clients:
- https://github.com/ionic-team/capacitor/issues/8176 · https://bugs.webkit.org/show_bug.cgi?id=179411 · https://github.com/jxlarrea/voice-satellite-card-integration/issues/193 · https://real-time-media-architecture.com/webrtc-protocol-stack-signaling-servers/cross-browser-debugging/debugging-webrtc-on-safari-and-ios-wkwebview/ · https://www.mail-archive.com/blink-dev@chromium.org/msg14475.html
