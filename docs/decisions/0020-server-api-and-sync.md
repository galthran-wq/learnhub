# 0020: Server API and sync: server is the truth, versioned writes, record ops, one WebSocket per project
Status: proposed (not yet discussed) · Date: 2026-12-04

## Context
- Two devices (iPad, PC) and the AI all change the same workspace files.
- The iPad is online-only in the MVP, but ink must never be lost.
- Files are plain text in git (0001, 0016); some are append-heavy JSONL (annotations, collections).

## Decision
**Files.** The server is the only writer to the git repos.
- `GET /api/p/{project}/tree?prefix=` → `[{path, sha, size}]`; `GET /api/p/{project}/file/{path}` with `ETag` = git blob sha.
- `PUT /api/p/{project}/file/{path}` with `If-Match: <sha>` (or `If-None-Match: *` to create). A stale version gets `412` and the current file, and the client merges or asks. No silent overwrites.

**Records.** JSONL files that both devices and the AI append to are changed by record, so they never conflict:
- `POST /api/p/{project}/records/{file}` with `{op: add|update|delete, id, record?}`, applied in order by the server.
- Used for `annotations/<source>.jsonl` and `collections/<name>.jsonl`.

**Sources.** `POST /api/p/{project}/sources` (PDF upload) → stored by sha256 in the object store; page text and TOC extracted in the background. `GET /api/blobs/{sha256}` is immutable and cached forever by clients.

**Live channel.** One WebSocket per project, with the `{id, type, payload}` envelope from 0003:
- server → client: `file_changed {path, sha, by}`, chat stream events, client tool calls;
- client → server: `hello {device}`, `view_state`, `chat_send`, tool results.
- **Client tools go to the device the chat message came from.** If it's gone, they return "no reader connected".

**Git.** One commit per AI turn (`ai: …`). The user's own edits are batched into a commit after 60 s of quiet (`you: 3 highlights, ink p.143`). `GET /api/p/{project}/history`; `POST /api/p/{project}/undo {commit}` reverts.

**iPad outbox.** Ink (`.pkdrawing` first, PNG after) and record ops are written to a local outbox and sent in order, retried until acknowledged. Ink is only edited on the iPad, so its files don't conflict.

## Alternatives considered
- **CRDTs / a sync engine:** overkill for one user and two devices.
- **Whole-file writes for JSONL:** two devices adding highlights at once would conflict.
- **git on the devices:** heavy on iPad, and merge conflicts in a UI nobody wants.

## Consequences
- A small, testable API; offline support later means extending the outbox to reads.
- Text merges on `412` are rare (one person, mostly one device at a time) and can start as "reload and reapply".

## Revisit when
- Offline editing on the iPad becomes a requirement.
