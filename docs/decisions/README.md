# Decision records

Each file is one decision: why we made it, what else we considered, and what would make us change it. Decisions point to the research notes behind them (`../research/`) and to the spec sections they shape (`../spec/`).

**Rules**
- Statuses: `proposed` → `accepted` → `superseded by NNNN` (or `rejected`).
- **Don't rewrite history.** To change a decision, write a new record, mark the old one `superseded by NNNN`, and update the spec.
- Every record has a **Revisit when** section: the concrete signals that should reopen it.

| # | Decision | Status |
|---|---|---|
| [0001](0001-workspace-is-a-git-repo.md) | A workspace is a git repo of plain files | accepted (amended by 0016) |
| [0002](0002-native-ipad-reader.md) | Native iPad reader (PDFKit + live PencilKit); pdf.js reader on PC | superseded by 0023 |
| [0003](0003-swift-shell-not-capacitor.md) | iPad app = Swift shell hosting web views, not Capacitor | superseded by 0023 |
| [0004](0004-web-ui-vite-react.md) | Web UI with Vite + React, not Next.js | accepted |
| [0005](0005-quote-anchors.md) | Anchors are quotes, verified by the server | accepted (amended by 0021) |
| [0006](0006-ink-storage.md) | Ink stored as .pkdrawing + PNG | accepted (amended) |
| [0007](0007-harness-pydantic-ai.md) | Harness: pydantic-ai copied from distillcourse; pluggable models | accepted |
| [0008](0008-no-mcp-in-core.md) | No MCP in the core; plain tool list | accepted |
| [0009](0009-single-vm-gvisor-sandbox.md) | One VM, repos on disk, agent in a gVisor container | accepted (amended by 0016, 0018) |
| [0010](0010-no-approval-git-undo.md) | AI acts without approval; undo = git revert | accepted |
| [0011](0011-pluggable-teaching-strategies.md) | Teaching strategies are pluggable data | accepted |
| [0012](0012-no-vector-db.md) | No vector DB; outline + search + read tools | accepted (amended by 0016) |
| [0013](0013-fsrs-scheduling.md) | FSRS for spaced repetition | deferred |
| [0014](0014-ios-builds-in-cloud.md) | iOS builds on cloud CI, distributed via TestFlight | accepted |
| [0015](0015-licensing-and-borrowing.md) | Licence MIT; borrow ideas, not code | accepted |
| [0016](0016-no-database-files-and-object-store.md) | No database in v1; threads and page text as files; PDFs in an S3 store (SeaweedFS) | accepted |
| [0017](0017-notes-are-block-documents-with-ink.md) | A note is one block document; ink anywhere, stays put | accepted (rewritten 2026-12-04) |
| [0018](0018-hosting-on-existing-vps.md) | Host on the existing VPS with Docker Compose and our own Caddy on 443 | accepted |
| [0019](0019-single-user-login.md) | Single-user login: password + TOTP, sessions, device tokens | accepted |
| [0020](0020-server-api-and-sync.md) | Server API and sync: versioned writes, record ops, one WebSocket | accepted |
| [0021](0021-pdfium-not-pymupdf.md) | Server PDF work uses PDFium (pypdfium2), not PyMuPDF (AGPL) | accepted |
| [0022](0022-voice-mode.md) | Voice mode: self-hosted LiveKit, cascade around the tutor by default, Phonic optional | proposed |
| [0023](0023-ipad-app-is-the-web-app.md) | The iPad app is the web app; Pencil ink is a native PencilKit layer per scroll container | accepted |
| [0024](0024-book-guide-intake-plan.md) | Book guide (chunked, budgeted), intake and study plan; memory as an index of files; PROJECT.md holds the project goal | accepted |

## Template
```markdown
# NNNN: Title
Status: proposed | accepted | superseded by NNNN · Date: YYYY-MM-DD

## Context
## Decision
## Alternatives considered
## Consequences
## Evidence
## Revisit when
```
