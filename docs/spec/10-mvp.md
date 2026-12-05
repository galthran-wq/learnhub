# 10: Epic 1, the MVP

Status: **accepted 2026-12-04, in progress.** UI follows prototype `prototypes/ui-v3`.

> **2026-12-05:** after the first device test the iPad app became the web app with native ink ([0023](../decisions/0023-ipad-app-is-the-web-app.md)); the iPad rows below that mention the native reader are history.

Decisions: [0017](../decisions/0017-notes-are-block-documents-with-ink.md), [0018](../decisions/0018-hosting-on-existing-vps.md), [0019](../decisions/0019-single-user-login.md), [0020](../decisions/0020-server-api-and-sync.md)

## Goal
**I study a real textbook end to end with the tutor, mostly on the iPad, and continue on the PC.** Everything in [00 §Use cases](00-overview.md) works at a basic level: textbook study, a language textbook with a vocabulary collection, and a system-design project with a map.

## Scope
| In the MVP | Later |
|---|---|
| Server on the VPS, public domain, login | Offline iPad, passkeys |
| Projects as git repos; PDF upload, page text, TOC | EPUB, audio, scanned PDFs |
| iPad: native reader (highlights, comments, annotation list, back stack, live ink), web panels | Marker stroke → highlight |
| PC: pdf.js reader, same panels, ink view-only | Ink editing on the PC |
| Tutor: harness, all tools in [04](04-agent-and-tools.md), teaching modes as skills invoked from chat (walkthrough, low-energy); several chats per book; `annotate` (arrows, brackets, margin notes attached to quotes), MEMORY.md | `socratic`, `discovery`, `review` strategies; spaced repetition |
| Notes: one block document, ink anywhere (stays put, lasso), folders, pinned to passages or free | Ink that follows text |
| Maps (Excalidraw, per spike S7) with links to passages, notes and submaps | Map ink with native PencilKit |
| Collections (vocabulary) | Other collection types |
| Sandbox (`bash` in gVisor) and vision (`view_page`) | MCP server |

## How the MVP is put together
- **Server** ([06](06-architecture.md), [0018](../decisions/0018-hosting-on-existing-vps.md)): Docker Compose on the VPS with `caddy` (443, real certificate), `api` (FastAPI, also serves the web build) and `seaweedfs`, at `learnhub.5.9.39.154.sslip.io`.
- **One web app, two hosts:** the same React build runs in the PC browser (with the pdf.js reader) and in the iPad's web panels. **The iPad loads the panels from the server**, so web changes reach the iPad without reinstalling the app. Only native changes (reader, ink) need a new IPA.
- **API and sync** ([0020](../decisions/0020-server-api-and-sync.md)): the server is the single source of truth.
  - Whole files are written with version checks.
  - Annotations and collection items are changed record by record.
  - A WebSocket per project pushes changes and carries chat and AI tool calls.
  - The iPad is online-only, but keeps an outbox so ink and annotations are never lost when the network drops.
- **Login** ([0019](../decisions/0019-single-user-login.md)): password (+ TOTP) → long-lived session; the iPad app logs in natively once and stores a device token in the Keychain.

## Milestones
**You test once, at the end.** The milestones are the build order, not checkpoints for you: each one is verified by automated tests on CI (and by me reading screenshots), and the next starts when it's green. Native and web work can run in parallel after M2.

Things that only a device can settle (Pencil feel, zoom sharpness, select vs draw, scroll smoothness) get sensible defaults from the spikes, with a setting where there's a real choice, and you judge them in the final acceptance.

| # | Milestone | Verified (automatically) when |
|---|---|---|
| **M1** | **Server skeleton and deploy:** monorepo (`apps/server`, `apps/web`, `apps/ipad`); Compose with Caddy on 443; login; projects; CI builds the images and deploys on push to `main` | login works at `https://learnhub.5.9.39.154.sslip.io` (browser and the iPad app on the simulator); creating a project creates a git repo on the server |
| **M2** | **Sources and the file API:** PDF upload → object store; page text and TOC; the file and record API; WebSocket events; auto-commit (one per AI turn; my edits batched); history and undo | an uploaded book's text is greppable in the repo; an edit from one client reaches another within 2 s; undo reverts a commit |
| **M3** | **PC reader:** the pdf.js reader from S7 inside the app; one bar + switcher, back pill; highlights, comments, annotation list; back stack; ink PNG overlay | annotating a book in the browser survives a reload |
| **M4** | **iPad app v1:** S4 shell + S1 ink wired to the server; login; project and source picker; PDF cache by hash; highlights and comments from files; ink saved locally first, then uploaded; panels loaded from the server; the select-vs-draw interaction decided ([09](09-open-questions.md)) | highlights and ink made in the simulator appear in the browser |
| **M5** | **Tutor v1:** harness; chat panel; the server tools; client tools (`get_view_state`, `navigate`, `highlight`) routed to the device I'm chatting from; quote verification; teaching modes as skills, walkthrough from chat; several chats; `annotate`; MEMORY.md with consolidation; cost caps; "undo that" | with a real model, asking about a passage highlights it, moves the view, and a later session sees the memory |
| **M6** | **Notes** ([0017](../decisions/0017-notes-are-block-documents-with-ink.md)): TipTap block editor (math, images, code, citation links); folders; pinned to passages with margin cards; "Expand into note"; iPad PencilKit ink over the note (after spike S8); `create/edit_note` | the tutor writes a note pinned to a passage; a note with an image and ink round-trips |
| **M7** | **Maps:** Excalidraw (S7) with a folder tree, links to passages, notes and submaps; math elements; `map_add` and friends for the AI | the tutor drafts a chapter map; tapping a node opens the passage |
| **M8** | **Collections:** `collections/<name>.jsonl`; `collection_upsert/find`; a collection panel; items link to where I first met them | over a language textbook unit, the tutor keeps a deduplicated vocabulary list |
| **M9** | **Sandbox and vision:** `runsc` registered with Docker; the `bash` tool in a gVisor container with the project mounted, no secrets, egress allowlist; `view_page` | the tutor puts an SVG diagram or a plot into a note, and reads a page render |

## Delivery and acceptance
You get one deployed server and one IPA, plus a short acceptance checklist (about 30 minutes):
1. Log in on the iPad and the PC.
2. Upload a textbook; read and highlight on the iPad, write on a page, see it all on the PC.
3. Ask the tutor about a passage; it highlights it, moves your view and writes a note attached to it; "undo that" works.
4. Start a note from a passage, add an image and handwriting; open the chapter map the tutor drafted.
5. Read a language textbook page; check the vocabulary list.
6. The device questions from the spikes: Pencil feel, zoom sharpness, select vs draw, scrolling.

**MVP done** = all of that works, and then you use it for one real chapter.

## Testing
As in [07](07-testing.md), plus:
- Server: API tests (versions, conflicts, record ops, undo), quote verification against the test books.
- Web: Playwright in Chromium and WebKit for reader, chat, notes, map.
- iPad: XCUITest on CI as in the spikes; one device checklist at the end.
- An end-to-end smoke test against a staging Compose stack on CI: upload, annotate, chat with a stub model, undo.

## Risks
- **Selecting text vs writing with the Pencil** on the iPad (S1). Decide early in M4.
- **The 7-day sideload expiry** is a nuisance for daily use. Panels served from the server limit reinstalls to native changes.
- **Binary ink in git** (`.pkdrawing`, `.ink.png`) grows the repos. Fine for one user; can move PNGs to the object store later.
- **Shared VPS:** disk (85% used) is shared with other projects; port 80 belongs to distillcourse.
- **Ink over web notes on iPad** (S8) is unproven.
