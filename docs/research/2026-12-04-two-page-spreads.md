# Two-page spreads and paged navigation (web and iPad)

Date: 2026-12-04 · Method: our code (`apps/web/src/components/reader`, `apps/ipad/learnhub/Ink`), the pdf.js 6.5.438 viewer source (`pdfjs-dist/web/pdf_viewer.mjs`), Apple docs, GitHub issues and Apple forum threads · Evidence: labelled below

Goal: besides the continuous vertical scroll, offer a Preview-style display: **two pages side by side** (a book spread) and **paged navigation** (flip one page or spread at a time).

## Summary
- **Web:** our reader is **not** built on pdf.js's `PDFViewer`. It uses only the core API (`page.render`, `TextLayer`) and its own layout: a `tops[]` array, one centred column, absolutely positioned pages, at most 5 live. So we can't just switch on `spreadMode` and must build spreads ourselves. That isn't much work, because the per-page parts (canvas, text layer, highlights, ink PNG, tutor marks) already sit in page-local coordinates. Only the layout (`tops` → per-page `{top, left}` in rows) and the things that live between pages or in the margin change.
- **iPad:** PDFKit has everything built in (`.twoUp`, `.twoUpContinuous`, `displaysAsBook`). Two-up continuous is close to free. A paged mode should use `.singlePage` / `.twoUp` with **our own swipe gesture**, **not** `usePageViewController(true)`, which developers report breaks PencilKit page overlays.
- **Recommendation:** two independent settings, **Layout: Single / Two-up / Auto** and **Navigation: Scroll / Pages**. Auto turns on two-up when the pane fits two pages at a readable size (iPad landscape, a wide PC pane). Defaults stay as today (scroll, single) except that Auto gives two-up in iPad landscape and on wide single panes.
- **Effort:** web about 5–6 days, iPad about 3 days plus a device check.

## 1. pdf.js

### What the stock `PDFViewer` offers (6.5.438, verified in source)
| Feature | Values | Notes |
|---|---|---|
| `scrollMode` | `VERTICAL` 0, `HORIZONTAL` 1, `WRAPPED` 2, `PAGE` 3 | `PAGE` (since 2021) shows only the current page or spread, and supports spreads. Documents over 10,000 pages are forced to `PAGE` (`PagesCountLimit.FORCE_SCROLL_MODE_PAGE`). |
| `spreadMode` | `NONE` 0, `ODD` 1, `EVEN` 2 | `ODD` = spreads 1-2, 3-4 (no cover). `EVEN` = page 1 alone, then 2-3, 4-5 (book with a cover). Implemented as `div.spread` wrappers around the page divs. Spreads are **ignored in `HORIZONTAL`**. |
| Zoom presets | `page-width`, `page-fit`, `page-height`, `auto` | With a spread the width is divided by 2 (`#pageWidthScaleFactor`), so `page-fit` fits the whole spread. |
| PDF `/PageLayout` | `SinglePage`, `TwoPageLeft/Right`, `TwoColumnLeft/Right` | Mapped to scroll + spread by `apiPageLayoutToViewerModes`. |
| Presentation mode | fullscreen, page at a time, `page-fit` | Part of the viewer *app* (`web/pdf_presentation_mode.js`), not of the `PDFViewer` component. |

Known issues (anecdotal, GitHub):
- With `PAGE` scroll + `page-fit` you could still get a scrollbar, and the wheel moved a few pixels instead of flipping ([#18177](https://github.com/mozilla/pdf.js/issues/18177), closed 2024).
- With spreads or wrapped mode, PageDown steps one page, not one row, so nothing visibly moves for a while ([#11946](https://github.com/mozilla/pdf.js/issues/11946)).
- From the start it was debated whether "Page Fit" should fit the spread and whether next/previous should step by page or by spread ([PR #9208](https://github.com/mozilla/pdf.js/pull/9208)). Today `page-fit` fits the spread and next/prev steps by spread.
- Embedders find their initial scroll and spread settings overwritten by `setInitialView` ([vscode-pdfviewer #223](https://github.com/tomoki1207/vscode-pdfviewer/issues/223)). This doesn't affect us.

**Takeaway:** pdf.js's own semantics (ODD/EVEN, fit-spread, step by spread) are a good model to copy. Moving our reader onto `PDFViewer` isn't worth it: S7's highlight geometry, the 8 Mpx canvas cap, the overlays and the 5-page DOM window all depend on our own layout.

### Our reader today (verified)
`Reader.tsx` computes `tops[]` (one column, `GAP` 14 px), `pageLeft(n)` (centred, minus a 320 px note `GUTTER` when the pane is ≥ 980 px wide), `visible` (a binary search over `tops`, ±1 screen), `scrollTo(page, y)` and `position()` (the page at 1/3 of the screen height). `PageView` takes `top` and `left` props, and everything inside it is page-local.

### What spreads and paged mode change
| Area | (a) Two-up spreads (still scrolling) | (b) Paged mode |
|---|---|---|
| Layout | Replace `tops[]` with `rows[]`: each row has 1–2 pages with their own `{top, left}`. Cover option: `odd` (1-2, 3-4) or `even`/book (1, 2-3, …), as in pdf.js. Each row is as tall as its taller page, and mixed sizes are centred vertically. | Only the current row is laid out, centred in the viewport. Zoom default **fit page** (the whole row fits), plus fit width and free zoom. When zoomed in past fit, the row pans inside the scroller and a flip happens only at its edge. |
| Virtualization | Binary search over rows instead of pages, so up to about 6–8 pages are live (rows ±1 screen). The 8 Mpx per-page cap still holds. Watch total canvas memory on iPad Safari (S7). | Easiest case: the current row plus a pre-rendered next and previous row (4–6 pages). |
| Glyph highlights, spot, flash | No change (page-local). | No change. |
| Ink PNG overlay | No change (it is stretched to the page box). | No change. |
| Tutor `annotate` | In-page arrows, braces and underlines don't change. `CrossArrows` already gets per-page `left`/`tops`. For two pages in the same row, draw a direct curve across the gutter instead of routing through the right margin (`marginArrow`). That's easy, and better than today's vertical detour. | Arrows to a page outside the current row can't be drawn. Show a "→ p. N" stub at the edge. |
| Margin note cards and tutor margin notes | Today they sit right of the page (`left: calc(100%+20px)`). In a spread, mirror them: **left page → left outer margin, right page → right outer margin**. That doubles the reserved width (2 × ~280 px). If it doesn't fit, use the existing `narrow` style (compact cards inside the page edge) or the Notes side panel. The "+ Note here" ghost needs both outer margins. | Same rule. In fit-page there is usually spare width on both sides of a spread (wide screen, tall pages), so outer-margin cards fit more often than in scroll mode. |
| Split panes | Two panes on a 1920 px screen give about 900 px each, so a Letter spread at fit width is about 0.7× per page. Too small, so Auto keeps panes like that single. See the threshold below. | Same. A paged single page in a narrow pane is fine. |
| Back stack | Unchanged: entries are `{page, y}`. Restoring scrolls to the row that holds the page. | Restore = show the row with the page, then apply `y` only if zoomed in. Flips are **not** pushed onto the back stack (like scrolling); jumps are, as today. |
| `navigate` / `reveal` / `visiblePages` (tutor tools) | `scrollTo` targets `row.top + y·zoom`. `reveal` uses the row geometry. `visiblePages` returns both pages of each visible row. | `navigate(page)` = flip to the row with the page, then spot-highlight. `reveal` is a no-op unless zoomed in. `visiblePages` = the current row. The tool API doesn't change. |
| Selection → quote | Today the quote is taken from the start page's text layer. A drag across the gutter is cut at the page end, the same as across a page break now. No change needed. | Same. |
| Input | Unchanged. | ←/→, PgUp/PgDn, Space/Shift-Space, Home/End flip. A horizontal trackpad swipe (accumulate `wheel.deltaX` past a threshold, then a cooldown) flips. A vertical wheel at fit page flips at the edge, like Preview. Touch: a horizontal swipe flips, pinch zooms. Clicking a left or right page-edge zone flips. Walkthrough keys must not clash (check `firstReader` handler). |

## 2. iPad PDFKit

### Modes (verified, Apple docs)
| API | Effect |
|---|---|
| `displayMode = .singlePage` | One page at a time, no scrolling between pages. Navigation is `goToNextPage` / `goToPreviousPage`. |
| `.singlePageContinuous` | Today's mode (vertical scroll). |
| `.twoUp` | One spread at a time. |
| `.twoUpContinuous` | Spreads in a scrolling column. |
| `displaysAsBook` | Two-up modes only: page 1 alone on the right, then 2-3, … (= pdf.js `EVEN`). |
| `displayDirection` | `.vertical` / `.horizontal` scrolling for continuous modes (horizontal is mostly for single pages). |
| `usePageViewController(true)` | Paged swipe navigation via `UIPageViewController`. Affects single-page display. |

### With our ink overlays and selection
- **`usePageViewController(true)` + `PDFPageOverlayViewProvider`: avoid it.** Developers report that the `PKCanvasView` overlays then get no touches: PDFView handles every touch as scroll or zoom ([forum 773633](https://developer.apple.com/forums/thread/773633), anecdotal). Apple's own advice for overlay drawing is `usePageViewController(false)`, setting the document after the provider, and `isInMarkupMode = true` ([forum 716766](https://developer.apple.com/forums/thread/716766)). That's exactly our S1 setup.
- **`.twoUp` / `.twoUpContinuous` / `.singlePage` with overlays:** the provider is per page, so each page in a spread gets its own `InkPageOverlay`, in page display space. No bug reports found (absence of evidence only). We need an XCUITest run of S1's placement checks (1a–1d) in two-up and in paged mode. The blurry-ink-at-zoom issue from S1 doesn't change, and fit-page in two-up is ≈1×, so it gets *better* there.
- **Paged flip without a page view controller:** add our own `UISwipeGestureRecognizer` (left and right) restricted to `allowedTouchTypes = [.direct]` (fingers only, like our scroll and pinch), active only when not zoomed past fit. It calls `goToNextPage`, which steps by spread in `.twoUp`. Add `UIKeyCommand`s for a hardware keyboard (arrows, Space) and edge taps. The Pencil keeps drawing.
- **Text selection:** unchanged by the display mode. The S1 conflict (markup mode turns off PDFKit selection) stands and is solved by the select/draw toggle, whatever the layout.
- **Landscape:** an 11" iPad in landscape is 1194 × 834 pt. A Letter spread at fit width is ≈0.97× per page (page ≈770 pt tall). A 13" (1376 × 1032) gives ≈1.1×. That is print size, so **two-up is the natural landscape mode**. In portrait (834 pt wide) one page at ≈1.3× is better. On rotation, set `autoScales` again and refresh `minScaleFactor = scaleFactorForSizeToFit`. Otherwise the old scale sticks (a common PDFKit quirk, anecdotal).
- **Web panel side by side (S4 shell):** when the reader shares the screen with a panel, Auto should fall back to single.

## 3. Recommendation

**Two settings per reader, stored in the pane view (and remembered per source):**
| Setting | Values | Default |
|---|---|---|
| Layout | **Auto** / Single / Two-up | Auto |
| Cover | Book (1 alone, then 2-3) / Pairs (1-2) | Book for books, Pairs for slides and papers (guess from page 1 or let the user flip it; per source) |
| Navigation | **Scroll** / Pages | Scroll (as today). Pages is one click away; remember the last choice per source. |

**Auto rule:** two-up when the pane fits two pages side by side at fit-page with each page at ≥ ~0.9× (about 1100 px of usable width for Letter or A4 at a normal height), with the note margins collapsing to narrow cards first. In practice:
- iPad landscape, reader full width → two-up;
- iPad portrait, or a reader beside a panel → single;
- PC, one wide pane (≥ ~1300 px) → two-up;
- PC, two panes on a 1920 px screen → single in each.

Landscape slide decks (page wider than tall) stay single.

**Controls:**
- **PC:** toolbar segmented control (Scroll | Pages) and a Single/Two-up/Auto menu; keys ←/→, PgUp/PgDn, Space, Home/End; trackpad horizontal swipe; wheel at the page edge in Pages mode; `Cmd/Ctrl+0` fit page, `Cmd/Ctrl+9` fit width (pick final keys during the UI discussion).
- **iPad:** the same control in the reader toolbar; finger swipe left or right in Pages mode (fingers only, so the Pencil keeps drawing); edge taps; a hardware keyboard as on PC; pinch zoom. When zoomed in, the swipe pans first and flips at the edge.

**Effort (rough, includes tests):**
| Work | Web | iPad |
|---|---|---|
| Row layout (`tops` → rows), virtualization by row, scrollTo/position/visible | 1–1.5 d | n/a (PDFKit) |
| Two-up + cover option + Auto threshold + setting persistence | 0.5 d | 0.5 d (`.twoUpContinuous`, `displaysAsBook`, rotation rescale) |
| Mirrored margin cards + ghost, cross-gutter arrows | 1 d | n/a (no margin cards in the native reader yet) |
| Pages mode: fit page, flip inputs, pan when zoomed, `navigate`/`reveal`/back-stack rules | 1.5–2 d | 1–1.5 d (`.singlePage`/`.twoUp`, swipe gesture, key commands, edge taps) |
| Tests: Playwright (Chromium, WebKit, iPad touch) for layout, flip, highlights, ink alignment in two-up; XCUITest S1 placement in two-up and paged | 1 d | 1 d |
| **Total** | **~5–6 d** | **~3 d + device check** (swipe vs Pencil feel, landscape sharpness) |

Per the design-first rule, settle the toolbar control, the Auto threshold and where the margin cards go in a spread in a UI discussion (or a mockup in `prototypes/`) before building. The feature fits after the MVP. Nothing in the data model changes: anchors, ink and annotations stay per page.

## Sources
- pdf.js source: `pdfjs-dist@6.5.438/web/pdf_viewer.mjs` (`ScrollMode`, `SpreadMode`, `_updateSpreadMode`, `#pageWidthScaleFactor`, `PagesCountLimit`, `apiPageLayoutToViewerModes`), verified locally.
- [pdf.js PR #9208: scroll and spread modes](https://github.com/mozilla/pdf.js/pull/9208) · [#2638 per-page scrolling](https://github.com/mozilla/pdf.js/issues/2638) · [#11946 two-page scrolling](https://github.com/mozilla/pdf.js/issues/11946) · [#18177 Page Scrolling + Page Fit](https://github.com/mozilla/pdf.js/issues/18177) · [vscode-pdfviewer #223](https://github.com/tomoki1207/vscode-pdfviewer/issues/223)
- Apple: [PDFView](https://developer.apple.com/documentation/pdfkit/pdfview) (`displayMode`, `displaysAsBook`, `displayDirection`, `usePageViewController(_:withViewOptions:)`), [PDFPageOverlayViewProvider](https://developer.apple.com/documentation/pdfkit/pdfpageoverlayviewprovider)
- Apple forums: [773633 overlay PKCanvasView gets no touches with page view controller](https://developer.apple.com/forums/thread/773633) · [716766 PDFKit + PencilKit sample advice](https://developer.apple.com/forums/thread/716766) · [709054 overlay provider not called](https://developer.apple.com/forums/thread/709054) · [792941 blurry overlay at zoom](https://developer.apple.com/forums/thread/792941)
- Ours: `apps/web/S7-RESULTS.md`, `apps/ipad/S1-RESULTS.md`, `apps/web/src/components/reader/{Reader,PageView,AnnLayer}.tsx`, `apps/ipad/learnhub/Ink/InkReaderViewController.swift`, decisions 0002 and 0006.
