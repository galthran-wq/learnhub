# 08: Roadmap

Riskiest first. **The first epic is spikes:** small throwaway prototypes, each with explicit pass/fail checks. We build the product only on top of answers we've verified. If a spike fails, it triggers its decision's "revisit when" section.

## Epic 0: Spikes
| # | Question | Pass when | Decision at stake | Status |
|---|---|---|---|---|
| **S1** | Can we write **live on a scrolling PDF** with PDFKit + PencilKit? | Strokes stay on the right page and spot through scroll and zoom (XCUITest); there's no flicker or blur at 1×–4× zoom; save and reload work and the PNG matches; a 300-page textbook scrolls smoothly; **you approve the Pencil feel on device (sideloaded IPA)** | [0002](../decisions/0002-native-ipad-reader.md), [0006](../decisions/0006-ink-storage.md) | ✅ PASS in simulator; **your device test pending** (feel, zoom sharpness A/B, scroll) ([results](../../apps/ipad/S1-RESULTS.md)) |
| **S2** | Do **PDFKit and pdf.js agree** on the same PDF? | On 5 test books (incl. two-column, rotated and cropped pages): page sizes match; the same quote resolves to rectangles within about 1 pt in both readers; the ink PNG overlays at the same spot on the PC | [0002](../decisions/0002-native-ipad-reader.md), [0005](../decisions/0005-quote-anchors.md) | ✅ PASS with conditions ([results](../../spikes/s2-pdf-parity/README.md)) |
| **S3** | Does **quote verification** hold up on real textbooks? | Over 200 AI-style quotes (exact, paraphrased, hyphen-broken, wrong page), at least 95% resolve correctly, and no wrong highlights (refusals are fine) | [0005](../decisions/0005-quote-anchors.md) | ✅ PASS ([results](../../spikes/s3-quote-verification/README.md)) |
| **S4** | Does the **native reader + web panels** shell work? | Native PDF view and a WKWebView chat panel side by side; the bridge round-trips `navigate`/`highlight` in under 100 ms; hardware keyboard shortcuts reach both | [0003](../decisions/0003-swift-shell-not-capacitor.md) | ✅ PASS; p95 latency and Esc to check on device ([results](../../apps/ipad/S4-RESULTS.md)) |
| **S5** | Does the **cloud iOS pipeline** work? | A push builds on a GitHub Actions macOS runner, runs XCUITest, uploads screenshots, and produces an unsigned IPA you can sideload | [0014](../decisions/0014-ios-builds-in-cloud.md) | ✅ PASS ([results](../../apps/ipad/README.md)) |
| **S6** | Are **canvas pages** practical? | Free placement of text boxes, images and a PDF snippet with ink on top on iPad; viewable on the PC; the AI can add an element at a position | [0017](../decisions/0017-notes-are-block-documents-with-ink.md) | ✅ PASS ([results](../../apps/ipad/S6-RESULTS.md)); follow-ups: a bundled open font family, auto-height text boxes, device check of drag smoothness |
| **S7** | Does the **web reader + map** work in a browser? | Vite + React pdf.js reader: select text → quote → highlight with glyph-geometry rects matching S2; the ink PNG stays aligned at 1×–4× zoom while scrolling; a map from `maps/*.json` with drag, submaps and nodes that jump the reader to their anchor; the AI adds nodes without overlaps; works in Chromium and WebKit (touch) | [0004](../decisions/0004-web-ui-vite-react.md), map format in [02](02-workspace-and-formats.md) | ✅ PASS; freehand feel vs PencilKit to judge on device ([results](../../apps/web/S7-RESULTS.md)) |
| **S9** | Does **voice mode** work while reading, and can providers be switched by config? | Self-hosted LiveKit voice worker; `voice.yaml` switches a **cascade** (streaming ASR → our tutor via `llm_node` → streaming TTS) (also an OpenRouter-only variant: its `/audio/transcriptions` and `/audio/speech` endpoints, one key) and **Phonic-1.1** as a voice layer delegating to the tutor, plus **GPT-Live** for comparison; PC and iPad panel; 30-turn study script. Pass criteria: latency to first word, barge-in, false cut-offs, tool accuracy, long delegated task with narration and redirect, noticing the user scrolling away, 30-minute context retention, config-only provider switch, one call = one chat, no echo on iPad speaker, cost within ±30% (full list in the research note §9) | [voice-mode research](../research/2026-12-04-voice-mode.md), proposed [0022](../decisions/0022-voice-mode.md) | ❌ FAIL on latency, barge-in and pauses (both configs); architecture, data, config switch and cost pass; device test pending ([results](../../spikes/s9-voice/RESULTS.md)) |

Order: S5 first (everything else needs CI), then S1 and S2 (the biggest risks), then S3, S4 and S6.

## Epic 1: the MVP
Defined in [10](10-mvp.md): milestones M1–M9, from the server and deploy to the sandbox.

## Later
- Offline on the iPad; passkeys.
- More strategies (`socratic`, `discovery`, `review`) and spaced repetition (if retention turns out to be a gap).
- EPUB and audio sources; an MCP server; ink editing off the iPad.
