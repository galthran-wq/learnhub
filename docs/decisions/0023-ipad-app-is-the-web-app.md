# 0023: The iPad app is the web app; Pencil ink is a native PencilKit layer per scroll container
Status: accepted · Date: 2026-12-05 · Supersedes [0002](0002-native-ipad-reader.md) and [0003](0003-swift-shell-not-capacitor.md)

## Context
- The user tried the MVP build on their iPad. The native interface (a black bar of icon buttons, the PDFKit reader, a second pane of web panels) "looks bad and nothing like the web"; the native reader is bad; ink on PDFs is "extremely" low-resolution, while ink on notes (spike S8's PencilKit overlay over a WKWebView) looked right; Apple's tool picker is too big.
- The user decided: the iPad app becomes the web app, exactly the PC interface; native code only for the login, the Pencil layer, the voice audio session and what is strictly needed. Pencil ink everywhere is a native PencilKit layer over the web content, sharp at every zoom, with latency at least as good as before. Tools are a small strip in our own web toolbar.
- The open technical question: in the web reader, pdf.js pages scroll inside each pane's own `overflow: auto` element, not in the WKWebView's scroll view, and two panes scroll independently. S8's trick (copy the web view's scroll view onto the canvas from KVO) doesn't apply as such.

## Decision
- **One full-screen WKWebView with the server's web app.** The shell injects `lhHost = {host: "ipad", device, ink: true, version: 2}`, logs in natively (Keychain token as the `lh_session` cookie, 0019) and keeps WebKit's page zoom at 1. The native reader, panes, bar and PKToolPicker are removed.
- **Ink: approach (a), per scroll container, synced to WebKit's own native scroll view.** WebKit backs every scrolling `overflow: auto` element with a native `UIScrollView` (`WKChildScrollView`) in the app's process, so each pane's scroll *is* native already. The web app reports every ink scroller (`ink_layout`: scrollport, content size, the zoom, page rects in content px, note column) whenever its layout changes, never on scroll. Per scroller the shell puts one scrollport-sized `PKCanvasView` over the web view, clipped to the pane, finds the matching child scroll view by frame and copies its `contentOffset` from KVO, synchronously, exactly as S8 did for the whole web view. The canvas's `zoomScale` is the reader's zoom, so PencilKit renders the strokes at screen resolution.
- **Layout changes land in the commit that shows them.** The report is sent from a layout effect, before WebKit commits the new layer tree; the shell holds it until the child scroll view's content size changes to the reported one (KVO, same transaction), or for two frames when the size doesn't change (a Pages-mode flip), at most 0.12 s (0.3 s before 2026-12-05).
- **Storage unchanged (0006).** The canvas holds the strokes of every laid-out page (or the note), translated to canvas space; edits are split back into layers (a stroke belongs to the page under its centre), and each changed layer writes `ink/<source>/<page:04>.pkdrawing` at once, then the outbox, then the PNG and sidecar. Existing ink needs no migration; the PC keeps showing the PNGs. The shell learns server versions from the web app's file list and checks with the server before replacing anything. Undo/redo work on layers, so they survive re-layout.
- **Input.** Fingers and the trackpad/mouse pointer always go to WebKit: scroll, tap, long-press and click-drag selection, as on the PC. WebKit's recognizers never get the Pencil; at hit-test time the shell routes it to the pane's drawing recognizer, to a Select-text drag (`ink_select`, the page selects as a mouse would) or to a tap the page turns into a click (`ink_tap`) outside the ink areas. Pinch is the web reader's own (a CSS transform on the page layer while the gesture runs, then a re-render); every step is reported, and the reported rects include the transform. Scribble is off.
- **Tools, Goodnotes-style, in the web app (ui-v4):** a compact strip floating at the top of the page with pen, highlighter, eraser, lasso, Select text, four colours and Done; the selected tool's sizes in a capsule under it; undo/redo in a capsule at the top left. Floating over the content, it stays in full screen. ⌘⇧D toggles Select text. The Pencil's double-tap and squeeze follow the system setting.

## Alternatives considered
- **(b) PencilKit only for the live stroke, committed ink as vector in the page DOM.** Scrolls and zooms with the page for free, but every committed stroke would be re-drawn by a second renderer (visible change at pen-up; PencilKit's textures don't exist in SVG), the eraser and lasso would have to be rebuilt in the web on vector data, and storage would move from `.pkdrawing` + PNG to a new vector format with a migration of existing ink. More work and worse fidelity for no gain once (a) aligns frame-exactly.
- **(a) with CSS/JS rect reporting per frame.** Scroll events reach JavaScript after the native scroll has been drawn, so an overlay driven by them lags a frame or more during flings. Not needed: the native scroll view is there to follow.
- **Our canvases inside WebKit's scroll views.** Zero sync work, but WebKit rebuilds its views' subviews on layer tree commits and would drop or reorder foreign views.
- **Keep the native reader and restyle it.** The user rejected two readers with two behaviours; the web reader already has spreads, Pages mode and the tutor's annotations.

## Consequences
- One reader and one interface for both hosts; web changes reach the iPad without a new IPA. Contract 11 §iPad bridge is rewritten (`ink_layout`, `ink_tool`, `ink_undo`, `ink_state`, `ink_extent`, `ink_pinch`, `ink_tap`, `ink_select`, `auth_required`); the panel mode, the native client-tool answers and `?host=ipad` are gone.
- The web reader must report a new layout in the same frame as the DOM change (`useInkScroller`), and floating UI over the pages must be visible to the shell (`occluders`), or ink would draw over it.
- With the lasso picked, the canvas owns touches in its pane (fingers don't scroll it), as in S8.
- Pencil feel and the latency itself can only be judged on the device; the PencilKit drawing path is the same as before (a plain canvas, recognizer on an ancestor view).

## Evidence
Measured in the CI iPad simulator (iPad Pro 13-inch, iOS 26.2, Xcode 26.3), runs [47515636136](https://github.com/galthran-wq/learnhub/actions/runs/47515636136) and [47518489907](https://github.com/galthran-wq/learnhub/actions/runs/47518489907), UI tests `InkTests` (screenshots and `*-measurements.json` in the `ipad-screenshots` artifact). The book is a generated PDF with six teal boxes per page; a magenta stroke is seeded 6 pt under every box, and the ink-to-box offset is measured in screenshot pixels against the model offset (S8's method), so no app geometry is trusted.

| Check | Result |
|---|---|
| WebKit backs the reader's `overflow: auto` scroller with a native scroll view | yes, found by frame on every run (`nativeScroll: true`); notes too |
| Ink vs page while scrolled (3 offsets) and after flicks, fit zoom 1.07 | drift ≤ 0.30 pt (≤ 0.32 screen pt); ink and boxes vs the DOM's page rect ≤ 0.79 pt |
| Per frame, scroll view vs ink canvas (presentation layers) | **0.000 pt** in 26 moving frames of a 16 000–21 000 pt/s autoscroll and 408–417 moving frames of finger flicks with momentum |
| Zoom: 2× (the shell's pinch path), a real two-finger pinch (2.95), 3× fit (3.22) | drift 0.14, 0.16, 0.05 pt |
| Sharp at 3× | stroke edge ramp **2 px** (10–90 %), the same as the PDF's own box edges at that zoom; S8: 1.5 px for the overlay, 7.5 px for ink rendered at 1× and scaled |
| Two-up spreads, Pages mode, a flip (zoom 0.68) | drift 0.57, 0.30, 0.30 pt (≤ 0.39 screen pt), 12–26 box/ink pairs each |
| Two sides: the book and a note (book 0.75, note 0.72) | book drift 0.51 pt, note 0.55 note pt (≤ 0.39 screen pt) |
| Notes at zoom 1.25: rest, scrolled, after flicks; per frame | drift 0.00; per frame 0.000 pt over 270–280 moving frames |
| A finger stroke (simulator stand-in for the Pencil) | stored on page 1 within 0.8 pt of where it was drawn; `.pkdrawing`, a 1836 × 2376 px PNG and `{w: 612, h: 792, scale: 3, page: 1}` uploaded |
| Old ink | a `.pkdrawing` written as the old app wrote it shows on its page; a server-side delete clears it |
| Undo / redo across a zoom; lasso move; relaunch | pass |

The same tests pass on the final branch after the ui-v4 redesign merged (fit width capped at 780 px, so fit zoom is 1.27; the reader's own touch pinch with a CSS-transformed page layer): run [47525462798](https://github.com/galthran-wq/learnhub/actions/runs/47525462798), drift ≤ 0.46 pt while scrolled and flung, 0.000 pt per frame over 416 moving flick frames and 40 autoscroll frames, edge ramp 2 px at 3× (3.83).

The web side (Playwright, Chromium, WebKit and WebKit at iPad size) checks that every page the DOM lays out is where `ink_layout` says within 0.5 px through zoom, pinch, a CSS-transformed page layer, spreads and Pages, and that scrolling alone sends no layout.

Not measurable in the simulator: Pencil latency and feel (the drawing path is PencilKit's own canvas, recognizer on an ancestor view, as in S8 which the user found fine on notes), palm rejection, Pencil double-tap/squeeze, trackpad selection and Scribble. These are on the device checklist.

## Follow-up: zooming out (2026-12-05)
On the device, zooming out made the PDF blink and the ink vanish until pinching back in. Reproduced in the simulator (UI test `test4_ZoomOutKeepsEveryPageAndItsInk`: a pinch held at 0.8, 0.6, 0.45 and the minimum 0.3, then to half of fit, out again, Ctrl+0, two-up and Pages; screenshots at every held step and as fast as XCUITest takes them after the lift, plus the web's per-frame blank-page probe).
- **The blink (web, both hosts).** At the commit, the virtual window was computed from the scroll offset *before* the commit's re-anchoring, so the pages on screen were unmounted and mounted again with empty canvases; and pages brought into view by the shrinking transform had no element at all. Now the window follows the offset the commit will show, widens while a zoom-out transform is on (those pages get a thumbnail only), every page shows a kept thumbnail or a quick low-res pass before its sharp render (rendered offscreen, then swapped), and a held pinch never commits until the fingers lift. Probe: 0 frames with a blank page on screen in every phase (1 361–1 990 frames each); Playwright (Chromium, WebKit) checks the same and that the on-screen pages keep their canvas through the commit.
- **The ink.** Every gesture step either re-assembled the canvas's drawing or (first attempt) only changed `zoomScale`; either way PencilKit's tiles came back late, at mixed scales, in the wrong places or not at all: with the old path 6–48 boxes of 10–48 on screen had no ink at the held steps (run [47531477492](https://github.com/galthran-wq/learnhub/actions/runs/47531477492)). Now a report that is the assembled layout scaled about a point scales the canvas *view* like the page layer (drawing, zoom and tiles untouched, the canvas grown to cover the pane), and the settled layout re-assembles once. (A raster standing in for the canvas until PencilKit had re-drawn was tried and dropped: in CI it lost the top row of a two-up spread.) Held steps: every box on screen has its ink (10–48 boxes), off its box by ≤ 0.82 screen pt (pixel quantization: a page pt is under 1 px at these scales); settled ≤ 0.79 screen pt (run [47536888377](https://github.com/galthran-wq/learnhub/actions/runs/47536888377)).
- An animated zoom step reports where its transform ends; a pending layout waits at most 0.12 s for WebKit's matching content size.

## Revisit when
- WebKit stops backing overflow scrolling with native scroll views, or the frame matching fails on a new iPadOS: fall back to (b) or to a reader that scrolls the main web view.
- Ink on very long books (thousands of strokes in one scroller) makes re-assembly on zoom noticeable: assemble only the pages near the viewport.
- The user wants Pencil long-press selection or hover previews: they need their own routing rules.
