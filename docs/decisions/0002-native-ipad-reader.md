# 0002: Native iPad reader (PDFKit + live PencilKit); pdf.js reader on PC
Status: superseded by 0023 · Date: 2026-12-03

## Context
The user requires writing **directly on the scrolling PDF** with the Pencil, as in Goodnotes, and rejected a modal "ink mode". Pencil ink in Safari/WKWebView has noticeably worse latency than native. Keeping a native overlay aligned with a web PDF viewer's scroll and zoom is known to be fragile. Goodnotes is fully native on iPad. Ink may be iPad-only; the PC only needs to view it.

## Decision
- **iPad:** a native reader using PDFKit `PDFView` with a `PKCanvasView` on each page (`PDFPageOverlayViewProvider`), live while scrolling and zooming. Highlights are drawn as PDFKit annotations from our annotation files.
- **PC:** a pdf.js reader in the web UI that shows ink read-only (from the PencilKit-rendered PNG, see 0006).
- Both readers implement the same small reader interface (`navigate`, `highlight`, `get_view_state`) and read and write the same files (see 0005).

## Alternatives considered
- **Web ink (Pointer Events + perfect-freehand):** one codebase, but latency is not native ("gigantic" gap per tldraw's founder).
- **Native PencilKit overlay over a web pdf.js view:** alignment is fragile.
- **Modal native ink sheet:** simple, but rejected by the user.
- **Goodnotes' approach (own engine compiled to Wasm):** gives identical, *editable* ink on every platform and full control. Goodnotes built it to sell to Android and Windows users who need to write there; even their read-only web phase needed the engine to render ink identically. Far beyond a solo budget: 2.2M lines of Swift, and 6 + 9 months for a team just to port it. We only need to view ink on the PC, which a PencilKit-rendered PNG covers. See [goodnotes-engine](../research/2026-12-03-goodnotes-engine.md).
- **Forking pdf.js:** doesn't solve latency.

## Consequences
- The reader is built twice: Swift on iPad, TypeScript on PC. Keep both thin, and keep the data model and verification on the server.
- Text extraction differs between PDFKit and pdf.js, so anchors must be quote-based (see 0005).
- Requires a native app (see 0003, 0014).
- Known PDFKit/PencilKit problems to test early: touch routing, blurry overlays, save performance, `dataRepresentation` corruption on iOS 27.

## Evidence
- [ipad-platform-and-ink](../research/2026-12-03-ipad-platform-and-ink.md)
- [perplexity-landscape §Platform](../research/2026-12-03-perplexity-landscape.md)

## Spike results (2026-12-03)
**S2: PASS with conditions.** Both engines agree on page geometry, and overlays line up within 0.2 pt. See [spikes/s2-pdf-parity](../../spikes/s2-pdf-parity/README.md).

**Implementation rules from the spike:**
- **On iPad,** resolve quotes with `page.string` + our normalizer + `page.selection(for: NSRange)`. **Never use `findString`:** it missed 28% of quotes, including every hyphen-broken one, and sometimes returned the wrong occurrence. **Never use `characterBounds(at:)`:** it uses a different index space. Merge PDFKit's per-line segments.
- **On the PC,** compute highlight rects from pdf.js glyph geometry, or use the cached `rects`. Not from text-layer DOM rects, which were within 1 pt on only 63% of quotes.

**S5** ([apps/ipad](../../apps/ipad/README.md)) showed that PDFKit renders and scrolls in the simulator on CI.

**S1 (live ink on the scrolling PDF): PASS in the simulator; feel, zoom sharpness and scroll smoothness to be judged on device** ([results](../../apps/ipad/S1-RESULTS.md)).
- Strokes stay within 0.5 pt of where they were drawn at 1×, 2× and 4× zoom, after scrolling far away and back, and after killing the app 0.3 s after a stroke.
- Consequences found:
  - **Sharp ink at zoom isn't free.** The plain page canvas is blurry at 2–4×. Rendering it at full resolution makes it sharp, but in the simulator the stroke being drawn at 4× is then displaced or appears only on lift. The app has a "Sharp zoom ink" toggle for a device A/B. If the device confirms the conflict: re-render sharp after the Pencil lifts.
  - **PDFKit's markup mode (needed for Pencil drawing) turns off text selection.** The reader needs its own selection gesture or a mode switch. See [09](../spec/09-open-questions.md).
  - **Scroll cost** of a live canvas per page couldn't be measured on the shared simulator (noise was larger than the effect). Fallback if the device stutters: show the cached `.ink.png` while flinging and create the canvas when scrolling slows.
  - Each page owns its ink; a stroke across the page gap is cut at the edge.

## Revisit when
- You need to **edit** ink off the iPad (PC, iPhone). Middle ground: a small shared ink core in Rust compiled to native code and Wasm (months, not years).
- The Phase 1 ink spike shows PDFKit + PencilKit can't meet the bar (flicker, lag, data loss).
- Web Pencil latency closes the gap.
