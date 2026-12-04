# Spike S7: web reader + map in a browser

**Question ([08](../../docs/spec/08-roadmap.md) S7).** Does a Vite + React pdf.js reader produce glyph-geometry highlights that match S2, keep the iPad ink PNG aligned at 1×–4× while scrolling, and run a map with drag, submaps, anchor links and AI-added nodes, in Chromium and in WebKit with touch?

**Verdict: PASS.** The reader passes every check. The map passes on **Excalidraw** (MIT, the npm package, no fork). It needs four small wrappers of our own, all under 150 lines, all outside Excalidraw:
1. a normalized save format;
2. touch-sized link badges;
3. one-finger pan in pen mode;
4. a math editor.

Two things can only be judged on an iPad:
- freehand latency and feel against PencilKit;
- one-finger pan feel.

They are in the [device checklist](#device-checklist-s7-on-ipad).

Green CI run: **https://github.com/galthran-wq/learnhub/actions/runs/47346073574** (`.github/workflows/web.yml` on `ubuntu-latest`: Chromium, desktop WebKit, and WebKit at iPad size with touch).
- Screenshots and JSON numbers are in the artifacts `s7-chromium`, `s7-webkit` and `s7-webkit-ipad` (`out/screens`, `out/*.json`, `out/diff/*.diff`).
- Numbers below are from that run unless marked "local".

Stack:
- Vite 8, React 19, TypeScript, pdf.js (`pdfjs-dist`) 6.5.438 (same as S2);
- `@excalidraw/excalidraw` 0.18.1;
- MathJax 3.2.2 (`mathjax-full`, Apache-2.0; SVG output);
- Playwright 1.65.2.

## Results per check

| # | Check | Verdict | Numbers |
|---|---|---|---|
| A1 | Continuous-scroll reader, virtualized, 300+ pages, zoom 1×–4×, text layer | **PASS** | 320-page book. Open to first page painted: 102 ms (Chromium), 811 ms (WebKit). Jumps to p.100/200/300/320: 90–146 ms (Chromium), 813–1,035 ms (WebKit). At most **5 page elements** in the DOM at any time, including 30 wheel scrolls and zoom 1→2→3→4→1. Zoom keeps the reading position (p.264 at every zoom level). Each page bitmap is capped at 8 Mpx (32 MB), so 4× on Letter at DPR 2 renders at about 0.6 of device resolution; offscreen and unmounted bitmaps are freed at once. A 16.7 Mpx cap stalled CI WebKit (DPR 2, 4×). On iOS, tiling or a sharper cap must respect Safari's total canvas memory limit. |
| A2 | Selection → `{exact, prefix, suffix, page}` → S3 normalizer (TS port) → glyph rects; matches S2; persists and reloads | **PASS** | 183 S2 quotes on 53 pages, 5 books + the synthetic PDF. The resolver accepts 177; the other 6 are refused (`ambiguous` or `not_found`), never misplaced. Accepted quotes against **S2 pdf.js-in-Node rects: 175/177 within 1 pt** (p95 0.000 pt), and the same in WebKit. Against **S2 PDFKit rects: 166/173 within 1 pt, 171/173 within 2 pt**. The 63 synthetic quotes (rotation, CropBox, negative MediaBox origin, ligatures, hyphens, two columns) are all within 1 pt. Selections made both by DOM range and by real mouse drag write `annotations/synthetic.jsonl`, reload in place (x within 1 pt) and survive a page reload. |
| A3 | `navigate(page, quote?)`, `highlight(quote)` via `{id,type,payload}` with a back stack | **PASS** | `navigate` across sources (synthetic ↔ 320-page book). A wrong page hint gives `corrected` (p.10 → p.12). An AI highlight is persisted with `author: "ai"`. A made-up quote gives `not_found`. A short quote with several matches gives `ambiguous`; prefix/suffix break the tie. `back` ×3 returns 12 → 250 → synthetic p.1. An unknown type returns `{ok:false, error:{code:"unknown_type"}}`. |
| A4 | Ink `.ink.png` + `.ink.json` stretched to the page box, aligned at 1×/2×/4× and after scrolling; clicks pass through | **PASS** | 1,217 marker dots located on 5 pages: plain, rotate90, rotate90 + CropBox + negative origin, odd size, and the 320-page book. Each page was measured at 1×, 2× and 4×, before and after scrolling by 137·z px down and 211 px sideways. **Max error 0.56 pt** at 1×, 0.31 pt at 2× and 0.10 pt at 4× (Chromium). WebKit: 0.19 / 0.09 / 0.03 pt. The image box equals the page box exactly (0.000 pt), and the page size equals `.ink.json` w/h. `elementFromPoint` under a word on an inked page returns the text-layer `SPAN`. A mouse drag selection across the ink works. |
| B5 | Map library with a permissive licence, not tldraw | **Excalidraw** (MIT) | See [Library choice](#library-choice). |
| B6 | Render `maps/*`, drag saves with clean diffs, submaps with breadcrumb | **PASS** (with our normalizer) | Moving one node rewrites **2 lines** (the node and its bound label; each arrow bound to a moved node adds one more line), against 10 lines with Excalidraw's own `serializeAsJSON`. Adding one text adds **1 line** (+1 comma), against 37 lines. File size is 9.3 KB in 20 lines, against 20.6 KB in 687 lines. Reload keeps positions to 0.01 px, and a re-save is byte-identical. A submap link drills in, the breadcrumb returns, and an anchor link inside the submap still works. |
| B7 | Clicking a node's anchor link drives the reader side by side and highlights the quote | **PASS** | Both Excalidraw's own link icon (`onLinkOpen`, default prevented, no new window) and our badge open the reader at the page with an orange focus highlight. The rotated page 6, a two-line quote on page 1 and a hyphenated quote on page 12 were tested. The reader's `back` returns to the previous spot. |
| B8 | AI `map_add` without overlaps; existing elements unmoved; 50 adds onto 150 nodes | **PASS** | **0 overlaps, 0 moved** of 150 existing nodes. Adds used `near`, `edge_from` + `edge_label`, anchor links and math nodes. 38 ms per add (p50, Chromium) and 244 ms (WebKit), including the save. 25 existing lines change, because an arrow added from an existing node appends to that node's `boundElements`. Positions do not change. |
| B9 | Touch in WebKit at iPad size: pan, pinch, node drag | **PASS** | iPad Pro 11 landscape, `hasTouch`. Pointer events are synthetic (see [Method](#method)). One-finger node drag moved the node 90/45 px for a 90/45 px drag. A pinch from 80 to 240 px gave zoom ×3.00. A two-finger pan of 100/60 px moved the view 100/60 px. A link badge `tap()` opens the reader in the split view. |
| X1 | Excalidraw links to content without a fork | **PASS** | `customData.lh = {anchor\|map\|artifact}` plus a derived `link: "lh:anchor/<source>/p<page>"`, so the icon shows. `onLinkOpen` handles it, and `generateLinkForSelection` produces `…/?map=<name>&element=<id>`: "Copy link to object" returned `?map=overview&element=n_art`, and opening it selects and scrolls to that element. **Visibility is weak:** the native link icon is 14 px and is hidden while the element is selected, so we draw our own 24 px badges (`p.6`, `→ map`) over linked elements. |
| X2 | Storage and diff noise | **PASS with normalization** | See B6 and [Map format](#proposed-map-format-spec-02). Excalidraw tolerates dropping `version`, `versionNonce` and `updated` (`restore()` fills them in). |
| X3 | `convertToExcalidrawElements` for AI adds | **PASS, with gaps** | Rectangles with labels, arrows with labels and text work. The skeleton API has **no `embeddable` type** (we build a rectangle and retype it). An arrow can only bind by `start/end.id` to elements in the same call, so we bind arrows to existing elements ourselves. Text from a skeleton is measured before the board fonts load, so we re-measure after `document.fonts.ready` (`restoreElements(…, {refreshDimensions: true})`). |
| X4 | Pen and touch on iPad: pen mode, freehand, text | **PASS in emulation**; feel needs a device | The first pen event turns on Excalidraw's `penMode`, so the pen draws freehand. **A single finger with a drawing tool does nothing in Excalidraw** (no draw, no pan). We added one-finger pan in pen mode (about 30 lines, MapView), measured 120/50 px for a 120/50 px drag. Text tool + tap + hardware-keyboard typing works. Long-press on a math element opens the TeX editor. |
| X4b | Freehand input → painted pixel (headless) | Chromium: **33 ms p50 / 34 ms p95 at DPR 1, 34 / 40 ms at DPR 2** (2 frames at 60 Hz). Headless WebKit (Linux CI, software rendering): 41 / 119 ms at DPR 1, 131 / 290 ms at DPR 2. | A pen `pointermove`, then the test waits for the frame in which the stroke reaches within 4 CSS px of the new point. Both engines ran at a 16 ms frame interval. The WebKit numbers come from CPU rasterization of full-size canvases in CI, so they say nothing about iPad Safari or WKWebView (GPU canvas, 120 Hz ProMotion). Only the device can settle it; see the [device checklist](#device-checklist-s7-on-ipad). |
| X5 | Bundle size and load time in a WKWebView-sized viewport; math | **PASS** | Production build, iPad Pro 11 landscape viewport, cold cache, median of 3 (`scripts/measure-load.mjs`). JS+CSS actually loaded (gzip): reader alone 632 KB (of which the pdf.js worker is 379 KB), map alone 1.28 MB, both 1.66 MB. Excalidraw fonts loaded: 86 KB (self-hosted, no CDN). **Map ready: 625 ms Chromium, 843 ms WebKit. Reader + map: 693 ms Chromium, 1.09 s WebKit.** (Dev server, unbundled: 3.3 s map, 2.1 s split in WebKit iPad.) Excalidraw lazily emits about 90 more chunks (Mermaid, KaTeX, TTD) that the map never loads. Excalidraw does not render math itself; see M below. |
| M | Math without a fork: A = image + source editor, B = live embeddable | **PASS; recommend A** | See [Math](#math-a-vs-b). |

## Library choice

| | **Excalidraw** 0.18.1 (MIT) | **React Flow** (`@xyflow/react` 13.0.3, MIT) | tldraw |
|---|---|---|---|
| Freehand, free text, shapes | Built in (perfect-freehand), with pen mode, palm rejection and the eraser | Not built in: we would write a freehand layer on `perfect-freehand` (MIT) ourselves. We must not reuse the React Flow Pro freehand example (licence). | Excluded (licence) |
| Nodes + edges + links | Shapes + bound arrows; links through `customData` + `onLinkOpen` | First-class: nodes are React components, so links and badges are trivial | |
| Touch / iPad | Pinch, two-finger pan, pen mode tested; one-finger pan in pen mode added by us | Pinch, pan and drag via d3-zoom/d3-drag; no pen mode | |
| Math | Only as an image or an embeddable (ours, below) | Any React (MathJax/KaTeX) inside a node | |
| Diffs | Noisy by default (`version`, `versionNonce`, `updated`, pretty-printed); clean with our normalizer | Our own format, clean by construction | |
| Size (gzip) | About 1.0 MB extra JS + CSS on first map load (Excalidraw + MathJax; 1.28 MB with React, pdf.js and the app) | About 110 KB extra (157 KB with React + perfect-freehand, measured with esbuild) | |

**Recommendation: Excalidraw for the map.** It gives freehand, free text and diagrams on both iPad and PC without us building a drawing tool, which is what the user asked for. All required integrations work through public props (`onLinkOpen`, `generateLinkForSelection`, `renderEmbeddable`, `validateEmbeddable`, `customData`, `convertToExcalidrawElements`, `restoreElements`) and small wrappers: no fork. The costs:
- about 1.0 MB gzip of JS and CSS for the map chunk (Excalidraw + MathJax);
- a save normalizer;
- our own link badges and one-finger pan.

React Flow remains the better fit if the map becomes a pure node graph with rich React nodes; it would need our own freehand layer. Excalidraw's main risk is the iPad freehand feel against PencilKit, which the device checklist covers.

## Math: A vs B

- **A (recommended): image element + source editor.**
  - The TeX (mixed text with `$…$`, several lines) lives in `customData: {kind: "math", tex}`.
  - The image is a MathJax SVG with inline glyph paths (`fontCache: "none"`, no web fonts).
  - Double-click, Enter on the selected element, or a long press opens our editor with the TeX prefilled and a live preview. Apply swaps the image in place: same x/y, the user's scale kept.
- **B: embeddable rendered by `renderEmbeddable`.**
  - Our React component draws the same SVG live as DOM.
  - The element is an `embeddable` with `link: "lh:math"`, accepted by `validateEmbeddable`, and the TeX in `customData`.

| | A image + editor | B embeddable |
|---|---|---|
| Edit | Editor on double-click / Enter / long-press (tested in Chromium, WebKit and iPad touch), live preview | Same editor; the embed is inert until Excalidraw "activates" it (click-to-interact overlay), so in-place typing needs an extra tap |
| Zoom sharpness (share of fully dark ink pixels, 1× → 4×) | 0.32 → 0.78 Chromium, 0.46 → 0.82 WebKit: re-rasterized sharp (`math-A-image-zoom4.png`) | 0.29 → 0.73 Chromium, 0.53 → 0.85 WebKit: sharp (DOM, CSS scale) |
| Export (`exportToSvg` / PNG) | **Included** | **Missing**: the exported SVG has no math for the embeddable (Excalidraw exports embeddables as a placeholder) |
| AI read/write | `tex` in `customData`; `map_add({tex})` creates it | Same; `map_add({tex, as: "embed"})` |
| Diff | One line with the TeX; no image data (561 bytes per element) | One line with the TeX |
| Round trip | Image re-rendered from `tex` on load (file id = hash of the TeX) | Re-rendered from `tex` |

**Recommend A.** It exports, it behaves like any other image (select, scale, rotate, crop guard), and with our editor it is as editable as B. B's only advantage is live DOM, which A matches at zoom anyway. A is also what a PNG export, AI vision and the iPad thumbnail will see.

**Assets out of the JSON:**
- Excalidraw's default stores each image as a base64 `dataURL` in `files` inside the scene. A single math SVG is 2–10 KB of base64 per formula, re-encoded on every edit.
- We store **no `files` at all**: math is re-rendered from `tex`, and other images would go to `maps/assets/<fileId>.<ext>` (proposed; not exercised here).
- `exportSvg` of the demo map is 35 KB because export embeds the images. That is fine for exports, but not for the stored file.

## Proposed map format (spec 02)

Replace the React-Flow-style `{nodes, edges}` with an Excalidraw scene, normalized on save:

```
{"appState":{"gridSize":null,"viewBackgroundColor":"#ffffff"},"lh":{"title":"Overview","v":1},"source":"learnhub","type":"excalidraw","version":2,
 "elements": [
 {"angle":0,…,"customData":{"lh":{"anchor":{"page":6,"quote":{"exact":"…"},"source":"src_sicp"}}},…,"id":"n_rot","link":"lh:anchor/src_sicp/p6",…,"type":"rectangle","width":200,"x":300,"y":0},
 {"…":"…","customData":{"kind":"math","tex":"Euler: $e^{i\\pi}+1=0$"},"fileId":"math-61745c…","type":"image",…},
 …
 ]}
```

- **File:** `maps/<name>.excalidraw`. Excalidraw's own app can open it, but files saved by Excalidraw itself must be re-normalized by us.
- **One element per line, keys sorted,** numbers rounded to 0.01. Deleted elements are dropped.
- `version`, `versionNonce` and `updated` are dropped.
- `boundElements: []` is written as `null`, so a reload + save is byte-identical.
- **Links:** `customData.lh` is one of `{anchor: {source, page, quote}}`, `{map: "<name>"}` or `{artifact: "<id>", page?}`. Extra links go in `customData.links: [...]`; Excalidraw shows one link per element. `link` is derived from it (`lh:…`) only so that Excalidraw shows its icon. Element deep links are `…?map=<name>&element=<id>`.
- **Math:** an `image` element with `customData: {kind: "math", tex}`. Its `fileId` is a hash of the TeX, and the image is re-rendered on load.
- **AI-written elements** carry `customData.by: "ai"`.
- **No `files`:** other images go to `maps/assets/<fileId>.<ext>`.
- **Version:** `lh.v` (ours); `version: 2` is Excalidraw's.
- **The AI writes skeletons, not raw elements.** `map_add` goes through the client (`convertToExcalidrawElements` + placement), because text size can only be measured in a browser. If the server must write a map without a client, it writes a skeleton (`{"type": "excalidraw-skeleton", "elements": [...]}`), and the first client to open it converts it and saves it normalized. That path is what the fixtures use.

## Issues found

1. **Text-layer DOM rects are not used**, as S2 recommended. Highlights come from replaying the operator list in the browser (`src/lib/glyphs.ts`, ported from S2's `extract.mjs`). This costs one `getOperatorList()` per page that has a highlight. Font ascent and descent need `fontExtraProperties: true`.
2. **The normalizer needed two additions for the reader:**
   - The matched span is widened over the quote's own leading and trailing punctuation, whitespace-insensitively. Without it, `…computing 6!.` loses the `!.`, and `>>> print(cat)` fails the strict key.
   - prefix/suffix break ties between several matches (as in S4).
3. **Refusals, by design:**
   - A quote cut mid-word fails the word-boundary rule (openstax q096).
   - Words or phrases that repeat on the page without prefix/suffix give `ambiguous`. Examples: `Infinite Sets` (also in the running head), `representations`, `>>> fruit[3:]`.
   - S2's first-occurrence `indexOf` would have highlighted these.
4. **Two TOC dot-leader quotes** (thinkpython q024/q026, `… . . . . .`) end 22 pt (3 dots) short of S2. S3's `clean_quote` reads a trailing `. . .` as an excerpt ellipsis and drops it, as designed. Only dot leaders are affected.
5. **The ink JSON format differs:**
   - S1 writes `{"v":1,"page":N,"size":{"w","h","unit":"pt"},"scale":3}`; spec 02 says `{w, h, scale}`.
   - The PC reader only needs w/h to sanity-check against the page box; it always stretches the image to the box.
6. **The virtual scroller needs every page size before layout.**
   - Calling `getPage()` for each page is fast in Chromium (125 ms for 320 pages).
   - In CI WebKit it is very slow on 1,000-page books: the S2-rects test timed out at 10 minutes.
   - The fix: `source.json` now carries `sizes: [[w, h], …]` (display pt, written on upload). The reader uses it and falls back to `getPage()` only when it is missing. Locally, the WebKit rect test dropped from about 2 minutes to 45 s.
   - **Spec 02:** add `sizes` to `source.json`.
7. **PDFs are fetched whole** (no range requests in the fake server): 1.8 MB for the 320-page book. Production should serve ranges from the object store.
8. **Excalidraw link affordance.** The native icon is 14 px, sits outside the shape's top-right corner, and is hidden while the shape is selected. On touch, we rely on our badges.
9. **Pen mode:** a finger with a drawing tool does nothing in Excalidraw. We pan instead. iPad users will expect PencilKit behaviour (finger scrolls, Pencil draws).
10. **Excalidraw hint text conflicts.** Excalidraw's "Double click the image or press Enter to crop" hint still shows for math images, although our handler opens the TeX editor instead.
11. **Excalidraw default font CDN.** Excalidraw loads fonts from a CDN by default. We self-host via `window.EXCALIDRAW_ASSET_PATH`, served from `node_modules`; nothing is copied into the repo.
12. **Test harness only:**
    - Synthetic `PointerEvent`s make `setPointerCapture` throw (there is no active pointer). The tests patch it to a no-op on failure.
    - Excalidraw batches `pointermove` per animation frame, so gestures wait 2–4 frames before lifting.
    - Playwright has no multi-touch API, so pinch and pan are synthetic pointer events, not trusted touches.
13. **CI WebKit occasionally freezes a tab** after many renders (software rendering): a `page.evaluate` never returns. The S2-rect test now uses a fresh tab per book and retries a stalled quote in a new tab. CI allows 2 retries.
14. **Back stack race, fixed:** a jump that arrived right after a source switch recorded its back position with the previous source's layout (stale React state). Positions are now computed from refs. This surfaced as one flaky WebKit run.
15. **map_add placement** keeps edges short only when there is free space near the anchor. On the dense 150-node grid, many new nodes land at the edge of the cluster with long arrows crossing other nodes. Arrows are not obstacles. Edge-aware placement or "make room" (moving AI nodes only) is a later improvement.

## Method

- **Rect check (`tests/reader.spec.ts`):**
  - `tests/fixtures/s2-expected.json` holds S2's pdf.js-Node rects (`spikes/s2-pdf-parity/out/pdfjs`) and PDFKit rects (artifact of run 47164520649) for all 183 quotes, built by `scripts/make-s2-expected.mjs`.
  - The browser resolves each quote with the TS normalizer and glyph geometry.
  - Lines are paired by vertical overlap, after merging PDFKit's same-line segments (S2 mismatch 3). The metric is the max |Δx| of the left and right edges.
- **Ink check:**
  - `scripts/make-fixtures.mjs` writes `.ink.png` at scale 3 with red 5 pt dots every 72 pt, and their page coordinates in `.ink.json`.
  - The test screenshots the reader viewport at DPR 2 and finds each dot's red-weighted centroid.
  - The error is the distance to `page box origin + (x, y)·zoom`, divided by zoom·DPR (pt).
- **Map diff:** `git diff --no-index --numstat` between saves (normalized vs `serializeAsJSON`), after a real mouse drag and after adding a text with the text tool. The diffs are in `out/diff/*.diff`.
- **Touch:** WebKit with `hasTouch` at iPad Pro 11 landscape size. Pinch, pan and pen use synthetic `PointerEvent`s (`pointerType: "touch"` / `"pen"`); taps use Playwright's touchscreen.
- **Load:** `scripts/measure-load.mjs` serves `vite preview` (production build), loads each case 3 times in a fresh iPad-sized context, and times navigation until "map ready" (fonts loaded, text measured) and/or "first page canvas painted".
- **Locally:** Chromium natively. WebKit ran in `mcr.microsoft.com/playwright:v1.65.2-noble`, because this Linux host lacks the WebKit system libraries.

## Device checklist (S7 on iPad)

Run on an iPad with Apple Pencil, in Safari and later in the WKWebView shell. Open `/?map=overview&source=synthetic`, and a copy of the same board in the native PencilKit canvas (S1/S6 build) for comparison.

1. **Freehand latency and feel vs PencilKit.**
   - Write the same word five times on the Excalidraw map (pen tool, pen mode on) and five times on a PencilKit page. Rate the latency and stroke smoothing; film both at 240 fps if possible.
   - Note: how far the stroke tip lags behind the Pencil tip; whether fast strokes drop points; how the stroke ends at lift-off.
   - Pass if the Excalidraw lag is at most about one frame more than PencilKit and the strokes look clean.
2. **Palm rejection:** rest your palm on the screen while writing. Pass if there are no stray strokes and no unwanted pans.
3. **Finger vs Pencil:** with the pen tool active, one finger pans (our addition), two fingers pinch-zoom, and the Pencil always draws.
4. **Pencil double-tap / squeeze** (no Excalidraw support expected). Note what happens.
5. **Long-press** a math element: the TeX editor opens. Edit, Apply, then zoom in to 4×: the math stays sharp.
6. **Link badges:** tap `p.6` and the reader opens page 6 with the highlight. Tap `→ map` to drill into the submap, then use the breadcrumb.
7. **Typing:** text tool, tap, and type with both the on-screen and a hardware keyboard. Check that the on-screen keyboard does not cover the text being edited.
8. **Load:** time from a cold open to a usable map on the device (CI WebKit: 0.84 s map, 1.09 s with the reader).

## Recommended doc changes

- **0004 (web UI):**
  - Replace "React Flow for the map" with "**Excalidraw** (`@excalidraw/excalidraw`, MIT, unforked) for the map", and add MathJax 3 (SVG output) for math on the map.
  - Add: "pdf.js highlight rects come from operator-list glyph geometry (S2/S7), not text-layer DOM rects; the text layer is for selection only."
  - Add: "self-host the Excalidraw fonts (`EXCALIDRAW_ASSET_PATH`)."
- **02 §Map:** replace the format with the one in [Proposed map format](#proposed-map-format-spec-02), and add the rule "the AI adds map elements through `map_add` (client-side skeleton conversion and placement); existing elements never move".
- **02 §Layout (`source.json`):** add `sizes: [[w, h], …]`, the display page size per page in pt, written on upload, so readers can lay out a 1,000-page book without opening every page.
- **02 §Ink:** make `.ink.json` match what S1 writes (`{"v":1,"page","size":{"w","h","unit":"pt"},"scale"}`), or change S1 to `{w, h, scale}`. The PC reader stretches the PNG to the page box and only sanity-checks w/h.
- **02 §Format rules:** add "Excalidraw scenes are normalized on save (sorted keys, one element per line, no `version`/`versionNonce`/`updated`, no inline `files`)".
- **03 §PC:** add these facts:
  - glyph geometry via the operator list (`fontExtraProperties: true`);
  - the S3 normalizer port with punctuation widening and prefix/suffix tie-break;
  - the virtualized scroller takes page sizes from `source.json` (`sizes`, new in 02) rather than fetching every page.

  Add "Map: link badges (touch-sized) on linked elements; pen mode: Pencil draws, one finger pans, two fingers pinch". Check "AI highlights visually distinct" (dashed outline, `author: "ai"`).
- **0005:** note that readers also widen a match over the quote's own outer punctuation, and that prefix/suffix break ties on the page (S4 and S7).
- **08 roadmap:** mark S7 done (PASS) and link this file. Add the device checklist above to the iPad device-test list.
- **09 open questions:**
  - Excalidraw freehand vs PencilKit feel (device);
  - whether map ink should ever be PencilKit (native canvas over the web map) if the device test fails;
  - Excalidraw's bundle weight on old iPads;
  - placement that avoids arrows crossing nodes.
