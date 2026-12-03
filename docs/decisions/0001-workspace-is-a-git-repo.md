# 0001: A workspace is a git repo of plain files
Status: accepted, amended by [0016](0016-no-database-files-and-object-store.md) (no SQLite; object store for PDFs) · Date: 2026-12-03

## Context
The user wants each learning project to work "like a repo with a CLAUDE.md": portable, inspectable, and usable by an AI that has Linux tools. Every competitor locks data into a proprietary format (Goodnotes, MarginNote, Heptabase). Obsidian is the only plain-files tool, and it is weak on iPad.

## Decision
- One project = one git repo containing markdown artifacts, JSONL annotations and collections, `MEMORY.md`, and ink files.
- PDF bytes live in a content-addressed blob store, with only a pointer committed.
- The server auto-commits after every user edit and every AI turn.
- SQLite holds only derived data (it can be rebuilt), plus chat threads.

## Alternatives considered
- **Postgres + object storage as the source of truth:** easier queries, but loses diffs and undo, and an AI can't simply grep it.
- **Git LFS for PDFs:** heavy, and awkward for byte-range reads.
- **Local-first with sync:** offline for free, but needs a sync engine for multiple devices. Too much work for v1.

## Consequences
- History and undo come for free (see 0010).
- The AI can work with grep and files (see 0009).
- Every format must be readable as text and produce clean diffs: one annotation per JSONL line, whole-file writes for small files.
- Concurrency is handled on the server side only (single user, so this is rare).

## Evidence
- [harness-and-backend §Storage](../research/2026-12-03-harness-and-backend.md)
- [competitors](../research/2026-12-03-competitors.md)

## Revisit when
- Repos get slow (many thousands of annotation lines).
- Offline editing on the iPad becomes a real need.
