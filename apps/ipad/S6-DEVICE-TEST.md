# S6 on-device check: canvas page with ink on top (about 10 minutes)

Install the `learnhub-unsigned-ipa` artifact from the green S6 run (see [S6-RESULTS.md](S6-RESULTS.md) for the run link) as described in [INSTALL.md](INSTALL.md). On the reader screen, tap **Canvas spike →** (bottom left). The page shows two text boxes with math, a plot image, a tree SVG, a snippet of the test book and a deliberately overflowing text box. The **AI panel** sits on the right.

Write down pass, fail or a short note for each item. "Felt fine" or "felt laggy when…" is enough.

1. **Drag with a finger:** drag the plot image around. Does it stay under your finger without a jump at the start? Does the content (not just the blue dashed outline) keep up, or does it trail behind?
2. **Resize:** tap the tree SVG to select it, then drag a corner handle. The aspect ratio is locked for images, SVG and snippets; text boxes resize freely. Are the handles easy to grab? Is 22 pt of grab radius too small or too big?
3. **Trackpad/mouse (if you have a keyboard case):** drag an element with the trackpad pointer. Does it work the same as a finger?
4. **Pencil writes, fingers arrange:** write over the text box and across the edge of the image with the Pencil. A Pencil stroke that starts on an element must *draw*, never move it. A finger must never draw.
5. **Scroll and zoom:** one finger on an empty area scrolls (when zoomed), two fingers pinch. Zoom to about 3x: is the text and math sharp after the pinch ends? (It is blurry *during* the pinch and re-sharpens about a moment later.) Is the ink still exactly on the same letters? Is the ink blurry at 3x (expected, same as S1)?
6. **Snippet:** tap the book snippet. A toast shows `Snippet e4 → book p.3 [...]` and the AI panel shows the anchor. (In the product this would open the reader at that spot.)
7. **AI adds:** tap **AI: add note**, **AI: add swatch** and **AI: add snippet** in the panel. Each appears at once at a fixed spot on the page. **AI: bad element** must show an error and add nothing.
8. **Persistence:** move a few things, write some ink, swipe the app away, reopen it (it reopens on the canvas screen). Everything should be where you left it.
9. **Files:** Files app → On My iPad → learnhub → `artifacts/s6-demo/`. Open `02.canvas.json` (one element per line), `02.ink.png` (your ink alone, on transparent) and `02.ink.json`.
10. **Anything else:** for example the tool picker hiding, a stroke starting on an element getting lost, the page jumping when you start a drag, or the system text loupe appearing.

Known limits of this spike build:
- No editing of text boxes, no delete, no undo for moves (PencilKit undo only covers ink), no z-order controls.
- Text overflow is only marked (red line at the bottom of the box), not fixed.
- To reset the page, delete the app (or the `artifacts/s6-demo` folder in Files) and reopen it.
