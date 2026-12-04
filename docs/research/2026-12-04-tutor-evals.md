# Tutor evals: Kimi K3.1 Pro vs DeepSeek V4.1 Flash, and what tuning fixed

Date: 2026-12-04 · Method: 21 scripted scenarios against a local server with a copy of the real study project, the real web app as the reading device, four rounds (baseline + 3 tuning rounds) · Evidence: verified (our own traces and screenshots; judged scores are my reading of every trace)

Question: how well does each model work with our environment (reader tools, notes, maps, skills), and what in the prompt, tools and skills makes it better?

## Summary
- **Baseline problems reproduced.** "Explain chapter 1" made Kimi read all 21 pages and write 527 words with four headings in 273 s for $0.12; DeepSeek read 15 pages and wrote 401 words with two endings. DeepSeek dumped five quiz questions at once, ran out of tokens while reasoning about a diagram, and averaged 171 words per answer. Kimi built a map for 7 minutes, patching the map file with `bash`, and never finished.
- **What fixed it** (model-agnostic): a reading budget and a "where the learner is" section in the prompt, answer lengths and one ending, five new skills (`summarize-chapter`, `explain-section`, `find-in-book`, `diagram`, `quiz`), Mermaid for diagrams, and four harness guards: one walkthrough step per turn, dropping a repeated text block, 16k output tokens, and an optional reasoning effort per model.
- **Results** (baseline → round 3): see [the table](#before-and-after). Objective checks, judged quality, words per answer and pages read all improved for both models. Kimi stays slow unless its reasoning effort is lowered.
- **Recommendation:** keep **Kimi K3.1 Pro as the default, with reasoning effort `low`** (now the default via `LEARNHUB_TUTOR_REASONING`). After tuning it scored 4.8/5 judged vs DeepSeek's 4.1. Low effort kept that quality (4.76) and halved the median turn from 81 s to 42 s ($0.025 a turn). **DeepSeek V4.1 Flash** is the fast, cheap alternative in the picker: 22 s a turn, $0.003, and now well behaved, but wordier and less polished.
- **Spend:** $6.97 for all eval runs (10 runs plus a smoke test, 276 turns), from the local cost ledger. Turns that timed out or errored aren't in the ledger, so add an estimated $0.10–0.20. The budget was $20.

## Method
**Runner** (`apps/server/evals/`, not in the image):
- `run.py` copies the fixture project (one fresh copy per scenario) and starts the server through `serve.py`, which hooks the agent's event stream and writes one trace per turn: the prompt with its context, instructions, every tool call with its arguments and result, the time of the first text, the messages and the usage. It also starts the real sandbox image under gVisor with the run's repos read-only.
- Headless Chromium logs in and opens the built web app at the scenario's page. It scrolls a phrase to the top, selects text and clicks "Ask tutor", or clicks a highlight to make it active. Then it types the turns into the chat or presses the walkthrough pill's Next. So `get_view_state`, `navigate`, `highlight` and `annotate` run in the real reader.
- WebSocket frames give the client-side times (send → first `chat_delta` → `chat_done`) and the client tool calls with their results. Screenshots are taken 1.6 s after each `navigate`, `highlight` and `annotate`, at the end of each turn, and of every note and map the turn created, opened in the app.
- `checks.py` scores each turn; `report.py` writes the tables and a digest per run for reading.

**Data:** the "system-design" project (the book, 613 pages, plus the learner's map, notes, highlights and MEMORY.md), copied from the server once and used only locally. Chats were removed from the fixture. Memory consolidation was off. The book never leaves the machine and isn't in the repo.

**Models:** `moonshotai/kimi-k3.1-pro` (the default) and `deepseek/deepseek-v4.1-flash`, via OpenRouter, provider defaults unless noted. Round 2 and 3 also ran Kimi with `LEARNHUB_TUTOR_REASONING=low`.

**Scenarios** (21; physical pages):

| id | turns | what it probes |
|---|---|---|
| explain-ch1 | "explain me chapter 1" from p. 31 | reading budget, grounding in the current page, length, endings |
| selection-meaning | "what does this mean?" with a selected sentence (Ask tutor) | grounding, length |
| active-highlight | "explain this" with the learner's highlight (and its comment) active | active_annotation grounding |
| walkthrough-scalability | "walk me through the scalability section", then Next ×3 | pacing, one passage per step, highlights, step controls |
| diagram-fanout | "draw me a diagram of the Twitter fan-out" | diagram form and placement |
| find-tail-latency | "where does the book define tail latency?" from p. 25 | search strategy, navigate, highlight the definition |
| compare-ch2-joins | "how does this compare with what chapter 2 says about joins?" | cross-chapter search, links |
| low-energy | "I'm wiped out today, just give me the gist of this page" | low-energy skill |
| map-ch1 | "make me a map of chapter 1" (map removed first) | map building, reading budget |
| save-note | fault vs failure, then "save this as a note" | note with anchor and links |
| quiz | "quiz me on this section", then an answer to a later question | one question at a time, feedback |
| vocab | "add the key terms on this page to my vocab list" | collections |
| followup-context | "why did Twitter switch to approach 2?", "and what's the catch?" | context across turns |
| figure | "what does this figure show?" with Figure 1-4 on screen | `view_page` |
| latency-vs-response | a short definitional question | length, link to the page |
| overview-ch3 | "give me a quick overview of chapter 3" from p. 45 | chapter overview without reading it |
| on-screen-part | "I don't get this part", scrolled, no selection | on-screen lines |
| show-on-page | "show me on the page how the two approaches differ" | `annotate` |
| explain-section | "explain this section" at a section start | explain-section skill |
| undo-and-redo | "highlight the key sentence", then "undo that" | highlight, undo |
| steer-mid-answer | a broad request, then a narrowing message sent after the first tool call | steering (rounds 1–3 only) |

**Checks per turn** (objective): finished without error; every `lh://source` link's `q` is on its page; no bare page numbers in the model's own text (before the server links them); one ending (not a check question and an offer together); no wall (a paragraph over 110 words or more than two headings); and per scenario: word limits, pages read, required or forbidden tools, the skill used, highlight target and length, the artifact kind, link pages, question count, vocab items, steer read. **Judged score** 1–5: my reading of each answer, tool trace and screenshot (accuracy, grounding, pacing, choice of artifact, readability in the app).

## Findings per model (baseline)

### Kimi K3.1 Pro
1. **Reads whole chapters.** explain-ch1: `read_pages` 25–34, 35–44, 45, then 527 words with four `###` headings, 273 s, $0.124. map-ch1 also read 21 pages, compare-ch2-joins 12.
2. **Slow.** Median 48 s to first text and 91 s per turn. The time is reasoning: in active-highlight the tools were done at 25 s and the text started at 88 s, after about 5,500 characters of thinking. show-on-page took 266 s.
3. **Map work spirals.** map-ch1: three `map_add` calls, then a page-only link warning, then two `bash` scripts editing the `.excalidraw` JSON. No answer after 8 minutes.
4. **Diagram sprawl.** diagram-fanout produced a new map, a box on the chapter map, a memory update and two ASCII diagrams in the chat, 346 s. It used `"blue"` as a box fill, so the labels were unreadable (screenshot `diagram-fanout/art-maps_twitter-fanout`).
5. **Rendering slips.** `\[ … \]` math showed as raw text in the chat. In on-screen-part the same 50-word block appeared twice, and it asked "Which idea should I unpack?" although the lines on screen made it clear.
6. **Good:** grounded, crisp short answers (selection-meaning 94 words, save-note), walkthrough pacing, `navigate` used often (19 calls). Every highlight matched exactly. It highlighted rarely outside walkthroughs (7 in total).

### DeepSeek V4.1 Flash
1. **Long.** Median 171 words. A one-sentence selection got 216 words; on-screen-part got 326 words with bold paragraph titles.
2. **Reads widely.** explain-ch1 15 pages, overview-ch3 15 pages in ten `read_pages` calls, map-ch1 20 pages.
3. **Quiz dump.** "Here's a set of five", plus a bonus question, in one message.
4. **Two endings** (a check question plus "want me to…") in three turns. It also kept re-asking an old open question from MEMORY.md.
5. **Out of tokens.** diagram-fanout: `OutputTokenLimitExceeded` at `max_tokens` 8000 during reasoning, so an empty answer and an error.
6. **Tool spam.** Nine `locate_quote` calls before one `collection_upsert`, thirteen before a map.
7. **Good:** fast (median 28 s to first text, 33 s per turn), about 15× cheaper per turn, grounded and accurate, excellent page annotations (braces with labels and an arrow between the two approaches).

### Both
- Highlights were accurate: 0 refused in the baseline. Quotes are copied from the page text and the server verifies them.
- The links-not-page-numbers rule (merged the same day) mostly held. The server links what slips through.
- History holds only the text of earlier turns, so on a later walkthrough step the model has to re-read the page. Sometimes it also skips the tools it used before.

## Changes
Prompt (`tutor/prompts.py`):
- **Where the learner is:** what "this" refers to (attached passage or selection, then the active highlight, then the on-screen lines, then the page); don't ask when the context shows it; the page text is already there.
- **Reading budget:** passage → the page you have; section → `outline` and the section; term → `search`, then the hit's page; chapter overview → `outline` and the opening and summary pages; about 6 pages per answer.
- **Style:** under ~120 words for a passage or term question, under ~200 for a section or overview; no recap; no headings or bold paragraph titles; `$`-math only; no plan narration; never repeat text written before a tool call; one ending.
- **Tools:** navigate and highlight the same sentence; no `locate_quote` pre-checks; never edit notes or maps with `bash`; load the matching skill for a task.

Skills (`tutor/skills/`):
- New `summarize-chapter`, `explain-section`, `find-in-book` and `diagram`, all `scope: turn`, so they apply to one turn and don't stay active.
- New `quiz`: one question per message; feedback with a link; an answer to another question counts.
- `walkthrough`: one `read_pages` for the section, then only the step's page; highlight under ~35 words; always `walkthrough_step` and replies; no "Step 2 —" lines.
- `low-energy`: ~120 words, no offers, always replies.

Tools and harness:
- The `map_add` colour field asks for light fills.
- `walkthrough_step` refuses a second step in the same turn. In round 2 DeepSeek ran all 7 steps in one 698-word turn.
- The walkthrough state line says what "Next" must do. In round 2 Kimi answered one Next with text only.
- `drop_repeat`: a duplicated trailing block keeps one copy.
- `LEARNHUB_TUTOR_MAX_TOKENS` defaults to 16000.
- `LEARNHUB_TUTOR_REASONING` sets the reasoning effort, globally or per model.

Mermaid (merged during round 1): the `diagram` skill sends flows and chapter maps to `map_add_mermaid`. That fixed the layouts: before, `map_add` placed boxes in a single unreadable row; after, laid-out trees with one link per section.

## Before and after
Rows from `python -m evals.report baseline round3 round3-low`. Baseline has 20 scenarios (no steering yet); the rounds have 21. "Kimi low" means `LEARNHUB_TUTOR_REASONING=low`; the other runs use the provider default.

| metric | DeepSeek baseline | DeepSeek round 3 | Kimi baseline | Kimi round 3 | Kimi low, round 3 |
|---|---|---|---|---|---|
| objective checks passed, % | 82.8 | 97.1 | 91.7 | 99.5 | 99.2 |
| judged score, 1–5 | 3.05 | 4.10 | 3.40 | 4.81 | 4.76 |
| turns passing every check, % | 26 | 82 | 67 | 96 | 93 |
| words per answer, median / max | 171 / 401 | 124 / 177 | 105 / 527 | 77 / 150 | 84 / 196 |
| turns with two endings | 3 | 0 | 0 | 0 | 0 |
| turns with bare page numbers | 2 | 1 | 1 | 0 | 0 |
| pages read per turn, mean / max | 3.5 / 20 | 1.8 / 13 | 3.8 / 21 | 1.3 / 9 | 1.0 / 8 |
| highlights (exact) | 17 (16) | 18 (15) | 7 (7) | 20 (20) | 17 (17) |
| highlight length, words, median | 16 | 14.5 | 24 | 22.5 | 26 |
| time to first text, s, median | 27.6 | 18.6 | 48.1 | 67.9 | 30.6 |
| turn time, s, median / max | 33 / 86 | 22 / 59 | 91 / 346 | 81 / 204 | 42 / 81 |
| cost per turn, $ | 0.0031 | 0.0026 | 0.0456 | 0.0401 | 0.0254 |
| turns with errors or timeouts | 1 | 0 | 1 | 0 | 0 |

Judged score per scenario (baseline → round 3):

| scenario | DeepSeek | Kimi | Kimi low (r3) |
|---|---|---|---|
| explain-ch1 | 2 → 5 | 2 → 5 | 5 |
| selection-meaning | 3 → 3 | 5 → 5 | 4 |
| active-highlight | 3 → 4 | 3 → 5 | 5 |
| walkthrough-scalability | 4 → 4 | 4 → 5 | 4 |
| diagram-fanout | 1 → 4 | 2 → 4 | 4 |
| find-tail-latency | 4 → 5 | 4 → 5 | 5 |
| compare-ch2-joins | 3 → 4 | 3 → 4 | 4 |
| low-energy | 4 → 4 | 4 → 5 | 5 |
| map-ch1 | 3 → 5 | 1 → 5 | 5 |
| save-note | 4 → 4 | 5 → 5 | 5 |
| quiz | 2 → 4 | 3 → 5 | 5 |
| vocab | 3 → 3 | 4 → 4 | 4 |
| followup-context | 4 → 4 | 5 → 5 | 5 |
| figure | 3 → 4 | 4 → 5 | 5 |
| latency-vs-response | 3 → 4 | 3 → 5 | 5 |
| overview-ch3 | 2 → 4 | 3 → 4 | 5 |
| on-screen-part | 3 → 4 | 2 → 5 | 5 |
| show-on-page | 3 → 5 | 4 → 5 | 5 |
| explain-section | 3 → 4 | 3 → 5 | 5 |
| undo-and-redo | 4 → 4 | 4 → 5 | 5 |
| steer-mid-answer (new) | – → 4 | – → 5 | 5 |

Rounds in between:
- **Round 1** (prompt, skills, colours, 16k tokens): the biggest jump. Judged: DeepSeek 3.9, Kimi 4.3. Both read under 2 pages a turn on average.
- **Round 2** (Mermaid, no pre-check spam, no repeated text): diagrams and maps became readable. But DeepSeek ran a whole 7-step walkthrough in one turn and Kimi skipped the tools on one Next (judged DeepSeek 3.6, Kimi 4.4). That led to the one-step guard and the explicit Next instruction.
- **Round 3:** both walkthroughs paced one step per turn, with a highlight on every step.

## Remaining issues
- **Kimi's latency** at the provider default: a median of 68 s to first text, because its reasoning is long. Low effort brings it to 31 s. DeepSeek is at 19 s.
- **DeepSeek is still wordy** on small questions: 144–160 words for a selection or a highlight, against a ~120 target. It also calls `memory_update` in turns that don't need it.
- **History holds only text.** Later turns don't see earlier tool results, so walkthrough steps re-read their page, and a model may imitate tool-less turns. The walkthrough state line covers the walkthrough case. Replaying tool calls in history would be the general fix.
- **On-screen grounding** is coarse. "I don't get this part" gets an explanation of the whole visible region (four ideas), not of the lines at the top of the screen.
- **Vocab picks** include generic words ("Distribution", "Outlier").
- **Web rendering**, seen in the screenshots:
  - brace and margin labels on the left of the page are clipped by the viewer's edge (`show-on-page`);
  - the Mermaid converter cuts the first and last character of some box labels ("ser posts twee");
  - the walkthrough pill can cover a highlight at the bottom of the viewport.
- **Cost of failed turns** isn't recorded. The harness writes the ledger only when a run returns, so a timed-out or errored turn costs money without a ledger line.

### Fixed since
- History: earlier turns' tool calls are replayed compactly (calls with clipped arguments, one-line results with the id or path they made). "undo that" and follow-ups ran without errors on both models (`followups` run).
- On-screen grounding: the prompt says that with no selection and no active highlight, "this part" is the top lines of the view (and that merely visible highlights aren't the active one); the context labels the lines "from the top of the screen down". In on-screen-part, both models now explain only the top paragraph (load generation), with no question (`followups-2`: Kimi low, DeepSeek; $0.11 for both runs).
- Web: annotation labels are measured and placed where they fit (wrapped, or on the other side with their brace); Mermaid labels are measured after the map fonts load (with no map open they were measured in a fallback font, too narrow, so the canvas cropped them), and too-narrow labels are re-measured when a map opens; the step pill keeps clear of the step's passage (scroll margin, or it moves to the top).
- Costs: every response is recorded, also for errored, timed-out and stopped turns (`partial: true`); a reported 0 with tokens is priced from the catalog.

## Recommendation
- **Default: Kimi K3.1 Pro with `LEARNHUB_TUTOR_REASONING=moonshotai/kimi-k3.1-pro=low`** (the new code default).
  - Kimi had the best judged quality in every round, with the most precise, shortest answers.
  - It uses the reader tools well: navigate and highlight in nearly every answer, all highlights exact.
  - Its pick of skills and artifacts was right in all 21 scenarios in round 3.
  - Low effort kept the quality: 4.76 vs 4.81, with the differences in single scenarios within noise. It cut the median turn from 81 s to 42 s, the worst turn from 204 s to 81 s, and the cost per turn from $0.040 to $0.025.
- **Alternative: DeepSeek V4.1 Flash** for speed and cost. It is about 2× faster than Kimi low (22 s a turn) and about 10× cheaper ($0.0026 a turn). Its answers are accurate and well grounded, and its page annotations are the best of the three. It is wordier and needed the harness guards: max tokens, one step per turn.
- If the default changes, re-run `python -m evals.run run --label <x> --models <id>` and compare with `python -m evals.report round3 <x>`. A full run costs about $1.1 (Kimi), $0.7 (Kimi low) or $0.08 (DeepSeek).

## How to run
From `apps/server`, after copying the project into `$LH_EVAL_HOME/data` (see the docstring of `evals/run.py`; the default home is outside the repo) and building the web app:

```
uv run --frozen --with playwright python -m evals.run fixture
uv run --frozen --with playwright python -m evals.run run --label mytest [--models <ids>] [--only <scenarios>] [--reasoning low]
uv run --frozen --with playwright python -m evals.report baseline mytest
```

Each run writes `runs/<label>/<model>/<scenario>/` (result.json, screenshots), `traces/` and a `digest.md` for reading. Judged scores go in `runs/<label>/judged.json`. `--budget` (default $19) stops a run before it starts once the ledgers of all runs add up to it.
