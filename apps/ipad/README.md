# apps/ipad: the learnhub iPad app

A Swift/UIKit app (bundle id `dev.learnhub.app`, iPadOS 17+, iPad only). It is **the web app** (decision [0023](../../docs/decisions/0023-ipad-app-is-the-web-app.md)): the server's web app, full screen in one `WKWebView`, the same interface as on the PC. The native code does only what the web can't: the login, Pencil ink, and the voice call's audio session. The contract is [spec 11 §iPad bridge](../../docs/spec/11-mvp-contracts.md).

Nothing is built locally: there is no Xcode on the dev machine and no `.xcodeproj` in git. GitHub Actions builds and tests it, and you sideload the unsigned IPA ([INSTALL.md](INSTALL.md)). What to try on the device: [MVP-DEVICE-CHECKLIST.md](MVP-DEVICE-CHECKLIST.md).

## What it does
- **Login** (0019): server address, password and authenticator code → `POST /api/auth/device` → the device token goes into the Keychain and is set as the web view's `lh_session` cookie. The session survives relaunches. The web app's 401 or its Log out (`auth_required`) bring the login back; queued ink waits and is sent after the next login.
- **The web app**, loaded from the server (web changes need no new IPA), with `window.lhHost = {host: "ipad", device, ink: true, version: 2}`. WebKit's page zoom is off; the reader zooms itself (touch pinch, a CSS transform while it runs, reported to the ink layer on every step).
- **Pencil ink** (`Ink/`): the web app reports every ink scroller (`ink_layout`: a reader pane's pages, a note's column). Per scroller, `PaneInk` puts a scrollport-sized `PKCanvasView` over the web view, clipped to it, and copies WebKit's native scroll view for that element from KVO in the same transaction (spike S8's overlay, per pane); `zoomScale` = the reader's zoom, so ink is rendered at screen resolution. A new layout is applied in the commit that shows it (it waits for the scroll view's new content size). Edits are split back into page or note layers (`InkLayer`): `.pkdrawing` locally on every change, then the outbox, then the PNG and sidecar (0006). The server's versions come from the web app's file list. Undo/redo work on layers.
- **Input**: fingers and the trackpad/mouse pointer always go to WebKit (scroll, select, tap, long-press). WebKit's recognizers never get the Pencil; at hit-test time the Pencil is routed to the drawing recognizer of the pane under it, to the Select-text drag (`ink_select`), or to a tap the page turns into a click (`ink_tap`). With the lasso the canvas takes touches in its pane. Scribble is off. The Pencil's double-tap and squeeze follow the system setting (eraser, previous tool, colours).
- **Tools**: a compact strip floating at the top of the page in the web app (pen, highlighter, eraser, lasso, Select text, four colours, Done), the selected tool's options in a capsule under it, undo/redo in a capsule at the top left (`ink_tool`, `ink_undo`, `ink_state`). ⌘⇧D toggles Select text.
- **Keyboard and full screen** (spec 12): ⌘1–9, Ctrl+Tab, ⌘⇧[ / ] and ⌘W are `UIKeyCommand`s forwarded as `tab_select`, `tab_step`, `tab_close`; the status bar hides while the web app is in full screen.
- **Voice** (S9): `voice_audio_session` switches the audio session for a call (`Web/VoiceAudio.swift`).

## Layout
| Path | What |
|---|---|
| `project.yml` | XcodeGen spec (source of truth for the Xcode project) |
| `learnhub/App/` | SwiftUI app, native login, app state |
| `learnhub/Shell/` | the web view controller (bridge handlers, navigation, media permission) and the UI-test hooks |
| `learnhub/Ink/` | ink controller (routing, tools, undo, pinch), per-scroller canvas, layers and their files |
| `learnhub/Core/` | API client, Keychain and settings, outbox, project context |
| `learnhub/Note/` | note coordinates (column width, writing room, PNG extent) |
| `learnhub/Web/` | the bridge and the voice audio session |
| `learnhubTests/` | unit tests (ink layout, note geometry, outbox, voice) and integration tests against the test server |
| `learnhubUITests/` | end-to-end UI tests against the test server serving the real web app |
| `testserver/seed.py` | project `ci`: books `book`, `sample`, `markers` and the note `notes/ink-align.md` |
| `scripts/make_marker_pdf.py` | the ink alignment PDF: six teal boxes per page at known places |
| `Fixtures/book.pdf` | 12-page test book made by `scripts/make_book_pdf.py` (original prose) |

## CI (`.github/workflows/ipad.yml`)
Runs on pushes to `main`, `spike/**` and `mvp/**` and on PRs that touch `apps/ipad/**` or `apps/web/src/**`. Standard `macos-15` runners only (free on this public repo; never `-large`/`-xlarge`).
1. **test:** builds the web app, starts `apps/server` on `localhost:8000` serving it (filesystem blobs, password `ci-password`, no TOTP), seeds it, builds, and runs the unit and UI tests in an iPad simulator. Artifacts: `ipad-screenshots` (screenshots, measurements, the server log, the test project's git log and repo), `ipad-xcresult` on failure.
2. **ipa:** Release build for `generic/platform=iOS` without signing → `learnhub-unsigned-ipa`.

```bash
gh run list -w ipad -L 5
gh run download <run-id> -n learnhub-unsigned-ipa -D /tmp/ipa
gh run download <run-id> -n ipad-screenshots -D /tmp/shots
```

Launch arguments used by the tests: `-uiTest` (debug status line and command field), `-serverURL`, `-deviceName`, `-resetState YES`, `-uiTestAnyInput YES` (fingers draw, since the simulator has no Pencil), `-inkUploadDelay`.

## History
The native PDFKit reader, panes and toolbar of the MVP (decisions 0002, 0003) are in git history before 0023. Spike findings: [S1-RESULTS.md](S1-RESULTS.md), [S4-RESULTS.md](S4-RESULTS.md), [S6-RESULTS.md](S6-RESULTS.md); S8 is on the `spike/s8-note-ink` branch.
