# Research notes

Dated snapshots of what we found. **Never rewrite a note:** if the facts change, add a new dated note and link the old one as superseded. Decisions (`../decisions/`) cite these notes.

Evidence labels used in the notes:
- **verified:** read in source code or official docs
- **vendor:** comes only from the company's own pages
- **third-party:** blogs and aggregators
- **anecdotal:** Reddit, Hacker News, GitHub issues

| Note | Topic |
|---|---|
| [2026-12-03-distillcourse](2026-12-03-distillcourse.md) | What the earlier project (distillcourse) built, why it cost so much, what's reusable |
| [2026-12-03-competitors](2026-12-03-competitors.md) | Goodnotes, MarginNote, Heptabase, NotebookLM and others: what their AI actually does |
| [2026-12-03-ipad-platform-and-ink](2026-12-03-ipad-platform-and-ink.md) | Web vs native vs hybrid on iPad; Pencil latency; how Goodnotes did it; anchoring across PDF engines |
| [2026-12-03-goodnotes-engine](2026-12-03-goodnotes-engine.md) | How Goodnotes' own ink engine works and why they ported it to the web |
| [2026-12-03-harness-and-backend](2026-12-03-harness-and-backend.md) | Agent harness options, sandboxes, tools that act in the client, MCP, storage, PDF ingestion |
| [2026-12-03-perplexity-landscape](2026-12-03-perplexity-landscape.md) | Perplexity brief: landscape, agents inside readers, "Claude Code for textbooks", learning science |
| [2026-12-03-prior-art-deeptutor-learnharness](2026-12-03-prior-art-deeptutor-learnharness.md) | DeepTutor (Apache-2.0) and LearnHarness (AGPL) checked against their code |
| [2026-12-03-prior-art-reader-agent-tools](2026-12-03-prior-art-reader-agent-tools.md) | llm-for-zotero, MCP pdf-server, pdf-reader-writer-mcp, Nutrient and Syncfusion tool APIs |
| [2026-12-03-prior-art-tutors-and-fsrs](2026-12-03-prior-art-tutors-and-fsrs.md) | Socratic tutor skills, Curio, claude-tutor variants, FSRS libraries |
| [2026-12-04-voice-mode](2026-12-04-voice-mode.md) | Voice mode: cascade vs speech-to-speech, LiveKit Agents, providers, costs, S9 plan |
| [2026-12-04-two-page-spreads](2026-12-04-two-page-spreads.md) | Two-page spreads and paged navigation: pdf.js modes vs our custom reader, PDFKit two-up and overlays, recommended modes and effort |
| [2026-12-04-tutor-evals](2026-12-04-tutor-evals.md) | Tutor evals: 21 scenarios on the real web app, Kimi K3.1 Pro vs DeepSeek V4.1 Flash, prompt and skill tuning, before/after, default model |

Local clones (read-only, may disappear): `/tmp/research/prior-art/*`, `/tmp/research/distillcourse`.
