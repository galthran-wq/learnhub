# 0012: No vector DB; outline + search + read tools
Status: accepted, amended by [0016](0016-no-database-files-and-object-store.md) (search = ripgrep only, no FTS5) · Date: 2026-12-03

## Context
A workspace holds a handful of books plus notes. distillcourse used Postgres full-text search with no embeddings and was fine. DeepTutor's many retrieval frameworks are what we want to avoid.

## Decision
The AI navigates with `outline`, `search` (SQLite FTS5 plus ripgrep) and `read_pages`, the way a person uses a table of contents and an index.

## Alternatives considered
- **Embeddings/RAG:** more infrastructure, opaque failures, little gain at this scale.

## Consequences
- Searching by meaning relies on the model reformulating queries.

## Evidence
- [distillcourse](../research/2026-12-03-distillcourse.md)
- [prior-art-deeptutor-learnharness](../research/2026-12-03-prior-art-deeptutor-learnharness.md)

## Revisit when
- Libraries grow large, or searches across books keep missing.
