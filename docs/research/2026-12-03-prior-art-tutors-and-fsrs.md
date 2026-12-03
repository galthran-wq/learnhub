# Prior art: tutor skills, learner memory, FSRS

Date: 2026-12-03 · Method: shallow clones, source read · Evidence: verified

| Project | Licence | Key ideas |
|---|---|---|
| nuwaves/socratic-tutor (Jane Street-derived; properly attributed) | MIT | See below |
| siv2r/socratic-tutor | **none** | See below |
| Curio (williamswartz0322-econo/curio-plugin) | **AGPL** | See below |
| kubilaiswf/claude-tutor | MIT | See below |
| Kratosyan7/claude-tutor | **AGPL** | See below |
| manuelschurr/tutor | MIT | See below |

**nuwaves/socratic-tutor (MIT)**
- An intent guard, then a "contract" (goal, time, level).
- Subskills with levels 0–5.
- One question per turn, then stop. Rotate question types.
- After 2 failures, a "stuck valve": worked example, prerequisite detour, or "just tell me".
- Levels need 2+ checks, at least one of them unprompted recall.
- State in `tutor/<topic>.md`. Review intervals by level: L2 = 2 days, L3 = 4, L4 = 10, L5 = 30.

**siv2r/socratic-tutor (no licence)**
- **Not Jane Street-derived** (the Perplexity brief was wrong).
- A UserPromptSubmit hook re-sends the hard rules every turn, so they don't fade.
- A 3-tier hint ladder; the answer is never inside a hint.
- Facts are stated directly.

**Curio (AGPL)**
- *Not* Socratic: it never withholds an answer.
- Answers grounded in the book; anything outside it is labelled "Beyond the text:".
- `learner.json` per concept: mastery, evidence, misconceptions.
- Mastery rises only on evidence from the learner.

**kubilaiswf/claude-tutor (MIT)**
- `profile.json` with `preferences.notes`: dated "how to teach me" lines, curated, under about 8k characters.
- A `next_session` resume note; unanswered questions are re-asked verbatim.
- Objective states: new → learning → learned → mastered.
- Simplified SM-2 scheduling.
- `schema_version`; back up before repairing a damaged file.

**Kratosyan7/claude-tutor (AGPL)**
- Confidence % with every answer.
- "No praise, no agreement bias."
- `learner-map.md`, `propositions.md`.

**manuelschurr/tutor (MIT)**
- A prerequisite graph (`concepts.dot`).
- No spaced repetition.

## FSRS
- **py-fsrs** (MIT, v6.3.4): `Scheduler(desired_retention=0.9, …)`, `review_card(card, Rating.Good) → (card, log)`, an optimizer, cards that serialize to dict.
- **ts-fsrs** (MIT, v6.0.1, defaults to FSRS-7): `scheduler.review({card, grade, now})`.

## Synthesis (adopted in spec/05-tutor.md)
- Prose learner model in `MEMORY.md`.
- Append-only `sessions/*.md`.
- Card state in `.srs/cards.json`, written only by code.
- Stored text is data, not instructions.

## Sources
- https://github.com/nuwaves/socratic-tutor · https://github.com/siv2r/socratic-tutor
- https://github.com/williamswartz0322-econo/curio-plugin
- https://github.com/kubilaiswf/claude-tutor · https://github.com/Kratosyan7/claude-tutor · https://github.com/manuelschurr/tutor
- https://github.com/open-spaced-repetition/py-fsrs · https://github.com/open-spaced-repetition/ts-fsrs
