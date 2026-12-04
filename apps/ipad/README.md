# apps/ipad: the learnhub iPad app

A Swift/UIKit app (bundle id `dev.learnhub.app`, iPadOS 17+, iPad only), hosted by SwiftUI for the login and project screens. It is the native half of the MVP ([spec 10](../../docs/spec/10-mvp.md) M4, plus the native parts of M5 and M6), and talks to the server described in [apps/server/README.md](../server/README.md) under the contract in [spec 11](../../docs/spec/11-mvp-contracts.md).

Nothing is built locally: there is no Xcode on the dev machine and no `.xcodeproj` in git. GitHub Actions builds and tests it, and you sideload the unsigned IPA ([INSTALL.md](INSTALL.md)). What to try on the device: [MVP-DEVICE-CHECKLIST.md](MVP-DEVICE-CHECKLIST.md).

## What it does
- **Login** (0019): server address, password and authenticator code → `POST /api/auth/device` → the device token goes into the Keychain. Native calls send it as `Authorization: Bearer`; web panels get it as the `lh_session` cookie. Logout revokes the session on the server and clears the token and cookies. A revoked token sends you back to the login screen; queued writes wait and are sent after you log in again.
- **Projects and sources:** list and create projects; list a project's sources with their processing status; upload a PDF from Files. PDFs are downloaded once from `/api/blobs/<sha256>`, checked against the hash, and cached in Application Support by hash.
- **Native reader** (PDFKit, 0002): continuous scroll and zoom, live PencilKit ink on every page (spike S1), highlights and comments from `annotations/<source>.jsonl`, tutor highlights (purple underline), tutor marks, back stack, bookmarks, contents.
  - **Anchors** (0005): selections become `{page, quote, prefix, suffix, rects}`. Quotes are resolved with the S3 normaliser on `page.string` and `page.selection(for: NSRange)` (never `findString`); `rects` (display space, `[x0, y0, x1, y1]`) are the fallback. "…" quotes, prefix/suffix tie-breaks and a space-insensitive fallback are supported; the search goes hinted page → ±3 pages → whole book.
  - **Records:** highlight, comment, colour, delete, "Expand into note" are record ops (`add`/`update`/`delete`), shown at once and sent through the outbox.
  - **Ink** (0006): `.pkdrawing` written on every change; after a pause in writing it is queued for upload, then the PNG (`PKDrawing.image`, scale 3, light appearance) and the `{v, w, h, scale, page}` sidecar are rendered in the background and queued. Files: `ink/<source>/<page:04>.pkdrawing|.ink.png|.ink.json`. Changes from elsewhere (an undo, another install) are downloaded unless local edits are queued.
  - **Outbox** (0020): a persistent queue (`Application Support/learnhub/outbox`), sent in order, one at a time, retried with backoff until the server acknowledges. A newer write of the same file replaces the queued one in place. Whole-file writes use `If-Match`; ink is only written by the iPad, so on 412 the iPad's version wins. The cloud button in the bar shows what is waiting.
  - **Live updates:** the project WebSocket with `hello {device: "ipad-<id>", kind: "ipad"}`; `file_changed` reloads annotations, bookmarks and ink; the reader reports `view_state`.
- **Workspace** (style of prototypes/ui-v3): one bar (projects, back pill, title, sync, Pencil mode, highlight, list, bookmark, second pane, chat, more), **two panes** side by side and the **chat as a side panel**.
  - The second pane shows a web panel (note, map, collection, project home) or a second native reader. Drag the divider to resize; swap sides from the pane header; the header's picker chooses what it shows. The layout is remembered per project.
  - `lh://` links open in the *other* pane; from the chat, sources open in the reader and notes and maps in the second pane.
  - While the tutor runs a walkthrough, a step control ("Step 2 of 6 ‹ › ×") floats over the reader.
- **Web panels:** the server's web app routes in WKWebView with `?host=ipad`: `/p/<project>/chat`, `/p/<project>/notes/…`, `/maps/…`, `/collections/…`, `/p/<project>`. They are loaded from the server, so web changes need no new IPA.
- **Bridge** (0003, spec 11 §iPad bridge): `window.lhHost` is injected; the panel calls `window.webkit.messageHandlers.lh.postMessage({id, type, payload})` and the shell calls `window.lhBridge.receive(env)`.
  - Client tools: `get_view_state`, `navigate`, `highlight` (creates an `ai` record), `annotate` (arrow, brace, underline, margin note, drawn natively from the quotes' line rects; unknown quotes come back in `missing`), `clear_annotations`. The native app also answers them on its own WebSocket connection, so routing works whichever connection the server picks.
  - Selection actions go the other way: **Ask tutor** (`ask_tutor` to the chat panel), **Quote in note** (`insert_quote` to an open note), **New note** (the shell writes a note pinned to the passage, links the highlight to it, and opens it in the other pane).

## Select vs draw (spec 09)
S1 found that PDFKit turns text selection off while the Pencil can draw (markup mode). The default:
- **The Pencil always draws. Fingers scroll and zoom. A finger long-press, then drag, selects text** (our own gesture, so no mode switch is needed). Lifting shows the selection menu: Highlight, Comment, Ask tutor, New note, Quote in note, Copy.
- **Tapping** a highlight opens its menu (comment, colour, ask tutor, expand into note / open note, delete). Ordinary taps on the page do nothing.
- The **Pencil-mode button** in the bar (⌘⇧D) switches to *Pencil selects*: the Pencil drags out a text selection and ink is paused. Tap again to write.
- "Sharp zoom ink" (S1's crisp-at-zoom rendering, off by default) is in the ⋯ menu for the device A/B.

## Keyboard
⌘↓ / ⌘↑ page · ⌘[ back · ⌘⇧H highlight · ⌘J ask tutor · ⌘L chat input / back to the reader · ⌘\\ chat panel · ⌘⇧D Pencil draws/selects · ⌘⇧B bookmark · Esc leaves the chat input. Actions use unique `lh…` selectors (S4).

## Layout
| Path | What |
|---|---|
| `project.yml` | XcodeGen spec (source of truth for the Xcode project) |
| `learnhub/App/` | SwiftUI app, login, projects and sources, app state |
| `learnhub/Core/` | API client, Keychain and settings, outbox, live channel, anchors (normaliser, resolver), project context and PDF cache |
| `learnhub/Reader/` | reader view controller, annotation store, tutor marks, annotation list |
| `learnhub/Ink/` | page ink overlay (S1) and ink files |
| `learnhub/Web/` | web panel controller and bridge |
| `learnhub/Workspace/` | workspace (bar, panes, chat panel, client tools, links, walkthrough control) |
| `learnhubTests/` | unit tests (anchors, outbox) and integration tests against the test server |
| `learnhubUITests/` | end-to-end UI tests against the test server |
| `testserver/` | `seed.py` (project `ci` with two books) and `webstub/`, a test double of the web panels that implements the bridge contract |
| `Fixtures/book.pdf` | 12-page test book made by `scripts/make_book_pdf.py` (original prose) |

## CI (`.github/workflows/ipad.yml`)
Runs on pushes to `main`, `spike/**` and `mvp/**` and on PRs that touch `apps/ipad/**`. Standard `macos-15` runners only (free on this public repo; never `-large`/`-xlarge`).
1. **test:** starts `apps/server` on `localhost:8000` (uv, filesystem blobs, password `ci-password`, no TOTP, the web stub as the web build), seeds it, builds, and runs the unit and UI tests in an iPad simulator. Artifacts: `ipad-screenshots` (screenshots, the server log, the test project's git log and repo), `ipad-xcresult` on failure.
2. **ipa:** Release build for `generic/platform=iOS` without signing → `learnhub-unsigned-ipa`.

```bash
gh run list -w ipad -L 5
gh run download <run-id> -n learnhub-unsigned-ipa -D /tmp/ipa
gh run download <run-id> -n ipad-screenshots -D /tmp/shots
```

Launch arguments used by the tests: `-uiTest` (debug status line and command field), `-serverURL`, `-deviceName`, `-resetState YES`, `-uiTestAnyInput YES` (fingers draw, since the simulator has no Pencil), `-inkUploadDelay`.

## Spikes
The spike screens are gone; their findings live on in the code and in [S1-RESULTS.md](S1-RESULTS.md), [S4-RESULTS.md](S4-RESULTS.md) and [S6-RESULTS.md](S6-RESULTS.md).
