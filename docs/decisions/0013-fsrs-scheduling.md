# 0013: FSRS for spaced repetition
Status: proposed, deferred · Date: 2026-12-03

## Status note (review, 2026-12-03)
The user is not sure how spaced-repetition cards fit into the product, or whether they would work well. **Deferred:** no cards, no `.srs/` and no FSRS in v1. Review in v1 is conversational: the `review` strategy uses the concept table in `MEMORY.md` (level, last seen) to pick what to revisit. Reopen once the tutor works day to day and we can see whether retention is a real gap.

## Context
Spaced retrieval is the strongest-evidenced way to retain what you've learned. Cards you write yourself beat premade ones. Conversational review recalls better but costs about 3× the time.

## Decision
- Use py-fsrs (MIT) on the server.
- Card state lives in `.srs/cards.json`, written only by code.
- The `review` strategy runs short AI sessions over due items and maps your answers to FSRS ratings.
- In collections, **you** write the meaning or answer; the AI enriches and links.

## Alternatives considered
- **SM-2:** older and less accurate.
- **Fixed intervals (nuwaves 2/4/10/30 days):** simple but not adaptive.
- **No scheduler:** loses the retention benefit.

## Consequences
- Needs a mapping from conversational recall to Again/Hard/Good/Easy.

## Evidence
- [prior-art-tutors-and-fsrs](../research/2026-12-03-prior-art-tutors-and-fsrs.md)
- [perplexity-landscape](../research/2026-12-03-perplexity-landscape.md)

## Revisit when
- Review feels like a chore. Tune the session size, or try the conversational-only approach.
