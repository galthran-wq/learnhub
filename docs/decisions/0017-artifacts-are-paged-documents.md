# 0017: An artifact is a document of pages; pages are "flow" or "canvas"
Status: accepted (after spike S6) · Date: 2026-12-03

## Context
Review comments (2026-12-03):
- An artifact should be a page, or a set of pages, mixing text, math, figures, SVG, images and ink.
- The user wants to place images **anywhere** on a page, which Markdown can't do.

There are two kinds of content:
- **Flow:** text that wraps and reflows, which is what the AI writes best.
- **Free layout:** things placed at positions, which is how you write on an iPad, as in Goodnotes.

Ink over reflowing text drifts out of place when the text reflows, so the two kinds don't mix safely on one page.

## Decision
An artifact is a folder `artifacts/<slug>/` with an ordered list of pages. Each page is one of two kinds:
- **Flow page** (`NN.md`): Markdown with math, code, embedded SVG and images, and citation links. The AI writes these.
- **Canvas page** (`NN.canvas.json`, plus `NN.pkdrawing`, `NN.ink.png` and `NN.ink.json`):
  - a fixed-size page with positioned elements: text boxes (Markdown, math), images, SVG figures, PDF snippets copied from a source (with their anchor);
  - one PencilKit ink layer on top.
  - You lay these out freely on iPad, and the AI can add elements at positions.

`artifact.yaml` holds the title, the page order and the anchors the artifact is attached to.

## Alternatives considered
- **Markdown only:** no free placement and no stable surface for ink.
- **Canvas only:** the AI is bad at laying out long explanations with coordinates.
- **One mixed format** (Notion-like blocks with drawing blocks): ink still can't sit over text.

## Consequences
- Two page editors: Markdown (web) and canvas (native on iPad, view and maybe simple editing on PC).
- **One renderer for canvas pages,** a web view shared by the iPad and the PC, so both show the same layout. On iPad the ink layer sits on top of it natively.
- **Canvas text uses only bundled fonts** with a fixed text style tied to the format version `v`. System fonts wrap differently on each platform.
- **Ink belongs to the page, not to elements:** moving an element leaves its ink behind (fine for v1).

## Spike results (2026-12-04)
**S6 (canvas pages): PASS** ([results](../../apps/ipad/S6-RESULTS.md), run 47265612494).
- Elements load at their JSON box (0.00 pt) and show on screen within 0.5 pt; finger moves and resizes are saved exactly (resize within 0.25 pt).
- Ink over the canvas stays within 0.61 pt at 1×–4× and after relaunch, saved with the 0006 rules.
- The AI's `canvas_add` over the bridge places elements exactly; a bad message is rejected.
- The PC viewer (same renderer, pdf.js for snippets) matches the iPad within 0.5 pt for everything except a box in a system font, which was 23.5 pt off. Hence the bundled-font rule.
- Engine differences found: WebKit rounds fractional line heights (use whole-pixel ones); headless Chromium on Linux needs `--font-render-hinting=none`.
- To check on a device: drag smoothness (drags go through JavaScript, 2–10 ms typical in the simulator), web view memory at zoom, and the ink PNG render time (3–6 s in the simulator vs 0.1–0.2 s in S1).

## Evidence
- Review comments 9 and 17.
- [ipad-platform-and-ink](../research/2026-12-03-ipad-platform-and-ink.md) (ink cannot follow reflowing text).

## Revisit when
- Canvas pages turn out too costly in daily use. Fallback: flow pages plus separate ink-only pages.
