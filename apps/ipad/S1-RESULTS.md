# Spike S1: live PencilKit ink on a scrolling, zoomable PDFKit PDF

**Question.** Can a user write with the Pencil *directly* on a continuously scrolling, zoomable PDFKit PDF, Goodnotes-style, with ink that stays put, saves, reloads, and exports a pixel-faithful PNG for the PC viewer?

**Verdict: PASS on placement, persistence and export. Two things stay open and are decided on device ([S1-DEVICE-TEST.md](S1-DEVICE-TEST.md)): ink sharpness at high zoom, and scroll smoothness.**
- **PASS:** ink stays on its page and spot within 0.5 pt through scroll, zoom (1×, 2× and 4×), overlay teardown and recreation, and app kill and relaunch. This holds both for the stroke being written and for the saved stroke.
- **PASS:** the exported PNG matches the canvas to within 0.75 pt and keeps the marker and pencil textures.
- **OPEN, sharpness at zoom:** a plain overlay canvas gets *blurry* at 2–4×, because PencilKit rasterises at 1× page size and PDFView upscales it.
  - A fix exists (drive the canvas's own `zoomScale`). It makes saved ink crisp, but in the simulator it breaks the *live* stroke at high zoom: the stroke you're drawing is displaced or invisible until you lift the Pencil.
  - So the fix ships **off by default**, with a **"Sharp zoom ink"** toggle for the device A/B.
- **OPEN, performance:** the simulator on a shared runner is too noisy to measure what per-page canvases cost while scrolling. The plain-PDFView baseline varies 35× between runs.

Green run (all 9 UI tests passed): https://github.com/galthran-wq/learnhub/actions/runs/47242052371 (commit e8d7df1)
The screenshots, measurement JSONs and the screen recording `video-test/write-while-zoomed.mp4` referenced below are in that run's `ipad-screenshots` artifact. The installable IPA is the `learnhub-unsigned-ipa` artifact.
Environment: `macos-15` standard runner, Xcode 26.3, iPad Pro 13-inch (M5) simulator, iOS 26.2.

## What was built (`apps/ipad/learnhub/Ink/`)

| Piece | Notes |
|---|---|
| `InkReaderViewController` | `PDFView`: `.singlePageContinuous`, vertical, zoom 1×–4× of fit-width, `isInMarkupMode = true`. `pageOverlayViewProvider` puts an `InkPageOverlay` on every page. |
| Input routing | `drawingPolicy = .pencilOnly`. PDF scroll-view pan and pinch and PDFView's own gestures get `allowedTouchTypes = [.direct]`, so the Pencil never scrolls and fingers never draw. `-uiTestAnyInput` switches to `.anyInput` and disables drag-scrolling, so XCUITest drags draw. |
| `InkPageOverlay` | A transparent `PKCanvasView` whose **content coordinates are page display space** (S2: CropBox-relative, rotation applied, top-left origin, pt). `overrideUserInterfaceStyle = .light`, so dark mode never inverts ink on white paper. |
| Zoom sharpness (**opt-in**: "Sharp zoom ink" toggle, `-inkScaleFix YES`) | The canvas is laid out at k× page size inside a 1/k-scaled holder, with `canvas.zoomScale = k` (k = on-screen pt per page pt, updated 0.15 s after a zoom settles). k is capped so the canvas stays below about 8000 px (the Metal texture limit). PencilKit then rasterises at the final resolution. |
| Overlay pool (opt-in, `-inkPool`) | Up to 6 torn-down overlays are re-targeted to new pages instead of creating a new `PKCanvasView` per page. It made no measurable difference, so it is off. |
| `PKToolPicker` | One shared picker, kept visible by an invisible first-responder anchor, with every live canvas observing it. Pencil double-tap and squeeze are handled by the picker itself; there is no extra code. |
| `InkStore` | Writes `Documents/ink/<doc>/<page:04>.pkdrawing` synchronously on every change (avg 4–8 ms, max 12–24 ms for a 48-stroke page). `<page:04>.ink.png` (`PKDrawing.image(from: [0,0,W,H], scale: 3)`, light traits) and `<page:04>.ink.json` (`{"v":1,"page":N,"size":{"w","h","unit":"pt"},"scale":3,…}`) are written on a background queue, debounced 0.5 s, and also on overlay teardown and app resign/background. A stale or missing PNG is re-rendered when the page loads. The Files app can browse `ink/` (`UIFileSharingEnabled`). |
| Test PDFs | `scripts/make_long_book_pdf.py`: a 320-page text-heavy book generated at build time (Times body text, figures, code blocks). *Think Python 2e* (244 pp, CC BY-NC) is downloaded in CI. Neither is committed. |
| Debug hooks (`-uiTestDebug`) | A `dbgCmd` text field takes commands (goto, zoom, tool, dump, seed, thin, autoscroll, perf…). Results come back as JSON in `dbgOut`, including stroke bounds in page coordinates and page frames in window coordinates. |

## Results

Each on-screen check finds the ink pixels in a simulator screenshot, maps them back to page coordinates, and compares them with the model. The model is the stroke path bounds from the `PKDrawing`, grown by half the stroke width.

| # | Check | Result | Numbers |
|---|---|---|---|
| 1a | Stroke lands where the finger drew (X and box on p.2) | **PASS** | model vs finger path: 0.21 pt |
| 1b | On screen at 1× | **PASS** | max edge error 0.39 pt (3.33 px/pt) |
| 1c | After 4 finger swipes (fingers scroll *through* the canvases), jumping to p.60 (p.2's overlay is torn down) and coming back (overlay recreated and reloaded from disk) | **PASS** | model bounds identical; screen 0.39 pt |
| 1d | Zoom 2× / 4× | **PASS** | 0.54 pt / 0.47 pt (6.7 / 13.3 px/pt) |
| 1e | Writing while at 4× | **PASS** | tick drawn from (120,225) to (140,225) stored as (119.99, 224.98)–(140.04), and drawn on screen within 0.55 pt |
| 1f | Back to 1× | **PASS** | 0.39 pt |
| 1g | **Sharpness at 4×** | **FAIL by default / PASS with the opt-in fix** | Default: the ink is upscaled from 2 px/pt, with soft edges and about 7 px ramps at 13 px/pt (`t1-06-zoom4x-scalefix-off.png` vs `t1-07-zoom4x-scalefix-on.png`). With the fix, stroke edges are as crisp as the PDF text. Changing `contentScaleFactor`/`contentsScale` alone had **no** effect. |
| 1h | **Live (in-progress) stroke**, from a screen recording of slow 2.5 s strokes (`video-test/write-while-zoomed.mp4`, test0) | **PASS by default / FAIL with the fix at 4×** | Fix off, at 1× and 4×, and fix on at 1× (k = 1.66): the live stroke grows exactly under the finger, frame by frame. Fix on at 4×, uncapped (k = 6.66, 10546 px canvas): the live stroke was drawn 1.29× too big and offset (10546/8192 = 1.287, the texture limit), then jumped into place on lift. Capped (k = 5.05, 8000 px): the live stroke was not drawn at all until lift. Separately, one stroke committed at 4× after toggling the fix off and on was stored but not drawn until the next zoom change. Device GPUs have other limits, so this is a device A/B. |
| 2a | Kill (after save) and relaunch | **PASS** | 6/6 strokes, identical bounds; screen 0.39 pt |
| 2b | Kill 0.3 s after a stroke (before the debounced PNG) | **PASS** | the stroke survives (the .pkdrawing is written synchronously); the PNG is re-rendered on the next load |
| 3a | PNG geometry | **PASS** | 1836×2376 px = 612×792 pt × 3; the sidecar records W, H and scale |
| 3b | PNG vs on-screen ink, per stroke | **PASS** | max bbox edge difference: pen 0.15–0.29 pt, monoline 0.18, pencil 0.73, marker 0.68 pt (0.75 max over all runs) |
| 3c | Marker and pencil textures in the PNG | **PASS** | marker mean alpha 0.67 (translucent); pencil alpha σ 0.31 (grain visible in `t3-p0003.ink.png`) |
| 3d | Thin strokes | **PASS (PNG = screen)**, with a caveat | Strokes drawn by touch never came out thinner than about 3 pt: tool widths 1/2/4 gave 3.09/3.14/3.23 pt strokes. Exact-width synthetic strokes (raw `PKStrokePoint.size` of 0.5, 1 and 1.5 pt) render as **nothing on screen and nothing in the PNG**; 2 pt is barely visible (PNG α 0.16); 3 and 4 pt are fine. So S2's "thin strokes vanish" is PencilKit's pen renderer, not the export, and the PNG shows exactly what the canvas shows. Whether a real Pencil with the thinnest picker pen can produce such strokes is a device check (see the Files-app note in the checklist). |
| 4 | Scrolling the 320-page book with ink on 32 pages | **Inconclusive in the simulator** | see Performance |
| 5 | Screenshots reviewed by eye | **PASS** | no misplacement or ghost strokes. During fast in-app autoscroll, PDFKit shows blank or partially rendered pages for a moment, and Think Python shows red link-annotation borders before page content: that's PDFKit tile rendering, the same without ink. No ink flicker was seen. |

### Performance (simulator: indicative only)
In-app constant-speed autoscroll at 8000 pt/s through all 320 pages (about 53 s; CADisplayLink frame times). The 32 inked pages carry 48 strokes each.

The table shows two passes per configuration (green run 47242052371, default settings: sharp-zoom fix off, no pool). Hitch ratio = Σ(frame time − 16.7 ms) over frames longer than 1.5× the frame budget, per second of scrolling.

| Configuration | Pass | fps | hitch ms/s | frame p95 / p99 / max (ms) | frames > 100 ms | overlays created |
|---|---|---|---|---|---|---|
| Book, **no overlays** (plain PDFView) | 1 | 48.3 | 194 | 17 / 51 / 1647 | 18 | 0 |
| | 2 | 50.3 | 161 | 17 / 38 / 1321 | 14 | 0 |
| Book, ink overlays (default) | 1 | 47.0 | 216 | 17 / 38 / 6520 | 11 | 276 |
| | 2 | 30.9 | 483 | 34 / 557 / 2695 | 39 | 279 |
| Book, ink overlays + pool (`-inkPool`) | 1 | 41.0 | 316 | 17 / 114 / 2369 | 25 | 288 |
| | 2 | 46.3 | 228 | 17 / 121 / 1185 | 26 | 312 |
| Think Python (244 pp, real fonts, link annotations), ink overlays | 1 | 29.4 | 508 | 77 / 410 / 3571 | 47 | 232 |
| | 2 | 26.5 | 555 | 101 / 497 / 2123 | 55 | 222 |

Over 5 CI runs, the plain-PDFView baseline ranged from **12 to 433 ms/s** of hitch time, and the ink-overlay configurations from 170 to 572 ms/s.
- The two ranges overlap almost entirely. Overlays *may* add some cost (in this run's best pass they were within noise of the baseline), but the simulator on a shared runner can't resolve it.
- PDFKit's own tile rendering dominates: blank or half-rendered pages and 1–6 s stalls show up with and without ink.
- Pooling overlays made no measurable difference, so it's off.
- **The real test is item 10 of the device checklist.** Instruments on a device, with the Animation Hitches template, would give the authoritative numbers.

- XCTest `XCTOSSignpostMetric.scrollDragging/Deceleration` reports only durations in the simulator (about 0.15 s / 2.4 s per swipe batch), **no hitch ratio**. Real hitch metrics need a device run (Instruments or MetricKit).
- Memory (`phys_footprint`, the app's own sample) peaks at 220–480 MB with ink and 225–430 MB without, depending on the run (this run: 276–312 MB with ink, 224–239 MB without, about +50 MB). At most 8 overlays are live at once; they are torn down and recreated (or re-targeted from the pool) about 300 times per full pass.
- PNG render (background queue) per 48-stroke page: avg 110–200 ms, max 360–740 ms in the simulator. `.pkdrawing` write (main thread): avg 3–8 ms, max 9–25 ms.

## Known issues and limits
1. **Blur vs. live ink at zoom.** The default canvas is blurry at 2–4× zoom.
   - The `zoomScale` fix sharpens it, but in the simulator it breaks live-stroke rendering at high magnification (1h).
   - Other options if the device confirms the conflict:
     - (a) apply the fix only while no stroke is in progress, i.e. re-render sharp after the Pencil lifts;
     - (b) use a smaller canvas that covers only the visible part of the page at high zoom;
     - (c) accept the blur (Apple's own PDF markup in Files/Quick Look also re-renders after the zoom ends).
   - Nothing in Apple's docs covers any of this, so it's the main fragility to watch on iOS updates.
2. **`isInMarkupMode = true` turns off PDFKit text selection.** Spec 03 needs finger or trackpad text selection for highlights, so S4 or the reader must toggle markup mode, or route selection through its own gesture.
3. **PKToolPicker snaps widths to its presets.** Setting `selectedTool` to pen width 1 comes back as the picker's own width. Fine for users; tests set `canvas.tool` directly.
4. **Every displayed page gets a live `PKCanvasView`.** Creating them while flinging is a possible cost that the simulator could not resolve; pooling them did not help. Fallbacks if the device shows hitches: create the canvas only once scrolling slows, and show the cached `.ink.png` as an image while flinging.
5. Strokes that cross a page boundary are clipped per page: each page owns its part. This is item 4 of the device checklist.
6. XCUITest-only quirks: on link-heavy PDFs, accessibility snapshots fail while PDFKit is busy (debug mode hides the PDFView's accessibility children), and the debug text field sometimes needs a second tap.
7. Not tested: rotated or cropped pages in the reader (S2 covered the geometry), dark mode, iPadOS multitasking resize, and undo/redo (PKCanvasView supports it; the picker shows the buttons).

## Recommendations for the decisions (not edited here)
- **0002 (native iPad reader):** keep it. PDFKit overlays + PencilKit work and keep ink registered within 0.5 pt at 1×–4×. Add these to Consequences:
  - Sharp ink at 2–4× zoom isn't free: the plain overlay canvas is blurry, and the `zoomScale` fix conflicts with live strokes at high zoom in the simulator. Decide after the device A/B (checklist item 5). If needed, re-rasterise only after the Pencil lifts.
  - Markup mode conflicts with text selection; plan a mode toggle or a custom selection gesture.
  - The scroll cost of per-page canvases must be confirmed on device. The fallback is PNG placeholders while flinging.
- **0006 (ink as .pkdrawing + PNG):** confirmed. Add these:
  - The PNG covers `[0,0,W,H]` of page display space at scale 3, with a `.ink.json` sidecar holding W, H (pt) and scale.
  - Render under a light `UITraitCollection`.
  - Write the `.pkdrawing` synchronously on change and the PNG debounced and in the background, re-rendering it if stale on load.
  - The PNG is faithful to the canvas, including marker translucency and pencil grain, so the "pixel-identical" claim holds.
  - Drop the thin-stroke worry from S2: sub-2 pt pen strokes are invisible *on the canvas too*.
