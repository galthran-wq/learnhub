# apps/ipad — learnhub iPad app

A minimal SwiftUI iPad app (bundle id `dev.learnhub.app`, iPadOS 17+, iPad only). It shows a
PDFKit `PDFView` with a small bundled test PDF. This is the base for spikes S1 (PencilKit ink),
S2 (PDFKit vs pdf.js parity) and S4 (native reader + WKWebView panels).

Nothing is built locally. There is no Xcode on the dev machine and no `.xcodeproj` in git.
GitHub Actions builds everything, and you sideload the result yourself (see [INSTALL.md](INSTALL.md)).

## Layout
| Path | What |
|---|---|
| `project.yml` | XcodeGen spec. It is the source of truth for the Xcode project; `xcodegen generate` creates `learnhub.xcodeproj` (gitignored). |
| `learnhub/` | App sources: `LearnhubApp.swift`, `ContentView.swift`, `PDFKitView.swift` (a `UIViewRepresentable` around `PDFView`) |
| `learnhub/Resources/sample.pdf` | A 6-page test PDF: a coloured band, grid and big "p.N" on each page. Made by `scripts/make_test_pdf.py`, no third-party content. |
| `learnhub/Ink/` | S1: live PencilKit ink on PDFView pages, per-page `.pkdrawing` + `.ink.png` + `.ink.json` persistence, test debug hooks. Results: [S1-RESULTS.md](S1-RESULTS.md); device checklist: [S1-DEVICE-TEST.md](S1-DEVICE-TEST.md) |
| `learnhub/Canvas/` | S6: canvas page (`02.canvas.json`) with positioned elements, a PencilKit layer on top and an AI panel (`canvas_add`). The renderer and demo artifact live in `spikes/s6-canvas/` and are bundled as folder resources. Results: [S6-RESULTS.md](S6-RESULTS.md); device checklist: [S6-DEVICE-TEST.md](S6-DEVICE-TEST.md) |
| `learnhub/Note/` | S8: a TipTap note (`spikes/s8-note-ink/noteweb`, built in CI and bundled as `noteweb/`) in a WKWebView with a PencilKit layer synced on top, in note coordinates. Results and device checklist: [S8-RESULTS.md](S8-RESULTS.md) |
| `scripts/make_long_book_pdf.py` | Generates the 320-page text-heavy `longbook.pdf` at build time (CI also downloads `thinkpython2.pdf`; neither is committed) |
| `learnhubUITests/` | XCUITest: launches the app, checks the PDF loaded (`pdfView` has accessibility value `pages:6`), scrolls, and attaches screenshots with `.keepAlways` |
| `scripts/select_xcode.sh` | Selects the newest stable `/Applications/Xcode_*.app` on the runner. Set `XCODE_VERSION=16.4` to pin. |
| `scripts/pick_simulator.py` | Picks an available iPad simulator on the newest iOS runtime, from `simctl list -j` |
| `scripts/export_attachments.sh` | `xcresulttool export attachments` (Xcode 16+ syntax), then renames the files to their attachment names |

## CI (`.github/workflows/ipad.yml`)
The workflow runs on pushes to `main` and on PRs that touch `apps/ipad/**` or the workflow file. You can also start it manually (`workflow_dispatch`).
It uses only the standard `macos-15` runner, which is free and unmetered on this public repo. Never switch to `*-large` or `*-xlarge` runners: those are billed even on public repos.

Two jobs run in parallel:
1. **test**: select Xcode → `brew install xcodegen && xcodegen generate` → pick and boot an iPad simulator → `xcodebuild test` → export screenshots.
   - Artifacts: `ipad-screenshots` (PNGs and `manifest.json`), `ipad-xcresult` (the full result bundle; open it in Xcode on a Mac if you need to).
2. **ipa**: `xcodebuild build -destination generic/platform=iOS CODE_SIGNING_ALLOWED=NO` (Release) → zip `Payload/learnhub.app` into `learnhub-unsigned.ipa`.
   - Artifact: `learnhub-unsigned-ipa`. Sideloadly or AltStore signs it with your free Apple ID at install time.

Measured on 2026-12-03 with `macos-15`, Xcode 26.3, an iPad Pro 13-inch (M5) simulator and iOS 26.2:

| Step | Time |
|---|---|
| **ipa job, total** | **~40 s** (device build ~15–20 s) |
| **test job, total** | **~10.5 min** |
| ↳ first `simctl` call | ~1.5 min |
| ↳ simulator boot | ~1.8 min |
| ↳ build-for-testing | ~4 min (cold) |
| ↳ test run | ~2.3 min (the test itself takes 38 s) |

Almost all of the test job is simulator and runner warm-up, not our code. The cost is $0 because the repo is public.
macOS jobs can sit **queued for up to ~10 min** when other macOS workflows in the repo are running (for example the S2 parity workflow).
Docs-only changes (`*.md`) don't trigger the workflow.

Fetch the results from a Linux box:
```bash
gh run list -w ipad -L 5
gh run download <run-id> -n ipad-screenshots -D /tmp/shots
gh run download <run-id> -n learnhub-unsigned-ipa -D /tmp/ipa
```

## Extending this in later spikes
- **New source files:** put them under `learnhub/` or `learnhubUITests/`. XcodeGen picks up folders automatically, so you never edit a pbxproj.
- **New targets, frameworks, Info.plist keys or entitlements:** edit `project.yml`.
  - Free Apple ID signing does **not** support many capabilities (App Groups, iCloud, push and others). Sideloadly or AltStore may strip them or fail.
  - Keep entitlements minimal until there is a paid account.
- **More UI tests:** add `XCTestCase`s in `learnhubUITests/`. Every `XCTAttachment` with `.keepAlways` ends up in `ipad-screenshots`, named after `attachment.name`, so name them descriptively.
  - For Pencil-like input in S1, XCUITest can only send finger gestures (`press(forDuration:thenDragTo:)`, coordinate drags). Real Pencil feel still needs a device.
- **Test PDFs:** regenerate with `python3 scripts/make_test_pdf.py learnhub/Resources/sample.pdf 300` (for example, for a 300-page scroll test), or add other files to `learnhub/Resources/`. Large or third-party PDFs should be downloaded in CI rather than committed.
- **Screen recordings:** run `xcrun simctl io <udid> recordVideo out.mp4 &` in a step before `xcodebuild test`, then kill it with SIGINT afterwards and upload the file.
- **Web panels (S4):** add a `WKWebView` representable next to `PDFKitView`. For bundled HTML, add a folder reference resource in `project.yml` (`type: folder`).
- **TestFlight (later, with a paid account):** add an `archive` + `-exportArchive` job that uses an App Store Connect API key stored in repo secrets.
  - Never commit signing material: the repo is public.
