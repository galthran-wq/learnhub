# Spike S2: PDFKit vs pdf.js geometry and quote parity

**Question.** learnhub has two readers of the same PDF: native PDFKit on iPad and pdf.js in the PC browser. Annotations are anchored by quote. iPad ink is shown on the PC as a PencilKit PNG laid over the page. Do the two engines agree well enough that highlights and ink line up?

**Verdict: PASS (with conditions).**
- (a) Page boxes match on all 53 pages.
- (b) When both engines find the quote, the highlight x-edges agree within 0.1 pt on 96% of quotes and within 2 pt on all but one.
- (c) An overlay drawn in page coordinates lands on the same pixel in both renderings.

The conditions are three engine quirks that no coordinate transform fixes; see [Mismatches](#mismatches):
- PDFKit's line boxes are taller in some cases.
- PDFKit's text order and spacing differ on some pages.
- One PDFKit selection was wrong.

CI run used for the numbers: https://github.com/galthran-wq/learnhub/actions/runs/47164520649. It ran on macOS 15.8.2, Xcode 16.4 and Swift 6.1.2, a `macos-15` standard runner. The pdf.js side is `pdfjs-dist` 6.5.438 (legacy build) on Node 22 / Linux.

## Method

| Step | File | Notes |
|---|---|---|
| Synthetic edge-case PDF | `make_synthetic.py` → `synthetic/synthetic.pdf` (13 pages, committed) | Raw `/MediaBox`, `/CropBox` and `/Rotate` values are written after layout, and content is shifted with `cm` to follow the MediaBox origin. See the page list below. |
| Sample selection | `select_samples.py` → `samples.json` | 8 text-rich pages per book (spread from 8% to 92% of the book) + all 13 synthetic pages = 53 pages and 183 quotes. Quotes come from PyMuPDF text (the server's canonical text, 0005), are stored normalized and are unique on their page. Categories: sentence (crosses a line break) 50, line 41, ligature 36, hyphen (word broken across lines) 20, math 18, word 17, two-column 1 (+ the two-column synthetic page). Quotes containing private-use or U+FFFD characters are excluded, because an AI could never quote them. |
| Normalization (shared) | `norm.py`, `pdfjs/norm.mjs`, `pdfkit/Sources/S2Parity/Norm.swift` | Applied per code point, keeping a map back to source UTF-16 offsets. Steps: NFKC; fold typographic quotes, dashes and minus to ASCII; drop soft hyphen and zero-width characters; rejoin `letter-⏎lowercase`; collapse whitespace. Matching tries level `collapsed` first, then `nospace` (all spaces dropped). |
| pdf.js engine | `pdfjs/extract.mjs` | Collects page boxes, rotation, viewport and `getTextContent()`. Rects are computed two ways (below). It renders each page at 2× with `@napi-rs/canvas` and writes an overlay with the rects and a grid of crosses every 72 pt. |
| PDFKit engine | `pdfkit/` (Swift package, `swift run` on macOS CI) | Collects `bounds(for:)` for all 5 boxes, `rotation` and `page.string`. Quote rects come from `page.selection(for: NSRange)` → `selectionsByLine()` → `bounds(for:)`. It also runs PDFKit's own `findString` on a one-page copy of the page and records `characterBounds(at:)`. It renders with `PDFPage.draw(with: .cropBox, to:)` at 2× and writes a **PencilKit ink PNG** (`PKDrawing.image(from:scale:)`) containing underline strokes under each quote, a grid of crosses and an "F" orientation marker. |
| CI | `.github/workflows/s2-parity.yml` | Downloads the books by URL and caches them, builds and runs the tool, and uploads `s2-pdfkit` (JSON + PNGs). |
| Compare | `compare.py` → `out/compare/report.md` (copy in `results/report.md`, images in `results/img/`) | Compares page boxes. Computes per-quote edge deltas after pairing lines, with the segments on one visual line merged. Measures render registration by phase correlation of the two page renders, locates the PencilKit strokes in the ink PNG, and diffs the text. |

The pdf.js rect methods:
- **glyph**: replays the operator list with the same text-state math as pdf.js' `CanvasGraphics.showText` (CTM, text matrix, char/word spacing, horizontal scale, rise, font matrix, TJ offsets). This gives an exact box per glyph. The glyph is aligned to the `textContent` string, which matched 100% of characters on every page. Ligature glyphs are split evenly among their characters.
- **textlayer**: emulates the stock pdf.js `TextLayer` + DOM `Range`. Each item's box comes from its transform, and the position of a character inside an item is interpolated with the fallback font's `measureText`, scaled to the item width. This is what a naive web reader would show.

**Assumption:** PDFKit on macOS uses the same engine as PDFKit on iPadOS (both are Apple's CoreGraphics PDF stack and share the `PDFKit` API). This spike did not run on iPadOS. S1/S4 should spot-check one rotated page and one cropped page on the device by comparing `selectionsByLine` rects with this tool's JSON.

To reproduce:
```
.venv/bin/python -I make_synthetic.py && .venv/bin/python -I select_samples.py
(cd pdfjs && npm ci && node extract.mjs --samples ../samples.json --books ../../../.data/books --out ../out/pdfjs)
gh run download <run-id> -n s2-pdfkit -D artifacts/pdfkit
.venv/bin/python -I compare.py
```

## Results

Each row is a book or a synthetic page. All deltas are in pt in the canonical display space defined below.
- **x** is the max left/right edge delta per paired line.
- **y** is the max top/bottom delta.
- **render shift** is the phase-correlation offset between the PDFKit and pdf.js renders, in px at 2×.
- **ink** is the max offset of the located PencilKit underline from where it was drawn.

| case | box match | quotes found PDFKit/pdf.js | glyph x p50/p95/max | glyph y p50/p95/max | textlayer x p95/max | render shift px | ink offset max pt |
|---|---|---|---|---|---|---|---|
| sicp (419.53×558.43 pt) | yes | 24/24 of 24 | 0.00 / 0.00 / 0.00 | 0.00 / 0.00 / 0.00 | 1.88 / 4.65 | 0 (5 pages −1, see note) | 0.18 |
| thinkpython | yes | 24/24 of 24 | 0.00 / 0.00 / 0.00 | 0.41 / 3.59 / 3.59 | 2.39 / 3.06 | 0 | 0.18 |
| mcs | yes | 24/24 of 24 | 0.00 / 0.00 / **37.50** | 0.00 / 8.05 / 8.13 | 3.20 / 37.50 | 0 | 0.17 |
| attention | yes | 23/24 of 24 | 0.00 / 0.00 / 0.00 | 0.00 / 0.78 / 0.92 | 2.48 / 2.53 | 0 | 0.17 |
| openstax-calc1 | yes | 21/24 of 24 | 0.00 / 1.56 / 1.97 | 0.00 / 5.04 / 9.39 | 10.66 / 45.59 | 0 | 0.18 |
| synthetic plain-letter | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 0.88 | 0 | 0.17 |
| synthetic cropbox-inset (CropBox 72 90 540 720) | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.78 | 0 | 0.13 |
| synthetic mediabox-neg-origin (−100 −200 512 592) | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.42 | 0 | 0.17 |
| synthetic landscape 792×612 | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.36 | 0 | 0.17 |
| synthetic odd-size 333.33×500.5 | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.30 | 0 | 0.17* |
| synthetic rotate90 | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 3.28 | 0 | 0.17 |
| synthetic rotate180 | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 0.88 | 0 | 0.17 |
| synthetic rotate270 | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 3.30 | 0 | 0.17 |
| synthetic rotate90 + CropBox + neg-origin MediaBox | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.07 | 0 | 0.17 |
| synthetic rotate270 + landscape + CropBox | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.51 | 0 | 0.09 |
| synthetic CropBox exceeds MediaBox | yes (both clip to MediaBox) | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 2.07 | 0 | 0.07 |
| synthetic ligatures + hyphens + math | yes | 5/5 | 0 / 0 / 0 | 0 / 0 / 0 | 3.27 | 0 | 0.16 |
| synthetic two-column justified | yes | 3/3 | 0 / 0 / 0 | 0 / 0 / 0 | 3.55 | 0 | 0.02 |

Over all 179 quotes found by both engines, with pdf.js **glyph** rects against PDFKit:
- **x within 0.1 pt: 96.1%; within 1 pt: 96.6%; within 2 pt: 99.4%.** The one remaining quote is the PDFKit selection bug below.
- **y within 1 pt: 92%.**
- The stock **textlayer** emulation is within 1 pt on only 62.6% of quotes, with p95 3.3 pt.

Notes on the table:
- \* The odd-size row's raw metric is 8.8 pt. On this narrow page a grid cross touches the end of an underline. A visual check shows the stroke in place (vertical offset 0.10 pt).
- Ink: 157 non-overlapping underline strokes were located. The max centre-line offset is **0.18 pt**, and the "F" marker was top-left on every page, so there is no flip. The ink PNG pixel size equals the display size × scale.
- sicp render shift: the page is 558.43 pt tall, which is 1116.86 px at 2×. Both bitmaps are 1117 px. CoreGraphics anchors the page at the bottom and pdf.js at the top, so the renders differ by 0.14 px (0.07 pt). This comes from rounding the bitmap size, not from either engine.
- `PDFPage.transform(for: .cropBox)` + y-flip agreed with the manual formula below to 0.000 pt on every page.

Look at `results/img/page-synthetic-p0009-ink-over-pdfjs.png` (Rotate 270 + CropBox): the PencilKit PNG sits on the pdf.js render with every underline under its quote.

## Mismatches

| # | Mismatch | Where | Fixable by a transform? | Fix |
|---|---|---|---|---|
| 1 | **Rotation, CropBox offset, negative MediaBox origin, CropBox larger than MediaBox** | synthetic | **Yes**: both engines agree exactly once mapped to the canonical space. | Use the transforms below. Never use raw `bounds(for: .mediaBox)` or MediaBox coordinates. |
| 2 | **PDFKit line height is taller than the quote's glyphs.** `selectionsByLine` gives the box of the whole text line, including taller glyphs elsewhere on it such as math, sub/superscripts or a bigger font. pdf.js glyph boxes cover only the quoted glyphs (font ascent/descent). | mcs, openstax (lines with math): y up to 9.4 pt; thinkpython monospace: 3.6 pt (no ascent in the font) | **No**: this is a difference in how each engine defines the box; x-edges are identical. | Cosmetic. If identical highlight heights matter, draw highlights with a fixed band per line. Cached `rects` must not be compared for equality across engines. |
| 3 | **PDFKit splits one visual line into several segments at big gaps** (justified text with missing spaces, math) | 5 quotes | n/a | The union is identical. Merge segments that share a visual line before storing rects. |
| 4 | **PDFKit `page.string` drops inter-word spaces** on Prince-generated text (OpenStax: 1977 vs 2752 spaces on 8 pages, e.g. `Somesubtletieshereareworth…`). The first glyph after a missing space is then about 1–1.6 pt wider on the left. | openstax | No | Needs the `nospace` match level: 18 of 179 matches on PDFKit, 10 on pdf.js. The ≤1.6 pt left-edge difference is acceptable. |
| 5 | **Reading order differs.** PDFKit groups `1.3.1 1.3.2 1.3.3 … Convert …` in lists, splits figure captions around inline math (`x̄`), and orders sub/superscripts differently (`∈Rdmodel×dk`). pdf.js follows content order. | openstax p69/p711, attention p4 | No | 4 of 183 quotes were **not found by PDFKit** (pdf.js found all 183). Fall back to the cached `rects` (0005), or match per line in a second pass. |
| 6 | **PDFKit selection bug.** For the header quote `Infinite Sets` (mcs p303, italic with an `fi` ligature), `page.string` at the range is correct, but `selection(for:)` covers `hapter 8 Infinite Sets` (37.5 pt too far left). `findString` hit it too. | 1 of 183 | No | Rare. A reader could sanity-check rects against the cached server rects and use those when the width differs by more than X%. |
| 7 | **PDFKit `findString` is a poor resolver.** It found only 131 of 183 quotes: 0 of 20 hyphen, 13 sentence, 8 line and 8 math quotes missed, because it doesn't match across hyphen breaks or line breaks, or when spaces differ. When it does hit, it can return a different occurrence or extra text (x up to 207 pt). | all | n/a | **Don't use `findString` on iPad.** Use `page.string` + our normalizer + `page.selection(for: NSRange)`, as this tool does (179 of 183 found). |
| 8 | **`PDFPage.characterBounds(at:)` uses a different index space from `page.string`** (it drifts by about one character per line break) and returns other coordinates on rotated pages. | all | n/a | Don't use it with `page.string` offsets. |
| 9 | **The stock pdf.js TextLayer is off by 1–4 pt inside an item** (p95 3.3 pt, max 45 pt on openstax), because positions are interpolated with the browser's fallback font. | all | No | On the PC, compute highlight rects from glyph advances (as `extract.mjs`'s `glyphBoxes` does) or from the server's cached `rects`, not from DOM Range rects on the text layer. Keep the text layer for selection only. |
| 10 | **PencilKit pen strokes thinner than about 2 pt rendered as nothing** in `PKDrawing.image` (macOS CLI; 1.5 pt pen: 0 pixels; 4–6 pt: fine). | ink debug variants | n/a | Not a geometry issue. **S1 should check that thin strokes survive `image(from:scale:)` on iPad**, for 0006. |

## Text-extraction differences (input for 0005 normalization)

| Difference | PDFKit `page.string` | pdf.js `textContent` |
|---|---|---|
| Ligatures | keeps `ﬁ ﬀ ﬃ` (U+FB0x): 22 on synthetic, 4 on sicp | expands them (`fi`) |
| Glyphs without a Unicode mapping | omits them | emits control characters (`\x00 \x11 \x01`) for math fonts (mcs) |
| PUA characters (sicp U+E049 = "Th" glyph) | present (21) | present (21); PyMuPDF too |
| Inter-word spaces | dropped on some Prince/justified text | inserted from gaps |
| Line breaks | `\n` per line | `\n` on `hasEOL`; not always at the same places (math, tables) |
| End-of-line hyphens | kept as `-\n` (same count as pdf.js) | kept |
| Order | own layout analysis (lists, captions, math reordered) | content-stream order |
| Space-free normalized similarity per page | sicp 0.999, attention 0.997, thinkpython 0.992, mcs 0.990, **openstax 0.92** (0.64 on a table page) | |

Implications for the resolver:
- NFKC + dash/quote folding + hyphen rejoining + a **space-insensitive fallback** is required. It is enough for 179/183 (PDFKit) and 183/183 (pdf.js).
- Strip C0 control characters as well (pdf.js).
- Expect about 2% of quotes to need a fallback on PDFKit because of reading order.

## Canonical page coordinate space

**Display page space:** points (1/72 in) on the page **as displayed**:
- the effective CropBox (CropBox ∩ MediaBox, which is pdf.js `page.view` and PDFKit `bounds(for: .cropBox)`);
- `/Rotate` applied clockwise;
- origin at the **top-left**, x right, y down;
- size `W×H` = CropBox size, swapped for 90°/270°.

This is what pdf.js `getViewport({scale: 1})` yields. It is also the space of a PencilKit canvas laid over a page in `PDFView` (UIKit top-left), and of the rendered bitmap at any zoom: pixel = canonical × zoom × devicePixelRatio. Store `rects` in this space, and render `*.ink.png` covering `[0,0,W,H]` of it.

Manual mapping from PDF user space `(x, y)`, with crop `[cx0, cy0, cx1, cy1]`, `cw = cx1 − cx0`, `ch = cy1 − cy0`, `ux = x − cx0`, `uy = cy1 − y`:

| /Rotate | canonical (X, Y) | W×H |
|---|---|---|
| 0 | (ux, uy) | cw×ch |
| 90 | (ch − uy, ux) | ch×cw |
| 180 | (cw − ux, ch − uy) | cw×ch |
| 270 | (uy, cw − ux) | ch×cw |

**Swift (PDFKit)**, verified equal to the table on all pages:
```swift
func toCanonical(_ p: CGPoint, on page: PDFPage) -> CGPoint {
    let crop = page.bounds(for: .cropBox)              // already clipped to the MediaBox
    let h = page.rotation % 180 == 0 ? crop.height : crop.width
    let q = p.applying(page.transform(for: .cropBox))  // rotation + CropBox origin, bottom-left
    return CGPoint(x: q.x, y: h - q.y)
}
// highlight rects: for line in sel.selectionsByLine() { map the 4 corners of line.bounds(for: page) and take min/max }
// quote -> selection: page.selection(for: NSRange) using page.string offsets (not findString, not characterBounds)
```

**TypeScript (pdf.js)**:
```ts
const vp = page.getViewport({ scale: 1 });            // canonical space
const toCanonical = (x: number, y: number) => vp.convertToViewportPoint(x, y);
// glyph quad in PDF space -> Util.applyTransform each corner with vp.transform -> min/max
// at zoom z: CSS px = canonical * z. Ink overlay: <img src="p12.ink.png" style="left:0;top:0;width:{W*z}px;height:{H*z}px">
```

The ink PNG pixel size must not be used to infer page size. The page size is fractional (sicp is 558.43 pt), so store `W, H` in pt alongside it, or always stretch the image to the page box.

## Recommendations for the decisions

- **0002 (native iPad reader):** confirmed. The two engines agree on page geometry in every edge case tested, so ink and highlights can be shared through the display space. Add:
  - "Resolve quotes with `page.string` + normalizer + `selection(for: NSRange)`; don't use `findString` or `characterBounds`."
  - The PC reader computes highlight rects from pdf.js glyph geometry (operator list), not from text-layer DOM rects.
- **0005 (quote anchors):**
  - Define `rects` as **display-space** rects (top-left, CropBox-relative, rotation applied, pt), one per visual line.
  - Readers must merge same-line segments.
  - Extend the normalization with C0-control stripping and a **space-insensitive match level**. It is needed for PDFKit on justified/Prince PDFs (about 10% of matches) and still unique on the page.
  - State that `rects` is the required fallback when a reader's text order differs (about 2% on PDFKit).
  - Note that highlight heights differ by engine (PDFKit uses line height), so rects are display hints, not identity keys.
- **0006 (ink as .pkdrawing + PNG):**
  - Specify that `*.ink.png` covers exactly `[0,0,W,H]` of the page's display space (store W and H in pt; any scale), drawn from `PKDrawing.image(from: CGRect(0,0,W,H), scale:)` in the overlay's coordinates.
  - The PC stretches it to the page box.
  - Measured registration is 0.18 pt.
  - Render with a forced light appearance (this tool uses `NSAppearance.aqua`; on iPad use a light `UITraitCollection`), because PencilKit can adapt ink colours to dark mode. This was not tested here.
  - S1 must check that thin pen strokes render in the PNG.
- **06-architecture** "Same PDF, same geometry?": can be marked verified by S2, with the transform table above.

## Synthetic pages (`synthetic/synthetic.pdf`, `synthetic/pages.json`)

1. plain-letter
2. cropbox-inset
3. mediabox-neg-origin
4. landscape
5. odd-size
6. rotate90
7. rotate180
8. rotate270
9. rotate90 + CropBox + negative-origin MediaBox
10. rotate270 + landscape + CropBox
11. CropBox exceeds MediaBox
12. ligatures (Charis SIL `ﬀ ﬁ ﬂ ﬃ` via HarfBuzz) + hard hyphen breaks + math
13. two-column justified

Not covered:
- `/UserUnit`
- `/Rotate` inherited from the Pages tree
- vertical (CJK) text
- scanned or OCR'd PDFs
