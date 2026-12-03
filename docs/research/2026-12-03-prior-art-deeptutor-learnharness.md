# Prior art: DeepTutor and LearnHarness

Date: 2026-12-03 · Method: shallow clones, source read (no code run), GitHub API for stars and dates · Evidence: verified

## DeepTutor: github.com/HKUDS/DeepTutor (Apache-2.0, about 65k stars, active)
A very large "everything" learning workspace (about 4.9k files): a Python backend with its own agent loop and a Next 16 frontend with pdfjs-dist. **We take a small, specific part.**

**The reader loop.** Tools in `deeptutor/capabilities/reading/tools.py`: `material_outline`, `search_material`, `read_material(locators)`, `reader_goto(locator, quote?)`, `reader_annotate(locator, quote, note?, color)`, `view_figure`.

**Quote verification.** `verify_quote` in `deeptutor/reading/service.py` (about line 155):
- tries an exact match on the stated page;
- otherwise searches the whole document and returns `corrected_from`;
- if unverified, `goto` still navigates without highlighting and tells the model why; `annotate` refuses.

**Normalization.** `deeptutor/reading/_grounding.py` (115 lines): whitespace tolerance, and an `evidence_key` that casefolds, drops margin line numbers and rejoins hyphenated words.

**Annotation model** (`deeptutor/reading/models.py`): W3C `TextQuoteSelector` + `TextPositionSelector`, `rects`, `material_revision`, `resolution` status, `author` (user/assistant).

**Other pieces:**
- Citations as `[p.12]`, `[p.12-14]`.
- Reading prompt: `capabilities/reading/prompts/en/reading.yaml` (86 lines). Read before claiming, treat document text as untrusted, one `reader_goto` per passage discussed.
- Memory (`services/memory/`): append-only JSONL traces, plus markdown documents the AI consolidates, with stable `<!--m_ULID-->` ids per bullet and footnote sources.

**What we borrow:** about 300–500 lines, adapted (normalization, quote verification, the tool contract, the annotation schema subset, the prompt as a template). Keep the NOTICE file and attribution.
**What we avoid:** the scale, and the many retrieval frameworks (LlamaIndex, LightRAG, GraphRAG).

## LearnHarness: github.com/amosblomqvist/learnharness (AGPL-3.0, about 15k stars, created 2026-10-16)
An Electron and Next desktop app. **It has no reader UI**; PDFs are read by subagent tools. **We take ideas only, never code or prompt text.**
- Citations as markdown links with W3C-style quotes (`lh-citation://v1/...`, `src/core/citations.ts`), so anchors live inside plain markdown.
- Knowledge graph: append-only JSONL of "propositions" plus "reasoning chains"; edges are derived when read.
- Teaching method (`src/agent/prompts/teacher/*.md`, `shared/*.md`, about 270 lines):
  - **The goal is "the click":** loose facts collapse into a structure that a few base facts generate.
  - **Principle i, unconditional truths first:** facts accepted with no caveats; universal statements; real definitions; confirm each before building on it.
  - **Principle ii, "how could I have discovered this?":** every step is motivated, 3Blue1Brown style.
  - **One step, one fact.**
  - **Predict → teach → check:** the prediction comes open, before the step (a nudge, not a test); the check sits behind a "Check your understanding" button after the step; a miss means repair before building further.
  - **Socratic or expository, chosen per step,** by topic and the learner's energy.
  - **Thinking fields plus confidence %:** read how the learner reasons, not just whether the answer is right.
- An annotated-SVG subagent with a strict sanitizer.

## Sources
- https://github.com/HKUDS/DeepTutor
- https://github.com/amosblomqvist/learnharness · http://learnharness.ai/
