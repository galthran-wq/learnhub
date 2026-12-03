# distillcourse: what it built and what carries over

Date: 2026-12-03 · Method: read the source of github.com/galthran-wq/distillcourse (shallow clone; no code was run) · Evidence: verified

## What it is
A monorepo that generates "textbook-quality" MDX courses from sources, serves them, and adds a tutor/coach on top. It holds 13 courses (about 269 lessons).
- `content/courses/<slug>/`: `course.yaml` (outcomes, modules, `spine`, prerequisite DAG, status flow), `concepts.yaml`, `research/`, `lessons/*/lesson.mdx`.
- `apps/frontend`: Next 16, React 19, Tailwind 4, MDX 3, KaTeX, shiki, Vercel AI SDK `useChat`.
- `apps/backend`: FastAPI, async SQLAlchemy 2, Postgres (27 Alembic migrations), pydantic-ai, logfire.
- Deployed with Docker Compose (caddy, frontend, backend, postgres, backup).

## Two harnesses
1. **Course generation runs on Claude Code workflows**, not custom code (`.claude/workflows/course-factory.js`, skills and agents). The phases:
   - canon: Opus plus Perplexity;
   - one Sonnet reader per source;
   - one synthesis call;
   - per lesson: an Opus writer, Opus figure builders, Opus QA and up to 2 fix rounds.
2. **Runtime tutor: custom code**, `apps/backend/app/harness/` (about 2,350 lines):
   - pydantic-ai on OpenRouter (default model Kimi K3.1 Pro);
   - a system prompt built from modules (`prompts.py`, `prompts/*.md`), with `untrusted()` fencing around web results, quotes and attachments;
   - context blocks (`context.py`): learner clock, memory index, progress line, position in the spine, on-screen section;
   - tools (`tools.py`): Postgres full-text search, fetch by locator `lesson:course/lesson#anchor`, course structure, progress, web search;
   - runner (`runner.py`): streaming, compaction at 200k tokens, stop/steer, messages injected mid-run (`steering.py`);
   - cost ledger with caps (`limits.py`, `usage.py`): $50 a month, daily caps;
   - memory (`app/memory/`, `prompts/memory.md`): an index kept in context, bodies fetched on demand, merged rather than appended.
   - **No prompt caching anywhere.**

## Why it was expensive and hard to read
- About 4–8 Opus agent sessions per lesson, plus a separate Opus agent per figure, each with its own render-and-check loop.
- Every session re-reads long "constitution" docs (`docs/pedagogy.md` is 456 lines, plus playbooks), all earlier lesson ledgers, and the source texts.
- QA fix rounds were added because lessons kept failing the "newcomer test".
- Commits such as "lessons that teach a newcomer, not recap for an expert" confirm the density problem.

## Source ingestion
There is no ingestion code. Agents run `pdftotext -layout` into `research/texts/*.txt` with `.meta.yaml` sidecars. Figures are extracted with poppler and ImageMagick (`apps/frontend/scripts/image.ts`). **Page references are free text; there is no coordinate anchoring.**

## What to reuse in learnhub
- The harness pattern: context blocks, untrusted fencing, steering, compaction, cost ledger, memory index.
- The locator grammar `corpus:path#anchor` (`app/content/locators.py`, `lib/content/locator.ts`), extended with page and quote.
- The UI patterns: quote-to-chat (`components/chat/Quotes.tsx`) and reveal/scroll-to-anchor (`RevealLink.tsx`).
- The poppler figure toolkit.

## Lessons
- Reading real sources with an AI alongside avoids the generation cost entirely.
- Add prompt caching.
- Anchor to real PDF positions.
- Don't enforce quality with more agent rounds.
