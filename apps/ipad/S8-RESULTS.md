# Spike S8: PencilKit ink over a WKWebView-hosted TipTap note

**Question.** Decision [0017](../../docs/decisions/0017-notes-are-block-documents-with-ink.md) makes a note one TipTap block document, laid out at a fixed column width, with native PencilKit ink on top on the iPad. Does the ink stay aligned with the text while scrolling and zooming? Can fingers still edit text while the Pencil draws? Does the ink survive the text growing? Is it saved per [0006](../../docs/decisions/0006-ink-storage.md), and does the PNG line up on the PC?

**Verdict: PASS on 5 of 6 goals. Goal 5 is PARTIAL: saving passes, but the lasso could not be driven in the simulator, so it is a device check.**

**Recommendation: the overlay.** Use a viewport-sized `PKCanvasView` on top of the `WKWebView`, and copy the web view's `zoomScale` / `contentOffset` / `contentSize` onto it from KVO. It aligns exactly as well as a canvas inside the scroll content, and its ink stays sharp at zoom. The in-content canvas is blurry from 2× up (details below).

| # | Goal | Verdict | Key numbers (overlay; in-content in brackets where it differs) |
|---|---|---|---|
| 1 | Ink stays on the text while scrolling: programmatic scrolls, 6000 pt/s autoscroll, finger flicks with momentum | **PASS** | Ink-to-text drift in screenshots (rest and mid-autoscroll): **max 0.31 note pt = 0.45 screen pt** [0.20 / 0.28]. Per-frame layer disagreement: **0.000 pt** in 296 autoscroll frames (6013 pt/s) and 561 moving flick frames (up to 2820 pt/s). Ink vs model at rest 0.58 pt, markers vs DOM 0.28 pt. |
| 2 | Aligned at zoom and at other widths: 2×, 3×, landscape, 744 pt (iPad mini), 507 pt (Split View third) | **PASS** | Drift 0.08–0.42 note pt at every zoom and width. The column refits exactly: zoom = width / 720 (1.433, 1.911, 1.033, 0.704). Stroke written at 3× lands 0.05 pt from its DOM-derived target. |
| 3 | Fingers edit text, the Pencil draws (`.pencilOnly`) | **PASS** (simulator: fingers only) | Tap → caret at the tapped spot; typed text goes there (`…point S8typed note…`). Double-tap selects a word (`"note"`). A swipe scrolls 680 pt. Fingers drew 0 strokes. 71 gesture recognizers in WebKit and its scroll view no longer accept the Pencil (cumulative, including ones WebKit added when the editor got focus). |
| 4 | Text inserted above; the note grows | **PASS** | 20 paragraphs inserted: every marker moved +780 pt, ink moved **0.00 pt** (stays at its note coordinates, as 0017 intends). Typing Return above: ink 0.00. The canvas extends with the content (canvas contentSize = web contentSize). Stroke drawn at y = 4450, below the old note end (3673): 0.12 pt from target, 0.57 pt on screen. The note keeps 480 pt of writing room below text and ink. |
| 5 | Lasso move; saved per 0006 in note coordinates | **PARTIAL**: saving PASS; lasso is a device check | Synthesized touches never produce a lasso selection, **not even on a plain `PKCanvasView`** (control test 5b), so this is a simulator limit, not our input routing. The same API draws pen strokes exactly (0.0–0.17 pt). The model change a lasso drag makes (stroke transform +60/+40) is drawn at its new place (0.57 pt), saved and reloaded (0.64 pt). `.pkdrawing` first (2–20 ms, synchronous), then PNG + `.ink.json` (debounced, background). PNG 2160 × 3h px, sidecar `{w: 720, h, scale: 3}`. |
| 6 | PC: the PNG overlaid on the same note in desktop browsers | **PASS** | Chromium and WebKit (Playwright, Linux): ink vs iPad stroke model **0.16 pt**; note height 3673 = 3673; marker tops identical (WebKit +0.5); ink-to-marker offsets vs the iPad screenshot 0.59 pt (Chromium), 0.27 pt (WebKit). |

**Green run:** [47425615316](https://github.com/galthran-wq/learnhub/actions/runs/47425615316). It includes every UI test (S1/S4/S5/S6/S8, 26 tests), 8 unit tests, the unsigned IPA and both PC jobs. The numbers above come from that run and from its UI-test twin [47414371798](https://github.com/galthran-wq/learnhub/actions/runs/47414371798) (same S8 code; only the S6 PC job differed, see issue 6).

Artifacts:
- `ipad-screenshots`: `s8-overlay-*` / `s8-content-*` screenshots, `test*_…-measurements.json`, `s8-pc-ref.json` and `app-notes/s8/`, the saved note.
- `note-pc`: `pc/report.md`, plus `pc/{chromium,webkit}/{pc.png,report.json}`.
- `learnhub-unsigned-ipa`: the installable app.

Environment:
- iPad: `macos-15` standard runner, Xcode 26.3, iPad Pro 13-inch (M5) simulator, iOS 26.2.
- PC: `ubuntu-latest`, Playwright 1.65 (Chromium with `--font-render-hinting=none`, and WebKit), TipTap 3.35, Noto Serif / Noto Sans Mono from npm.

## What was built

| Path | What |
|---|---|
| `spikes/s8-note-ink/noteweb/` | The note page. `src/note.js` is TipTap (StarterKit + a test "marker" mark) plus `window.LHNote` (`init`, `measure`, `insertAbove`, `setInkExtent`, `getJSON`). `note.css` holds the 720 pt column: bundled fonts, integer line heights, no text autosizing. `host.html` (iPad) uses `<meta viewport width=720>`, so WebKit scales the column to fit. `view.html` is the PC viewer, with the ink PNG absolutely positioned at the note origin. `build.mjs` bundles everything with esbuild into `dist/noteweb/`; it is built in CI and never committed. `pc-render.mjs` is the PC check. |
| `apps/ipad/learnhub/Note/NoteInkViewController.swift` | The screen. Modes are `overlay` (default) and `content` (`-noteMode content`, or the toolbar's segmented control). It handles input routing, scroll/zoom sync, saving and the S4 bridge (`note_resized`, `note_changed`, `note_focus`). It also defines `NoteStore`: `Documents/notes/s8/s8-demo.{note.json,pkdrawing,ink.png,ink.json}`. |
| `…/Note/NoteGeometry.swift` | The note ↔ view mapping (`view = note × zoom − contentOffset`) and the PNG extent. Unit-tested. |
| `…/Note/NoteDebug.swift` | Test hooks (the S1/S6 `dbgCmd` protocol): dump, seed, scroll, zoom, width, insert, autoscroll, per-frame tracking, move, flush. |
| `Ink/InkStore.swift` | Gained `layerSpace` (sidecar label) and `renderBand`: notes render their PNG in 2000 pt bands, stitched into one bitmap. A 3546 pt note is 10638 px tall, beyond the 8192 px texture limit. |
| `learnhubTests/` (new unit-test target) | The mapping, fit zoom per iPad width, PNG extent, a note-layer PNG in note coordinates (pixel check), and no seam at band boundaries. |
| `learnhubUITests/S8NoteInkTests.swift` | `S8OverlayTests` (goals 1–6, plus the lasso control 5b) and `S8ContentTests` (goals 1, 2 and 4 for the alternative). Lasso loops use XCTest's private multi-point event synthesis, the API WebDriverAgent uses. |
| `.github/workflows/ipad.yml` | Builds the note bundle before XcodeGen. Exports `Documents/notes`. Adds the `note-pc` job (ubuntu, Chromium + WebKit). Adds per-test time limits. `workflow_dispatch` accepts an `only` list for targeted runs. |

### Input routing (both modes)
- The canvas never receives touches itself (`isUserInteractionEnabled = false`). Its `drawingGestureRecognizer` is moved to the host view, an ancestor of the web view.
- Every touch is hit-tested into WebKit. The drawing recognizer on the ancestor sees it as well, and with `.pencilOnly` it accepts only the Pencil.
- Every WebKit gesture recognizer, plus the scroll view's pan and pinch, gets `allowedTouchTypes` without `.pencil`. This is re-applied when the editor gains focus, because WebKit adds recognizers lazily. So the Pencil never scrolls, places the caret or selects text.
- A `UIScribbleInteraction` that refuses to begin is added to WebKit's content view, so the Pencil doesn't turn into handwriting-to-text. Only a device can confirm this works (checklist item 3).
- **Lasso tool:** the canvas takes its recognizer back and becomes interactive and first responder. That is the configuration of a plain `PKCanvasView`. While the lasso is active, fingers don't reach the text. `-noteLassoOnHost` is the A/B alternative.
- Saving follows 0006: `.pkdrawing` on every change, then the PNG + `.ink.json` 0.5 s later in the background, and again on resign/background. The PNG covers `[0, 0, 720, h]` of note space, with h = bottom of the lowest stroke + 2. It follows the ink, not the text, since 0017 lets the two drift apart. The sidecar stores `w`, `h`, `scale: 3` and `space: "note (…)"`.

## How alignment was measured
- The test note (3673 pt) has 12 teal marker boxes. The DOM reports their rects over the bridge, in note coordinates.
- `seed` adds a magenta stroke 5 pt under each marker.
- In any screenshot, the ink-to-marker offset (centroids, sub-pixel) must equal the model offset (15, 17) pt. This measures drift directly in the pixels and needs no scroll position from the app, so it also works mid-scroll.
- At rest, ink and markers are additionally compared with the model mapped through WebKit's content view, which shows where the text actually is (as in S6). The tolerance is 1 pt.
- Per frame, a `CADisplayLink` compares where the text layer and the ink layer place the same note points: model and presentation layers, window pt.
- Finger strokes are aimed from DOM rects, and the stored strokes are compared with the target.

| Check (screenshot numbers, max over frames) | overlay | in-content |
|---|---|---|
| At rest, 6 scroll positions: ink-to-marker drift (note pt / screen pt) | 0.31 / 0.45 | 0.20 / 0.28 |
| Mid-autoscroll frames (5 screenshots at 6000 pt/s, 16–17 pairs) | 0.31 / 0.45 | 0.20 / 0.28 |
| Ink vs model at rest (pt) | 0.58 | 0.58 |
| Per-frame layer disagreement: autoscroll / flicks (window pt) | 0.000 / 0.000 | 0.000 / 0.000 |
| 2×, 3× zoom: drift (note pt) | 0.10, 0.08 | 0.10, 0.09 |
| Landscape, 744 pt, 507 pt: drift | 0.14, 0.22, 0.42 | 0.02, 0.23, 0.39 |
| **Stroke edge ramp at 3× (px per edge, 10–90 %)** | **1.5** | **7.5** |
| Stroke edge ramp at 2× / fit | 2.5 / 2.0 | 5.5 / 3.0 |

The drift numbers repeat between rest and moving frames because scroll offsets snap to device pixels, so the same pixel phases recur. The residue (≤ 0.45 screen pt, under 1 px) is anti-aliasing of the two renderers. It shows up identically at rest.

**Why the overlay wins:**
- Alignment is the same in both. In the overlay, KVO on the web view's scroll view fires synchronously inside the same Core Animation transaction as the scroll change. The two layers never disagreed in any sampled frame, during 6000 pt/s autoscroll or momentum.
- The in-content canvas is note-sized and scaled by a transform, so PencilKit rasterises it at 1 note pt and the result is upscaled. That gives 5× softer edges at 3×, the S1 "blurry at zoom" problem again.
- A note-sized canvas also grows with the note: 720 × 4932 pt here, about 14000 px tall at 2× before zoom. The overlay canvas is always screen-sized and uses PencilKit's own zoomed scrolling, which is what Notes does.
- One cost of the overlay: during a pinch, WebKit shows a scaled tile until it re-renders, while PencilKit re-renders at once. Text can be briefly soft while the ink is sharp. That is cosmetic, and the positions agree.

## Issues and limits
1. **Lasso is untested by automation.** XCTest's synthesized touches don't make PencilKit lasso selections, not even on S6's plain canvas (5b). Selection also needs the canvas to be first responder. The routing for the lasso mirrors a plain canvas, so it should work, but **device checklist item 5 decides.**
2. **Pencil-specific paths are untested by automation.** XCUITest only sends finger touches. In tests `-uiTestAnyInput` makes fingers draw through the very same recognizer, while `.pencilOnly` blocking fingers is tested. Still to confirm on a device: Pencil vs WebKit (no caret, no selection, no Scribble), palm rejection, and the tool picker.
3. **The tool picker and the keyboard.** The picker is shown for an invisible anchor and for WebKit's content view, so it should stay up while typing. The picker's own layout while the keyboard is up still needs checking on a device.
4. **PNG render time.** A 2160 × 10638 px PNG took 1.5–5.9 s on the simulator's CPU renderer. It is off the main thread and banded, and the `.pkdrawing` is always written first. Re-measure on a device. For long notes, consider tiling the PNG per 2000 pt band (`ink.0.png`, `ink.1.png`…) instead of one tall image.
5. **Text parity PC ↔ iPad.**
   - Line positions are identical: note height 3673 on both sides, and marker tops equal in Chromium.
   - The inline background box of a span is 24 pt on the iPad and 23 pt on Linux, from font-metric rounding. That is what the reported "DOM delta 1 pt" is, not a text shift.
   - S6's rules (bundled font, integer line height, no hinting in headless Chromium) carry over to notes unchanged.
6. **Test isolation.** The lasso control (5b) uses the S6 page and restores its ink. A first version reset the page and broke the S6 PC job. Fixed in the green run.
7. **Simulator quirks.**
   - Screenshots taken right after a flick come after momentum ends, because XCUITest waits for idle. Momentum is covered by the per-frame tracker (561 moving frames, 0 drift) and the autoscroll screenshots.
   - WebKit's initial scale was 1.43414 instead of 1.43333 (fit) until the first relayout. The ink follows whatever WebKit uses, so this doesn't matter.
8. **Out of scope.** Markdown as the storage format: the spike saves TipTap JSON as `s8-demo.note.json`. Also out of scope: math, images, undo across text and ink, and dark mode.

## Recommendations for the decisions (not edited here)
- **0017:**
  - Confirmed: TipTap in a `WKWebView`, with a PencilKit overlay synced by KVO.
  - Add the column rules: 720 pt, `<meta viewport width=720>`, `preferredContentMode = .mobile`, bundled fonts, integer line heights.
  - Add: the note keeps writing room below its last text or ink.
  - Add the input routing above, and a lasso mode in which the canvas owns touches.
- **0006:** for notes, the PNG covers `[0, 0, 720, h]` of note space, with h following the ink. It is rendered in bands so no single render exceeds the GPU texture limit, and the sidecar stores `w`, `h` and `scale`.

## Device checklist (about 10 minutes)
Install the `learnhub-unsigned-ipa` artifact from the green run ([INSTALL.md](INSTALL.md)). On the reader screen, tap **Note ink spike →**. The note has teal boxes. The segmented control at the top left switches the ink layer between **Overlay** (recommended) and **In content**. Note pass, fail or a short note for each item.

1. **Pencil feel:** write over the text and in the blank space at the bottom. Does latency and smoothness feel like the S1 reader?
2. **Finger vs Pencil:**
   - A finger tap places the caret and the keyboard types there. A finger double-tap or long press selects a word.
   - A finger never draws.
   - The Pencil never moves the caret, never selects, and never scrolls.
3. **Scribble:** writing with the Pencil over text must stay ink, never turn into typed text.
4. **Scrolling smoothness:** flick fast through the note with ink on it. Does the ink ever lag behind the text, even for a frame? Any stutter?
5. **Lasso:** pick the lasso in the tool picker, circle some strokes, drag them somewhere else. Do they move and stay put after reopening the app? (While the lasso is active, fingers don't edit text; that is by design.)
6. **Zoom:** pinch to about 3×. Is the ink sharp, and still on the same letters? Repeat in **In content** mode: the ink should be visibly softer there.
7. **Rotate and Split View:** rotate the iPad, and put the app in Split View. The note re-fits the width, and the ink stays on the same words.
8. **Text grows:** tap **Insert text above**. The text moves down and the ink stays where it was (0017 behaviour). Is this acceptable for now, with the lasso to fix it up?
9. **Tool picker and keyboard:** does the tool picker stay usable while the keyboard is up?
10. **Files:** Files → On My iPad → learnhub → `notes/s8/`. Open `s8-demo.ink.png` (only your ink) and `s8-demo.ink.json`.
