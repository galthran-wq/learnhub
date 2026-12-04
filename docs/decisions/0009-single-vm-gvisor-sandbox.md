# 0009: One small VM; repos on disk; agent tools run in a gVisor container
Status: accepted, amended by [0016](0016-no-database-files-and-object-store.md) (no SQLite; SeaweedFS for PDFs) and [0018](0018-hosting-on-existing-vps.md) (the user's existing VPS, behind its edge proxy, no Caddy of our own) · Date: 2026-12-03

## Context
- There is one user, and data is needed on several devices, so a cloud backend.
- The AI should have Linux tools (grep, writing SVG, Python plots) over the workspace.
- Hosted sandboxes are built for many short-lived sandboxes, and they make keeping a workspace between sessions awkward.

## Decision
- One small VM (about $7–15/mo) running Caddy (TLS and auth), FastAPI and SQLite, with a volume holding the repos and blobs.
- The `bash` tool runs in a rootless container under gVisor, with the project repo mounted, no secrets, and an egress allowlist.
- Nightly `git push` of every workspace to a private remote, plus a blob backup.

## Alternatives considered
- **E2B, Modal, Daytona, Cloudflare Sandbox:** pay per use, but you have to restore the workspace into the sandbox each session.
- **Managed Agents containers:** see 0007.

## Consequences
- We operate one server.
- The security boundary is gVisor plus no secrets in the container.

## Evidence
- [harness-and-backend §Sandbox](../research/2026-12-03-harness-and-backend.md)

## Revisit when
- Heavy compute is needed (GPU, long jobs).
- Multiple users.
