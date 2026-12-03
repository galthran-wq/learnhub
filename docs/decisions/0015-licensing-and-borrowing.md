# 0015: Licence MIT; we borrow ideas, not code
Status: accepted · Date: 2026-12-03

## Context
learnhub will be open source. We studied a lot of prior art (DeepTutor, LearnHarness, tutor skills, PDF agent tools), but we ship almost none of its code. The user doesn't want `NOTICE`/`THIRD_PARTY` files or attribution clutter in prompts and code.

## Decision
- **Project licence: MIT.**
- **Policy: reimplement, don't copy.** We take ideas, designs and behaviours from prior art and write our own code and prompts. Ideas aren't covered by copyright, so no attribution files are needed.
- The research notes keep the references for our own use. They are documentation, not attribution.
- **If we ever copy code verbatim** (any licence), its licence requires keeping its copyright notice in that file. So the default is: don't copy.
- **No tldraw:** its SDK needs a production licence key.

## Alternatives considered
- **Apache-2.0:** only made sense if we adapted DeepTutor's code, which we won't.

## Evidence
- [prior-art notes](../research/README.md)

## Revisit when
- We decide to vendor a real chunk of someone else's code.
