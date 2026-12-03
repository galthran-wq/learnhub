# 0016: No database in v1; everything is files; PDFs go to an object store
Status: accepted · Date: 2026-12-03 · Amends: 0001, 0009, 0012

## Context
Earlier records put chat threads, page text, search and the cost ledger in SQLite. On review (2026-12-03) the user found a SQLite cache pointless and asked for an object store (MinIO) for PDFs. For a single user, files are enough. Keeping threads and page text as files also lets the AI `grep` the book and past chats directly, which fits the "workspace is a repo" idea.

## Decision
- **Threads:** `threads/<id>.jsonl` in the workspace repo, committed at the end of each turn. The AI can search past chats with grep.
- **Page text:** extracted once on upload into `sources/<id>/pages/0001.txt …` in the workspace. Immutable, small, and greppable.
- **Search:** ripgrep over the workspace. No full-text index.
- **PDF bytes:** an S3-compatible object store, keyed by sha256. Self-hosted **SeaweedFS** on the VM (Apache-2.0, single node). Cloudflare R2 is the managed alternative. The code talks to the S3 API only.
- **Server state** (cost ledger, auth): plain files in the server's data directory.

## Alternatives considered
- **MinIO:** the community edition stopped publishing binaries and images (Oct 2025), went to maintenance mode, and its repo was archived (Apr 2026). Unpatched security bugs stay open.
- **Garage:** AGPL, designed for 3+ nodes.
- **RustFS:** reached 1.0 only in Sep 2026.
- **SQLite for threads and caches:** an extra moving part with no benefit at this scale.
- **PDFs in git (LFS):** heavy.

## Consequences
- Each repo gains the page text (a few MB per book). That's fine.
- If search over large libraries gets slow, an index can be added later as a pure cache.
- Commits per turn include the thread file, so history shows both the conversation and the changes it caused.

## Evidence
- [MinIO archived (pinggy)](https://pinggy.io/blog/minio_archived_self_hosted_s3_alternatives/)
- [MinIO maintenance mode (bizety)](https://bizety.com/2025/12/06/minio-in-maintenance-mode-open-source-alternatives/)
- [MinIO alternatives 2026 (gigenet)](https://www.gigenet.com/blog/minio-alternatives/)
- [harness-and-backend §Storage](../research/2026-12-03-harness-and-backend.md)

## Revisit when
- Search gets slow.
- Repos get too large.
- Multiple users.
