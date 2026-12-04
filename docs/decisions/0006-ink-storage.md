# 0006: Ink stored as .pkdrawing + PNG
Status: accepted · Date: 2026-12-03

## Context
Ink is written in PencilKit (0002). The PC and the AI must see it. The user doesn't want lock-in. Strokes rebuilt from exported points render thinner than the originals, so the export alone is not good enough for editing.

## Decision
Per ink layer (a PDF page or a canvas page), save:
- `*.pkdrawing`: the source of truth, editable on the iPad;
- `*.ink.png`: rendered on save by PencilKit itself (`PKDrawing.image`, high resolution). **Pixel-identical.** Used by the PC viewer and AI vision.

Amended 2026-12-03 (review):
- **Added the PNG:** SVG can't reproduce PencilKit's textured tools exactly, and the PC must show ink exactly as drawn.
- **Dropped the open JSON stroke export and the SVG:** ink is only viewed off the iPad, so nothing reads them. If an open format is ever needed (editing elsewhere, our own engine), it can be generated from the `.pkdrawing` files at that point. PencilKit exposes every stroke point, so nothing is lost by waiting.

PNG rules from spike S2 (2026-12-03):
- The PNG covers exactly the page in *display page space*, and its size in pt is stored alongside it. The PC stretches it to the page box, because pages can have fractional sizes.
- Render with a light appearance.
- ~~**Check:** in a macOS command-line render, strokes about 2 pt or thinner came out empty.~~ Resolved by S1: such strokes are invisible on the iPad canvas too, so the PNG still matches the screen.

Confirmed by spike S1 (2026-12-03, [results](../../apps/ipad/S1-RESULTS.md)):
- The PNG covers `[0, 0, W, H]` of page display space at scale 3. A small `*.ink.json` sidecar holds `{w, h, scale}` (pt).
- Its edges match the screen within 0.15–0.73 pt; marker translucency and pencil grain are kept.
- The `.pkdrawing` is written immediately on every change (3–8 ms). The PNG is rendered afterwards in the background (110–200 ms per busy page in the simulator), and re-rendered on load if it is missing or older than the drawing. Killing the app right after a stroke loses nothing.

## Alternatives considered
- **PKDrawing only:** lock-in, and the web can't render it.
- **Open JSON only:** loses fidelity when re-edited on the iPad.
- **Also exporting JSON/SVG now:** no consumer today (YAGNI).

## Consequences
- Two files per layer. The PNG is rendered on save.
- Lock-in risk: the editable form is Apple's format. It can be exported later (iOS 27 `bezierRepresentation` gives a lossless conversion).

## Evidence
- [ipad-platform-and-ink §Native](../research/2026-12-03-ipad-platform-and-ink.md)

## Revisit when
- PencilKit's format or APIs change.
- We need ink editing on non-iPad devices.
