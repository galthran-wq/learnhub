# Spike S6: canvas pages (positioned elements + ink on top, iPad and PC)

**Question.** Are canvas pages ([0017](../../docs/decisions/0017-notes-are-block-documents-with-ink.md)) practical? A fixed-size page with freely placed text (Markdown + math), images, SVG and PDF snippets, a PencilKit layer over all of it, elements the AI can add at a position, and a PC view that shows the same thing at the same positions.

**Verdict: PASS on all five checks. Recommend accepting 0017.** Two conditions on the format came out of it:
- text must use a font bundled with the renderer;
- the text CSS must use an integer line height.

Without these, the iPad and the PC wrap text differently (see check 4).

| # | Check | Verdict | Key numbers |
|---|---|---|---|
| 1 | iPad: `02.canvas.json` renders text (bold, italic, code, inline KaTeX), image, SVG and a PDF snippet. Finger move and resize save back to the JSON. Tapping a snippet reports its anchor. | **PASS** | DOM boxes = JSON boxes (0.00 pt). On screen: frames within 0.23–0.50 pt of the model. Move +40/+30: stored exactly (`[440,70,320,240]`). Resize +60/+40 with locked aspect: off by 0.25 pt. Snippet tap → `{book, 3, [60,12,552,132]}` in the native log and the web panel. |
| 2 | Live PencilKit layer over the whole page, saved with the S1 InkStore rules, stays aligned through zoom and relaunch | **PASS** | Stroke vs finger path: 0.22 pt. On screen vs model: 0.61 pt at fit, 0.35 at 2×, 0.48 at 4×, 0.61 after relaunch. The image frame stays at its box at 2× and 4× (0.23 / 0.09 pt). Files: `02.pkdrawing`, `02.ink.png` (2304×3072 = 768×1024 × 3), `02.ink.json` `{layer:"02", size, scale:3}`. |
| 3 | AI adds an element through a bridge message from the web panel | **PASS** | `canvas_add` from the panel inserts `text@(60,800,300,96)` and `svg@(440,820,200,120)`. Model, saved file and DOM box are all exact; the swatch is on screen within 0.26 pt. A malformed payload is rejected with `bad_payload` ("x must be a number") and nothing is added. |
| 4 | PC: a static web renderer draws the same `canvas.json` + assets + `ink.png` headlessly. Compared numerically and visually with the iPad screenshot. | **PASS** (bundled font) | Painted bboxes, iPad vs PC: image, SVG, snippet and every bundled-font text box ≤ 0.5 pt (that is 1 px at 2 px/pt). Ink bbox 0.5 pt; 100% of ink pixels are within 1 pt of the other side's ink. Global shift 0 px, and 1.6% of pixels differ by more than 64/255 (anti-aliasing). **The system-font box is off by 23.5 pt** and wraps into one extra line, so it overflows on the PC only. |
| 5 | Format awkwardness and the final format | done | See [Issues](#issues-and-format-awkwardness) and [Proposed format](#proposed-final-canvasjson-format) |

**Green run:** https://github.com/galthran-wq/learnhub/actions/runs/47265612494 (commit 54b126b; all three jobs green: UI tests, unsigned IPA, PC compare). The previous green run, https://github.com/galthran-wq/learnhub/actions/runs/47258800744, gave the same iPad numbers.

Artifacts:
- `ipad-screenshots`: the `s6-*.png` screenshots, `s6-*-dump.json`, `test*_…-measurements.json`, and `app-artifacts/s6-demo/`, the saved page as the app left it.
- `canvas-pc`: `pc/pc.png`, `pc/pc-measure.json` and `compare/{report.md, report.json, ipad-pc-diff.png}`. The diff image puts the iPad, the PC and the difference side by side.
- `learnhub-unsigned-ipa`: the installable app.

Environment:
- iPad: `macos-15` standard runner, Xcode 26.3, iPad Pro 13-inch (M5) simulator, iOS 26.2.
- PC: `ubuntu-latest` with Playwright Chromium (system Chrome 151 locally); pdf.js 6.5.438; KaTeX 0.19.1.

## What was built

| Path | What |
|---|---|
| `spikes/s6-canvas/canvasweb/` | **One renderer for both sides**, in plain JS with no build step. `canvas.js` lays out elements as absolutely positioned divs (1 CSS px = 1 pt; z = array order). `md.js` is a minimal Markdown renderer: paragraphs, lists, bold/italic/code, `$…$`/`$$…$$` via KaTeX. `canvas.css` holds the text style. `host.html` is the iPad web layer, `view.html` the PC viewer, `panel.html` the iPad "AI" panel. |
| `spikes/s6-canvas/fixture/s6-demo/` | The demo artifact: `artifact.yaml`, `02.canvas.json` and `assets/` (generated `fig1.png` with a teal frame, a hand-written `tree.svg` and `swatch.svg`). The snippet is drawn from the generated `book.pdf` (already in the app). |
| `spikes/s6-canvas/fetch_vendor.sh` | Downloads KaTeX into `canvasweb/vendor/`. It is not committed; CI runs it before building. |
| `spikes/s6-canvas/pc/render.mjs` | Headless PC render: a static server for the repo, `view.html` in Chromium at 2 px/pt, and a screenshot of the page plus `LHCanvas.measure()`. Snippets are rendered from the PDF with pdf.js. |
| `spikes/s6-canvas/compare.py` | iPad screenshot vs PC render, in page space at 2 px/pt. For each element it compares the painted-pixel bbox (ink excluded); for the ink it compares the magenta bbox, IoU and the share of pixels within 1 pt. It also writes a diff image. It gates at 1 pt. |
| `apps/ipad/learnhub/Canvas/CanvasViewController.swift` | Zooming `UIScrollView` → `pageView` (768×1024 pt) holding three layers: one non-interactive `WKWebView` (the renderer), a transparent `PKCanvasView` (content coords = page pt) and the selection overlay. Gesture recognizers on `pageView` (finger + trackpad only, never Pencil): drag on an element moves it, drag on a selected corner resizes it, a tap selects, a tap on a snippet reports its anchor. Elsewhere, one finger scrolls and two pinch. After a zoom, the web view is re-laid-out at k× (k ≤ 3) with CSS `scale(k)`, so text and math stay sharp. |
| `…/Canvas/CanvasDocument.swift` | Loads and saves `NN.canvas.json`, keeping elements as dictionaries so unknown keys survive. Positions snap to ¼ pt. `add()` validates AI elements. Writes one element per line. |
| `…/Canvas/CanvasSchemeHandler.swift` | `lh://app/…` (bundled renderer), `lh://artifact/…` (the artifact folder in Documents) and `lh://snippet/<source>/<page>?rect=x1,y1,x2,y2&scale=3`, a PDFKit render of that region. This is the iPad twin of a server snippet endpoint. |
| `…/Canvas/CanvasDebug.swift`, `learnhubUITests/S6CanvasTests.swift` | Test hooks (same `dbgCmd`/`dbgOut` protocol as S1) and four XCUITests |
| `Ink/InkStore.swift` | Gained `init(directory:layer:)`: canvas ink is written as `02.pkdrawing`/`02.ink.png`/`02.ink.json` next to `02.canvas.json`, under the same S1 rules. The `.pkdrawing` is written synchronously; the PNG is debounced and written in the background, and re-rendered on load if stale. |
| `ContentView.swift` | Third screen, reachable by **"Canvas spike →"** (shell), **Canvas** (ink screen toolbar) or the `-canvas` launch argument. The S1/S4 tests are unchanged and green. |
| `.github/workflows/ipad.yml` | Triggers on `spikes/s6-canvas/**` too and fetches KaTeX before XcodeGen. It exports `Documents/artifacts`, and a new `canvas-pc` job (ubuntu, free) renders and compares. |

**Why one web layer instead of a WKWebView per element:**
- **Parity.** The iPad and the PC run *the same* renderer, so there is one implementation of text, math and layout to keep in sync; that is why check 4 lands at ≤ 0.5 pt.
- **Cost.** One web content process and one layout pass, instead of N.
- **Z-order.** It is plain DOM order, and the ink sits above everything natively.
- **Trade-offs.**
  - Live drags go through `callAsyncJavaScript` (round trip p50 1.7–9.5 ms, p95 9.8–37 ms in the simulator). The native selection outline moves instantly, and the content can trail by a frame (device check, item 1).
  - The web view must be re-rasterised after zooms, with the k× trick.

## Results in detail

### 1. Render, move, resize, snippet (test1, about 77 s)
- Load: every DOM box equals its JSON box (max 0.00 pt), and the `LHText` and KaTeX fonts are loaded.
  - The snippet PNG is 1476×360 px = rect 492×120 pt at scale 3. The PDFKit region render takes 12–14 ms and 36.7 KB.
  - First render of the page: 1.4–2.1 s, which is a cold WKWebView plus KaTeX in the simulator.
- On screen (teal and green frames found in the screenshot): e2 0.36 pt, e3 0.27 pt.
- Move (finger drag of +40/+30 pt, starting at the image centre):
  - stored `[400,40]` → `[440,70]`, exactly;
  - the finger delta was 40.02 / 29.89 pt, and the ¼-pt snap removed the rest;
  - on screen 0.23 pt;
  - the file on disk matches.
  - The drag offset is measured from the touch-down point, not from where the pan was recognised, so there is no 10 pt slop jump.
- Resize (drag of the bottom-right handle by +60/+40, aspect locked, width leads): `300×200` → `360.25×240.25` (expected 360×240, so 0.25 pt off); on screen 0.50 pt.
- Snippet tap: `lastSnippetTap = {id: e4, anchor: {source: book, page: 3, rect: [60,12,552,132]}}`, a toast, and a `snippet_tapped` bridge event shown in the panel.
- Relaunch: all boxes identical, and on screen 0.23 / 0.50 pt.

### 2. Ink over elements (test2, about 90 s)
- Five strokes: an X across the Markdown/math box, a line across the image's left edge, and a small X on the image corner.
  - Path bounds vs the finger path: 0.22 pt.
  - `.pkdrawing` save: 2.2–3.0 ms.
  - PNG render (2304×3072, background) took **2.9–5.9 s** in the simulator. S1's 1836×2376 page took 0.1–0.2 s, so this is probably GPU contention with WebKit in the CPU-rendered simulator. It is off the main thread, but it widens the stale-PNG window; re-measure on device.
- Ink vs model on screen, for strokes fully visible: fit 0.61 pt, 2× 0.35, 4× 0.48, back to fit 0.61, after relaunch 0.61, relaunch + 2× 0.35.
- Elements at zoom: the image frame was at 0.23 pt at 2× and 0.09 pt at 4×, so ink and elements stay registered.
- The web layer re-lays-out at k = 1.97 (2×) and 3.00 (4×, capped).
- App memory (phys_footprint) stays flat at 62–69 MB at every zoom. **This excludes the WebKit content process**, which runs separately and was not measured.

### 3. AI adds (test3, about 32 s)
- The panel's "AI: add note" and "AI: add swatch" buttons send `canvas_add` (envelope `{id, type, payload}`, S4 bridge).
- Native validates the element, assigns an id (`e7`, `e8`), tags it `"by": "ai"`, appends it (top of the z-order), saves the JSON, and updates the web layer (`LHCanvas.update`, which reuses unchanged nodes). The reply then reaches the panel.
- Model = file = DOM = requested box, exactly; the swatch is on screen within 0.26 pt.
- "AI: bad element" (`x: "left"`) is rejected with `bad_payload` and nothing changes.

### 4. PC vs iPad (`canvas-pc` job; final state after tests 1–3)

| id | type | iPad vs PC, max edge (pt) | PC − iPad per edge L,T,R,B | text content height iPad / PC (pt) |
|---|---|---|---|---|
| e1 | text + math (bundled font) | 0.5 | −0.5, 0.5, 0.5, 0.0 | 97 / 97.16 |
| e2 | image | 0.5 | 0.5, 0, −0.5, 0 | |
| e3 | svg (resized) | 0.5 | 0, 0.5, 0, −0.5 | |
| e4 | snippet (PDFKit vs pdf.js) | 0.0 | 0, 0, 0, 0 | |
| e5 | text, **system font** (SF vs DejaVu Sans) | **23.5** | −8.5, −1, 17.5, 23.5 | **109.94 / 131.11** (5 vs 6 lines; overflows on PC only) |
| e6 | text, overflowing (bundled) | 0.5 | 0.5, 0, 0, −0.5 | 86 / 86 |
| e7 | text + math, added by AI | 0.5 | 0, 0, 0.5, 0 | 66 / 66 |
| e8 | svg added by AI | 0.5 | 0.5, 0.5, −0.5, −0.5 | |
| ink | `02.ink.png` stretched to the page vs live PencilKit | 0.5 bbox | IoU 0.93; 100% of pixels within 1 pt both ways | |

The 0.5 pt is one pixel at 2 px/pt, i.e. anti-aliasing. By eye (`ipad-pc-diff.png`), the residue is glyph edges only.

What it took to get bundled-font text from 3.5 pt to 0.5 pt (first run 47251626213):
- **WebKit rounds a fractional `line-height`** (16 px × 1.35 = 21.6 → 21), and Blink doesn't. That gave 2 pt of drift over 4 lines (93 vs 95.39). **Fix:** an integer line height (`16px/22px`).
- **Headless Chromium on Linux hints glyphs and rounds advances.** Runs came out 1.4% shorter than on the iPad (−3.5 pt on a 280 pt line). **Fix:** `--font-render-hinting=none`. A desktop browser that hints text the same way could drift about 1% horizontally. This was not tested on macOS or Windows browsers.

## Issues and format awkwardness
1. **Fonts (the big one).**
   - Platform fonts make the format non-portable: the same Markdown wraps into a different number of lines (23.5 pt here), so the box can overflow on one side only, and ink written next to text lands elsewhere on the PC.
   - **Fix:** text is typeset only with fonts that ship with the renderer.
     - The spike used KaTeX's own Latin face (OFL), which has a small glyph set.
     - The product should bundle a full open font family (e.g. Noto Serif/Sans + Noto Sans Mono), shared by flow pages.
   - The text style (font, 16/22 px, padding) is part of the format version: changing it re-wraps existing pages under their ink.
2. **SVG text uses platform fonts.**
   - SVG goes through `<img>`, which keeps AI-written SVG from running scripts or loading anything. The catch is that it can't use web fonts, so the tree labels render in Helvetica on the iPad and in a substitute on Linux (visible in the diff, < 1 pt here).
   - Advise the AI to convert SVG text to paths, or to keep labels in text elements.
3. **Text overflow.**
   - `h` is a clip box. Overflow is clipped and marked with a red bottom edge on both sides, and `measure()` reports it.
   - The AI can't know the rendered height in advance. Options:
     - (a) the iPad grows `h` to fit after an AI insert;
     - (b) allow `"h": "auto"` for text.
   - Both are safe only with the bundled font (issue 1).
4. **Ink is page-level, elements move.**
   - Moving or resizing an element leaves the ink that annotates it behind.
   - Editing a text box reflows text under fixed ink, the same problem 0017 avoids for flow pages.
   - Fine for v1, but note it as a known UX gap. Possible later fix: strokes can be "attached" to an element and move with it.
5. **Z-order = array order.**
   - Simple, AI-friendly ("append = on top") and diff-friendly (one element per line).
   - Reordering is a line move. No `z` field is needed.
6. **Units.**
   - pt, top-left origin, 1 CSS px = 1 pt: no conversion anywhere.
   - Free drags give fractional values. Snapping to ¼ pt keeps the JSON readable (`240.25`, never `240.2500000001`), and ¼ pt is below anything visible.
7. **Snippets.**
   - The region is in page display space (S2): PDFKit's `draw(with: .cropBox)` and pdf.js's viewport agree pixel-for-pixel here (0.0 pt).
   - The box should keep the anchor rect's aspect ratio. The renderer uses `object-fit: contain`, and resize locks the aspect for snippets, images and SVG.
   - Rendering needs the source PDF on both sides: on PC from the object store via pdf.js, for the AI via the server's PyMuPDF.
   - Not tested: rotated or cropped source pages. The code goes through display space, so S2's results should carry over.
8. **Bitmaps pixelate at zoom.** A 640 px image in a 320 pt box is only 2 px/pt, which is soft at 2× and blocky at 4×. Ask for ≥ 3× the box in pixels, or SVG.
9. **Web layer at zoom.**
   - Sharp text needs the k× re-layout after each pinch, and it's blurry *during* the pinch.
   - k is capped at 3, because WebKit tiles the whole k× view; its memory (separate process) wasn't measured, so check on device.
   - The ink layer is the plain S1 canvas: blurry at 3–4×, with the same open item as S1.
10. **Unknown keys and types.**
    - Elements are dictionaries, so unknown keys survive an iPad round trip.
    - Unknown `type`s render as a dashed placeholder and are not dropped.
    - Readers refuse `v` > 1.
11. **Simulator-only facts** (checked on the device instead):
    - Pencil vs finger arbitration: tests use finger drags with the canvas switched to `.anyInput`;
    - trackpad drags (`indirectPointer` is allowed but XCUITest can't produce it);
    - drag smoothness;
    - PNG render time;
    - WebKit memory.

## Proposed final `canvas.json` format
```json
{
  "size":{"h":1024,"unit":"pt","w":768},
  "v":1,
  "elements": [
    {"h":160,"id":"e1","md":"**Claim:** $a^2+b^2=c^2$","type":"text","w":330,"x":40,"y":40},
    {"alt":"damped sine","h":240,"id":"e2","src":"assets/fig1.png","type":"image","w":320,"x":440,"y":70},
    {"h":240.25,"id":"e3","src":"assets/tree.svg","type":"svg","w":360.25,"x":40,"y":240},
    {"anchor":{"page":143,"quote":{"exact":"…"},"rect":[72,300,540,420],"source":"src_sicp"},"h":80,"id":"e4","type":"snippet","w":328,"x":400,"y":330},
    {"by":"ai","h":96,"id":"e7","md":"**AI note:** …","type":"text","w":300,"x":60,"y":800}
  ]
}
```

**Coordinates and order**
- Page space is pt, top-left origin. `x, y, w, h` are multiples of ¼ pt.
- Default page size 768×1024. The size is per page, so landscape or A4-like pages are allowed.
- **z-order = array order** (last on top). The AI appends. Write one element per line, keys sorted, so every move or add is a one-line diff.

**Element types**
- **`text`**: `md` is the flow-page Markdown subset with `$…$` math.
  - Typeset with the bundled font at the renderer's fixed v1 style: 16/22 px, padding 6/8.
  - `h` clips, and overflow is flagged.
- **`image`, `svg`**: `src` is relative to the artifact folder (no `..`, no URLs). Drawn with `object-fit: contain`, and resized with the aspect locked.
  - SVG is shown as an image: no scripts, no external loads.
  - Optional `alt`.
- **`snippet`**: `anchor` = the spec 02 anchor (`source`, 1-based `page`, optional `quote`) plus `rect: [x1, y1, x2, y2]` in display page space.
  - `w/h` should match the rect's aspect.
  - Rendered from the source at view time; no cached bitmap in git.

**Metadata and compatibility**
- Optional `by: "ai" | "user"` on elements.
- Unknown keys are preserved; unknown types are shown as placeholders.

**Ink layer:** `NN.pkdrawing` + `NN.ink.png` (PencilKit, scale 3, light) + `NN.ink.json` = `{"v":1,"layer":"NN","size":{"w","h","unit":"pt"},"scale":3,"space":"canvas page (top-left origin)","strokes":N,"saved":…}`. These are the 0006 rules with `layer` in place of `page`.

**AI tool:**
- `canvas_add {type, x, y, w, h, md|src|anchor, id?}` → `{id, element}` or `bad_payload`.
- Also `canvas_get` → the page JSON.
- `canvas_move` and `canvas_delete` would follow the same shape (not built).

## Recommended doc changes (not edited here)
- **0017:** proposed → **accepted**.
  - Evidence: this file.
  - Consequences: add "text on canvas pages uses only bundled fonts and a fixed text style (part of `v`)" and "ink does not follow moved or edited elements (v1)".
  - The fallback (flow + ink-only pages) isn't needed.
- **spec/02 §Artifact:**
  - replace the canvas example with the format above (array order = z, ¼-pt snapping, `by`, `alt`, aspect-locked media, snippet `rect` aspect, unknown keys preserved);
  - add `02.ink.json` to the layout listing (it shows only `.pkdrawing` and `.ink.png`);
  - say the renderer is shared by iPad and PC and owns the text style.
- **spec/02 §Format rules:** "canvas pages are written one element per line".
- **spec/03 (or wherever the PC viewer lives):**
  - the PC canvas view uses the same renderer;
  - snippets are rendered from the source with pdf.js (PC) or PDFKit (iPad), or with PyMuPDF server-side for AI vision;
  - the PC renders with the bundled font. On Linux, unhinted text is needed for exact metrics; others drift about 1%.
- **0006:** add "canvas page layers use `NN.*` next to `NN.canvas.json`, with `layer` in the sidecar". Note the PNG render took seconds in the simulator for a 768×1024 page; re-measure on device.
- **spec/08 roadmap:** S6 ✅, plus follow-ups:
  - bundle a full open font family for text (flow + canvas);
  - text box auto-height after AI inserts;
  - optional stroke-to-element attachment;
  - a device check of drag smoothness and WebKit memory at zoom.
