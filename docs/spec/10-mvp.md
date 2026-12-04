# 10: Epic 1, the MVP

Status: **draft, not yet discussed.** Interface and design decisions come first; nothing here is built yet.

Decisions: [0018](../decisions/0018-hosting-on-existing-vps.md), [0019](../decisions/0019-single-user-login.md), [0020](../decisions/0020-server-api-and-sync.md)

## Goal
**I study a real textbook end to end with the tutor, mostly on the iPad, and continue on the PC.** Everything in [00 §Use cases](00-overview.md) works at a basic level: textbook study, a language textbook with a vocabulary collection, and a system-design project with a map.

## Scope
| In the MVP | Later |
|---|---|
| Server on the VPS, public domain, login | Offline iPad, passkeys |
| Projects as git repos; PDF upload, page text, TOC | EPUB, audio, scanned PDFs |
| iPad: native reader (highlights, comments, annotation list, back stack, live ink), web panels | Marker stroke → highlight |
| PC: pdf.js reader, same panels, ink view-only | Ink editing on the PC |
| Tutor: harness, all tools in [04](04-agent-and-tools.md), strategies `guided` and `low-energy`, MEMORY.md | `socratic`, `discovery`, `review` strategies; spaced repetition |
| Artifacts: flow pages and canvas pages, attached to passages | Ink that follows canvas elements |
| Maps (Excalidraw, per spike S7) with links to passages, artifacts and submaps | Map ink with native PencilKit |
| Collections (vocabulary) | Other collection types |
| Sandbox (`bash` in gVisor) and vision (`view_page`) | MCP server |

## How the MVP is put together
- **Server** ([06](06-architecture.md), [0018](../decisions/0018-hosting-on-existing-vps.md)): Docker Compose on the VPS with `api` (FastAPI, also serves the web build) and `seaweedfs`. It sits behind the VPS's existing edge proxy at `learnhub.<domain>`.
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
| **M1** | **Server skeleton and deploy:** monorepo (`apps/server`, `apps/web`, `apps/ipad`); Compose; route on the edge proxy; login; projects; CI builds the images and deploys on push to `main` | login works at `https://learnhub.5.9.39.154.sslip.io` (browser and the iPad app on the simulator); creating a project creates a git repo on the server |
| **M2** | **Sources and the file API:** PDF upload → object store; page text and TOC; the file and record API; WebSocket events; auto-commit (one per AI turn; my edits batched); history and undo | an uploaded book's text is greppable in the repo; an edit from one client reaches another within 2 s; undo reverts a commit |
| **M3** | **PC reader:** the pdf.js reader from S7 inside the app; tabs; highlights, comments, annotation list; back stack; ink PNG overlay | annotating a book in the browser survives a reload |
| **M4** | **iPad app v1:** S4 shell + S1 ink wired to the server; login; project and source picker; PDF cache by hash; highlights and comments from files; ink saved locally first, then uploaded; panels loaded from the server; the select-vs-draw interaction decided ([09](09-open-questions.md)) | highlights and ink made in the simulator appear in the browser |
| **M5** | **Tutor v1:** harness; chat panel; the server tools; client tools (`get_view_state`, `navigate`, `highlight`) routed to the device I'm chatting from; quote verification; `guided` and `low-energy`; MEMORY.md with consolidation; cost caps; "undo that" | with a real model, asking about a passage highlights it, moves the view, and a later session sees the memory |
| **M6** | **Artifacts:** flow pages (CodeMirror, KaTeX, SVG, citation links); canvas pages (S6 renderer, iPad ink on top, a bundled open font); attach to passages, margin markers; `create/edit_artifact`, `canvas_add` | the tutor writes a chapter note attached to a passage; a canvas page with a snippet and ink round-trips |
| **M7** | **Maps:** Excalidraw (pending S7) with links to passages, artifacts and submaps; math elements; `map_add` and friends for the AI | the tutor drafts a chapter map; tapping a node opens the passage |
| **M8** | **Collections:** `collections/<name>.jsonl`; `collection_upsert/find`; a collection panel; items link to where I first met them | over a language textbook unit, the tutor keeps a deduplicated vocabulary list |
| **M9** | **Sandbox and vision:** `runsc` registered with Docker; the `bash` tool in a gVisor container with the project mounted, no secrets, egress allowlist; `view_page` | the tutor puts an SVG diagram or a plot into an artifact, and reads a page render |

## Delivery and acceptance
You get one deployed server and one IPA, plus a short acceptance checklist (about 30 minutes):
1. Log in on the iPad and the PC.
2. Upload a textbook; read and highlight on the iPad, write on a page, see it all on the PC.
3. Ask the tutor about a passage; it highlights it, moves your view and writes a note attached to it; "undo that" works.
4. Make a canvas page with a snippet and handwriting; open the chapter map the tutor drafted.
5. Read a language textbook page; check the vocabulary list.
6. The device questions from the spikes: Pencil feel, zoom sharpness, select vs draw, scrolling.

**MVP done** = all of that works, and then you use it for one real chapter.

## Testing
As in [07](07-testing.md), plus:
- Server: API tests (versions, conflicts, record ops, undo), quote verification against the test books.
- Web: Playwright in Chromium and WebKit for reader, chat, artifacts, map.
- iPad: XCUITest on CI as in the spikes; one device checklist at the end.
- An end-to-end smoke test against a staging Compose stack on CI: upload, annotate, chat with a stub model, undo.

## Risks
- **Selecting text vs writing with the Pencil** on the iPad (S1). Decide early in M4.
- **The 7-day sideload expiry** is a nuisance for daily use. Panels served from the server limit reinstalls to native changes.
- **Binary ink in git** (`.pkdrawing`, `.ink.png`) grows the repos. Fine for one user; can move PNGs to the object store later.
- **Excalidraw's fit** for links, math and AI edits is pending S7.
- **Shared VPS:** the edge proxy and disk (85% used) are shared with other projects.
