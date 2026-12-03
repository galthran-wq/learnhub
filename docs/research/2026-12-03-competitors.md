# Competitor landscape

Date: 2026-12-03 · Method: web research by a subagent (third-party heavy; check prices against vendor pages) · See also the [Perplexity brief](2026-12-03-perplexity-landscape.md)

| Product | Closest to us in | Missing for us |
|---|---|---|
| **Goodnotes** (iPad, iPhone, Mac, Android, Windows, web since Jan 2026) | Best ink plus PDF; Goodnotes AI with citations, math checking, "Create Mode" | AI cannot highlight, navigate or anchor; no project memory; proprietary `.goodnotes` format; iPad ink on the web only through Goodnotes Cloud |
| **MarginNote 4/5** (5.0.0 on 2026-10-28; Apple only) | Mind map linked to excerpts; AI auto-highlight; book breakdown; accept/reject for AI edits; CLI for outside agents (edits need the Max tier); spaced repetition | No web or PC; proprietary storage; complex UI; no markdown/SVG artifacts |
| **Heptabase** (desktop, web, mobile) | AI sees the active PDF page and selection; `/break-down-book`; AI Tutor; MCP and CLI; bring your own key | No Pencil ink; AI cannot highlight or move the view; not plain files |
| **LiquidText** | Excerpts on a canvas linked back to the source | Thin AI; no web; reports of data loss |
| **Notability** | "Learn": quizzes, flashcards | AI generates content; it doesn't read with you |
| **Readwise Reader** | Ghostreader creates highlights by exact text; MCP; CLI | Articles rather than textbooks; no ink; PDF support has bugs |
| **NotebookLM / Gemini Notebook** | Grounded Q&A, Learning Guide tutor, quizzes | No original-layout reader, no annotation, no file ownership |
| **Zotero (+ AI plugins)** | Open source; iPad app with ink; llm-for-zotero acts in the reader (desktop) | For academic papers; agent is desktop-only |
| **RemNote** | "Learn any PDF" tutor; spaced repetition; mastery % | Weak ink; proprietary |
| **Obsidian (+ PDF++, Claude plugins)** | Plain markdown files, git-friendly | Weak PDF reader; weak on iPad; no official web |

## Gaps no product covers
1. An AI that acts in the reader: moves the view, highlights, anchors artifacts.
2. Files you own (git) with an iPad-first UX plus web.
3. Tutor memory that persists per project.
4. Structured collections the AI maintains (e.g. vocab).
5. AI checking of handwritten exercises tied to the book's exercise.
6. Mixed artifacts: markdown, math, SVG and ink.
7. A clickable highlight list on the web.

## Ideas worth stealing
- MarginNote: accept/reject diffs; book → map breakdown.
- Heptabase: the AI's context is what's on screen.
- RemNote: mastery % per section.
- Readwise: the AI uses the same highlight API as the user.
- augmented-pdf (Obsidian): a per-PDF glossary as markdown.

## Sources
- https://www.goodnotes.com/ai · https://support.goodnotes.com/hc/en-us/articles/7353742824975-Export-documents-or-pages
- https://www.marginnote.com/en/whats-new/ · https://apps.apple.com/us/app/marginnote-5-ai-notes-mindmap/id1531657269
- https://wiki.heptabase.com/work-with-ai
- https://docs.readwise.io/changelog
- https://blog.google/innovation-and-ai/models-and-research/google-labs/notebooklm-student-features/
- https://www.remnote.com/feature/learn-any-pdf
- https://github.com/allshaks/augmented-pdf · https://github.com/voidash/obsidian-pdf-tools
- https://github.com/topics/notebooklm-alternative
