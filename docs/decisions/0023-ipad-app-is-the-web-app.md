# 0023: The iPad app is the web app; Pencil ink is a native PencilKit layer per scroll container
Status: accepted · Date: 2026-12-05 · Supersedes [0002](0002-native-ipad-reader.md) and [0003](0003-swift-shell-not-capacitor.md)

## Context
- The user tried the MVP build on their iPad. The native interface (a black bar of icon buttons, the PDFKit reader, a second pane of web panels) "looks bad and nothing like the web"; the native reader is bad; ink on PDFs is "extremely" low-resolution, while ink on notes (spike S8's PencilKit overlay over a WKWebView) looked right; Apple's tool picker is too big.
- The user decided: the iPad app becomes the web app, exactly the PC interface; native code only for the login, the Pencil layer, the voice audio session and what is strictly needed. Pencil ink everywhere is a native PencilKit layer over the web content, sharp at every zoom, with latency at least as good as before. Tools are a small strip in our own web toolbar.
- The open technical question: in the web reader, pdf.js pages scroll inside each pane's own `overflow: auto` element, not in the WKWebView's scroll view, and two panes scroll independently. S8's trick (copy the web view's scroll view onto the canvas from KVO) doesn't apply as such.

## Decision
- **One full-screen WKWebView with the server's web app.** The shell injects `lhHost = {host: "ipad", device, ink: true, version: 2}`, logs in natively (Keychain token as the `lh_session` cookie, 0019) and keeps WebKit's page zoom at 1. The native reader, panes, bar and PKToolPicker are removed.
- **Ink: approach (a), per scroll container, synced to WebKit's own native scroll view.** WebKit backs every scrolling `overflow: auto` element with a native `UIScrollView` (`WKChildScrollView`) in the app's process, so each pane's scroll *is* native already. The web app reports every ink scroller (`ink_layout`: scrollport, content size, the zoom, page rects in content px, note column) whenever its layout changes, never on scroll. Per scroller the shell puts one scrollport-sized `PKCanvasView` over the web view, clipped to the pane, finds the matching child scroll view by frame and copies its `contentOffset` from KVO, synchronously, exactly as S8 did for the whole web view. The canvas's `zoomScale` is the reader's zoom, so PencilKit renders the strokes at screen resolution.
- **Layout changes land in the commit that shows them.** The report is sent from a layout effect, before WebKit commits the new layer tree; the shell holds it until the child scroll view's content size changes to the reported one (KVO, same transaction), or for two frames when the size doesn't change (a Pages-mode flip), at most 0.3 s.
- **Storage unchanged (0006).** The canvas holds the strokes of every laid-out page (or the note), translated to canvas space; edits are split back into layers (a stroke belongs to the page under its centre), and each changed layer writes `ink/<source>/<page:04>.pkdrawing` at once, then the outbox, then the PNG and sidecar. Existing ink needs no migration; the PC keeps showing the PNGs. The shell learns server versions from the web app's file list and checks with the server before replacing anything. Undo/redo work on layers, so they survive re-layout.
- **Input.** Fingers and the trackpad/mouse pointer always go to WebKit: scroll, tap, long-press and click-drag selection, as on the PC. WebKit's recognizers never get the Pencil; at hit-test time the shell routes it to the pane's drawing recognizer, to a Select-text drag (`ink_select`, the page selects as a mouse would) or to a tap the page turns into a click (`ink_tap`) outside the ink areas. Pinch over a reader is the shell's and zooms the reader about the fingers (`ink_pinch`). Scribble is off.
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
MEASUREMENTS

## Revisit when
- WebKit stops backing overflow scrolling with native scroll views, or the frame matching fails on a new iPadOS: fall back to (b) or to a reader that scrolls the main web view.
- Ink on very long books (thousands of strokes in one scroller) makes re-assembly on zoom noticeable: assemble only the pages near the viewport.
- The user wants Pencil long-press selection or hover previews: they need their own routing rules.
