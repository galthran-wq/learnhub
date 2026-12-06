# 0024: Book guide, intake and study plan; memory as an index of files; PROJECT.md holds the project goal
Status: accepted · Date: 2026-12-05

## Context
- The tutor re-read the book for every overview and knew nothing about the learner's goals unless they happened to come up. It pitched check questions far below the learner's level (a 10×-traffic shop story followed by "reliability or scalability?").
- Its long-term memory was one `MEMORY.md` rewritten section by section on almost every other turn. The memory model also rewrote the whole file after each idle chat, so things got lost and the file kept growing.
- Reading a whole book with a strong model is affordable only when done once and chunked. DDIA is about 360k tokens of text; Claude Opus on Venice costs $4 / $20 per million tokens in / out, and about a tenth of that for cached input.

## Decision
**Book guide.** When a book finishes processing, the server builds `guides/<source-id>.md` with `venice:claude-opus-5-5` (setting `tutor_guide_model`), committed as `ai: book guide for <title>` (tutor/guide.py).
- **Chunked:** one independent call per chapter. Chapters come from the outline: parts are descended into, and a part's opening pages go with its first chapter. Front and back matter (copyright, contents, index, glossary, colophon) is skipped. A chapter over `guide_chunk_tokens` (40k) is split at section boundaries into about even pieces, or at page boundaries when one section alone is too long. A book without an outline is cut into page ranges. Each call gets a short instruction, the outline (titles and pages only) and that chapter's page text with page markers. It returns structured notes, with item caps that scale with the chapter's length. A final synthesis call reads all the chapter notes, never the book text, and writes the book-level part. There is no agent loop and no context is re-sent.
- **Budget:** `guide_budget_usd` ($5) per book. The run is estimated before it starts, from the text size and the model's catalog prices. When the estimate is over budget the status is `over_budget` and nothing is spent. Before each chapter, the spend so far, plus the worst case of the calls in flight, plus this chapter's worst case (a first attempt and a retry with more room), must fit the budget; otherwise the run stops as `partial`, keeping the notes done so far. Every call, failed ones included, is a cost-ledger line `kind: "guide"` with `source` and `unit`. The usual daily and monthly caps also stop it.
- **Figures:** up to 15 pages per book, at most 2 per call. A page qualifies when PDFium reports it as mostly figure (image area, or the extent of 15+ path objects, at least 0.2 of the page) and it carries a "Figure"/"Table" caption, which drops decorative chapter openers. The page is rendered at 1000 px and sent with its chapter's call.
- **Format:** frontmatter (`title`, `kind: book-guide`, `source`, `model`, `status`, `cost_usd`); `## The book` (the argument, the structure with dependencies, the prerequisites); then one `## <chapter> (pp. a–b)` per chapter with thesis, key terms with the author's definitions, results and claims with their specifics, figures and tables, read closely, skim, and links. Every item has a physical page anchor `p. N`.
- **Short PDFs** (added 2026-12-06): under `guide_min_pages` (20) pages, a handout rather than a book, there is no automatic guide and no automatic intake. ⌘K "Rebuild book guide" and `/plan` still run them on request.
- **Progress and resume:** state in `<data_dir>/guides/<project>/<source>.json` (not in git: it holds the per-chapter notes until the guide is written). It is broadcast as `guide_progress` and shown on the book card. Runs left queued or running by a restart resume on startup. One guide runs at a time, with up to 3 chapter calls in parallel.

**Intake and plan** (the `plan` skill, tutor/plan.py). On the first chat about a book (the one on screen, else the chat's) with nothing recording the learner's goals for it (no `plans/<id>.md`, no goal memory with `source: <id>`), the harness starts the intake, once per chat. It doesn't start in voice calls or when another skill is active this turn (that turn goes first). `/plan` starts or redoes it.
- The intake asks 3–5 sharp questions: why this book and what they want to be able to do, their background, depth or breadth, and time. A concrete first question is answered briefly first.
- **Project goal:** the first intake in a project also asks for the bigger goal across books and writes `PROJECT.md` (`project_write`): the goal and why, the background, what success looks like, and the sources with their roles. Later books only get a short book-specific intake.
- **Outputs:** a goal memory (`goal-<source-id>`); `plans/<source-id>.md` (`plan_write`) with the chapter order, deep, normal or skim per chapter with reasons tied to the goals, milestones and next sessions. The plan is concise and editable, and is adjusted in chat by rewriting it.

**Memory as an index of files** (tutor/memory.py). `memory/MEMORY.md` is only an index (`- [Title](slug.md) — hook`, soft limit 150 lines). Each memory is `memory/<slug>.md` with frontmatter `name, description, type (goal | preference | concept | misconception | position | plan | fact), updated, source?, title?`, and related memories are linked as `[[slug]]`.
- **Tools:** `memory_read(slugs)`, `memory_write(slug, description, type, body, title?, source?)`, `memory_delete(slug)`. They replace `memory_update`. The index line is updated in place; other lines and the learner's own edits stay.
- **Every turn** carries the index plus the goal and preference memories in full (they bear on every answer). Other memories load on demand. The prompt and the tool docstring say to write rarely: only for a goal, a misconception found or fixed, a level change backed by the learner's own answers, a milestone, or a lasting preference.
- **Consolidation** after an idle chat: the cheap model gets every memory and the transcript and returns at most 8 `write` / `delete` operations, applied through the same functions. It never rewrites everything.
- **Migration:** a project still on the root `MEMORY.md` is converted on its first turn, its first consolidation or at startup. Sections become files: the concept table becomes one file per row, misconceptions one file per bullet, Next session a `plan` memory. The old file stays in git history only. New projects start with `memory/MEMORY.md`.

**Use everywhere.** A turn about a book carries, in this order (stable parts first, for prompt caching): PROJECT.md, the memory index and the always-on memories, the guide's book-level part (5k characters at most), the list of chapters, the current chapter's notes (9k at most, cut at a line with a pointer to `guide_read`), then the plan (6k). After those come the active skill and the intake state, which change from turn to turn. `guide_read(source, chapter?, page?)` gives other chapters. The tour skill takes "where this fits" and "dig deeper" from the guide and weights results by the plan. The system prompt says to pitch at the learner's level, with no trivial check questions.

**Visible and editable.** Home has a "Tutor notes" section: the project goal, study plans, book guides, and a Memory folder (the index and one card per memory). They open in the note editor. The tutor reads the files as they are, so the learner's edits apply from the next turn. ⌘K has "Rebuild book guide" (per book) and "Plan this book"; the composer has `/plan`. REST: `GET/POST /api/p/{p}/sources/{id}/guide`.

## Alternatives considered
- **One long agent loop reading the book:** each request re-sends the growing context, so the cost grows quadratically. Even with caching it is several times the chunked cost, and it can't be budgeted per call.
- **A cheaper model for the guide:** the guide is read on every turn about the book for months, so its quality matters more than a one-time dollar or two.
- **Embeddings / retrieval:** still no vector DB (0012); the guide is a curated summary the model reads directly.
- **Keeping one MEMORY.md with stricter rules:** the whole-file rewrites were the problem. Separate files make every change small and reviewable in git, and let the tutor load only what a turn needs.
- **The memory model converting the old MEMORY.md:** deterministic parsing is free, testable, and keeps the learner's wording.

## Consequences
- Contract 11: `guide_progress` event; `guide` on `GET /sources` items; the guide endpoints; the memory, plan and project tools; the `plan` skill; the user message's `intake` field; the `memory/`, `guides/`, `plans/` paths.
- Cost: DDIA estimated at about $2.40 (16 calls, 15 figure pages) and thinkpython at about $1.05; the actual costs are in the PR. The ledger has `guide` lines.
- Existing tests that start a first chat about a book now see the intake start (the skill on the assistant message is `plan`); tests about other skills switch it off with `tutor_intake = false`.

## Revisit when
- Guides cost noticeably more than estimated (the model writes past the caps): tighten the caps or the output budget per chapter.
- Learners rarely open or edit the tutor notes: fold them into the reader (a margin panel) instead of Home.
- The memory index passes about 150 lines in real use: add consolidation-time merging by type, or a second level of index.
