# iPad platform and Pencil ink: web vs native vs hybrid

Date: 2026-12-03 · Method: web research by a subagent, plus the Perplexity brief, plus Goodnotes engineering posts · Evidence: mixed (labelled below)

## Web app in iPad Safari (pdf.js + Pointer Events)
- Safari 18.2+ supports `getCoalescedEvents()` and `getPredictedEvents()` (verified: WebKit release notes). Pencil pressure and tilt come through Pointer Events.
- Recipe that works (anecdotal; niu-ink spike, Nov 2026):
  - coalesced events on, predicted events off;
  - `touch-action: pan-x pan-y pinch-zoom`;
  - `preventDefault` on stylus touch events only, to stop Scribble.
- **Latency is noticeably worse than native.** tldraw's founder called the gap "gigantic" (anecdotal, HN 45293839), and tldraw is building a native iPad notes app. WKWebView has no low-latency drawing path.
- Pencil double-tap and squeeze are not available to web pages.
- Storage: sites opened in a Safari tab lose their data after 7 days without a visit; installed Home Screen apps track usage separately. On iPadOS 26 any site can be installed as a web app.

## Native (SwiftUI/UIKit + PDFKit + PencilKit)
- `PDFPageOverlayViewProvider` (iOS 16+, WWDC22 session 10089) puts a `PKCanvasView` on each PDF page. This is the official route to ink on a scrolling PDF.
- Reported problems (anecdotal, Apple forums): touches not reaching the canvas, blurry overlays, slow saves, `dataRepresentation` corruption on iOS 27.
- `PKDrawing` is opaque binary, but `PKStroke`/`PKStrokePath` exposes location, size, force, azimuth and altitude per point. iOS 27 adds `PKStrokePath.bezierRepresentation` (lossless) and stable stroke IDs (WWDC26 session 203).
- Strokes rebuilt from exported points render thinner than the originals (Apple forums 762940). So keep the `.pkdrawing` as the editing source of truth.

## Hybrid (WKWebView shell + native PencilKit overlay)
- `tauri-plugin-pencilkit` does this. There is no official Capacitor plugin.
- **The hard part is keeping the overlay aligned with web scroll and zoom** (HN 27428741, Stack Overflow 66251895). A modal "ink mode" avoids it, but **the user rejected modal ink (2026-12-03): ink must go directly on the scrolling PDF.**

## How others did it
- **Goodnotes** (verified: swift.org, web.dev, Goodnotes blog):
  - iPad is fully native.
  - The ink and rendering engine is their own (Metal on iOS, WebGL on the web), **not PencilKit**.
  - Web, Windows and Android are one web app running the shared Swift core compiled to WebAssembly. About 1.47M of 2.2M lines are shared; the binary is about 50 MB (12 MB with Brotli).
  - The read-only web version took 6 months, editing another 9.
  - Goal: a stroke looks identical on every platform.
- **Excalidraw:** pure web; open iPad latency and palm-rejection issues.
- **tldraw:** web SDK, now with a native iPad notes beta. The production SDK needs a licence key (hobby key with a watermark, trial, or commercial licence), which is awkward for open source.
- **Heptabase:** Electron plus web; no Pencil ink.

## Anchoring highlights across PDF engines
- Use W3C Web Annotation selectors: `TextQuoteSelector` (exact quote plus prefix/suffix), `TextPositionSelector` and a page number.
- Hypothesis anchors PDFs with pdf.js text plus fuzzy matching. It warns that text extracted by different engines, or different pdf.js versions, differs (hypothesis/client #3720). Fuzzy fallback can attach to the wrong passage (#7571).
- PDFKit, pdf.js and PDFium differ on ligatures, hyphens and inferred spaces. **Store page plus quote, normalize the text (NFKC, whitespace, soft hyphens), and cache rectangles only as a fallback.**

## Editors on iPad Safari
- CodeMirror 6 is the most solid with a hardware keyboard. Known OS-level quirks: Caps Lock with CJK input methods, held keys not repeating, auto-capitalization.
- ProseMirror-based editors have iOS-specific Enter/Shift+Enter issues.
- Use KaTeX for math. Sanitize SVG with DOMPurify.

## Sources
- https://webkit.org/blog/16301/webkit-features-in-safari-18-2/
- https://github.com/xiaoniuniu89/niu-ink/issues/1
- https://news.ycombinator.com/item?id=45293839 (tldraw on Safari latency)
- https://developer.apple.com/videos/play/wwdc2022/10089/
- https://wwdc.ai/2026/203 · https://developer.apple.com/forums/thread/762940
- https://github.com/mindflowgo/tauri-plugin-pencilkit · https://news.ycombinator.com/item?id=27428741
- https://www.swift.org/blog/bringing-goodnotes-to-web-with-swift/
- https://web.dev/case-studies/goodnotes · https://www.goodnotes.com/blog/behind-the-scenes-cross-platform
- https://github.com/hypothesis/client/issues/3720 · https://github.com/hypothesis/client/issues/7571
- https://github.com/steveruizok/perfect-freehand
- https://github.com/embedpdf/embed-pdf-viewer
