# 0011: Teaching strategies are pluggable data
Status: accepted, amended 2026-12-04 (MVP): teaching modes are **skills**, Markdown files with `name` and `description` frontmatter (`apps/server/learnhub/tutor/skills/`, overridable in `<project>/skills/`). The learner invokes them from the chat in words or as `/name`; there is no picker. The active skill's rules are re-sent every turn until it ends. The MVP ships `walkthrough` and `low-energy`; the default teaching rules are in the system prompt. · Date: 2026-12-03

## Context
- Research favours structured tutors that ask questions and give hints over assistants that answer everything (Bastani −17% on the unassisted exam; Kestin, Eedi).
- The user also wants simple explanations on low-energy days.
- The user won't commit to one method (LearnHarness-style "discovery" included) and wants the harness to support several.

## Decision
- A strategy is a folder: `strategy.md` (rules; the hard rules are re-sent every turn) and `meta.yaml` (name, which question cards it uses, level rules).
- Strategies ship with the app and can be overridden per project.
- The active strategy is set in `MEMORY.md` and can be switched mid-session.
- Initial set: `guided` (default), `low-energy`, `socratic`, `discovery`, `review`.
- All strategies share the same tools, memory and card UI.

## Alternatives considered
- **One built-in method:** the user rejected committing to one.
- **Strategies as code:** harder to tweak and compare.

## Consequences
- The prompt system must support composing strategy rules into the context and re-sending the hard rules every turn.
- Strategies can be compared on yourself, for example A/B by chapter.

## Evidence
- [perplexity-landscape §Learning science](../research/2026-12-03-perplexity-landscape.md)
- [prior-art-tutors-and-fsrs](../research/2026-12-03-prior-art-tutors-and-fsrs.md)
- [prior-art-deeptutor-learnharness §LearnHarness](../research/2026-12-03-prior-art-deeptutor-learnharness.md)

## Revisit when
- One strategy clearly wins in practice: make it the default.
