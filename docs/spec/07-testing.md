# 07: Testing

Decisions: [0014](../decisions/0014-ios-builds-in-cloud.md)

- **Server and tools:** unit tests, including quote resolution against real PDFs (a fixed set of test books with known-tricky layouts).
- **Web reader and chat:** Playwright (Chromium and WebKit) on Linux, plus screenshot checks.
- **iPad app:** XCUITest in the iPad simulator on CI (GitHub Actions macOS, public repo). Scripted Pencil-like drags (PencilKit accepts any input while testing) check that:
  - strokes stay attached to the right page and spot through scrolling and zooming;
  - ink is saved and reloads correctly;
  - the rendered PNG matches what's on screen;
  - AI tool calls move the view and draw highlights.

  CI uploads screenshots and recordings for review.
- **Cross-reader parity:** the same pages are rendered in PDFKit (on CI) and pdf.js (Linux), and highlight rectangles and ink overlay positions are compared numerically (spike S2).
- **Only you can judge:** real Pencil feel and latency on the device, and palm rejection. These are checked on a sideloaded build ([apps/ipad/INSTALL.md](../../apps/ipad/INSTALL.md)).
