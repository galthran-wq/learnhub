# S1 on-device check: Pencil on the scrolling PDF (about 10 minutes)

Install the `learnhub-unsigned-ipa` artifact from the green S1 run (see [S1-RESULTS.md](S1-RESULTS.md) for the run link) as described in [INSTALL.md](INSTALL.md). The app opens the generated 320-page `book`. Use the **Document** menu (top right) to switch to `thinkpython2`, a real 244-page book, or to `sample`.

Write down pass, fail or a short note for each item. A rough "felt fine" or "felt laggy when…" is enough.

1. **Latency:** write a few lines of normal handwriting on page 1. Does the ink keep up with the Pencil tip, like Apple Notes or Goodnotes? Is there any visible gap or lag?
2. **Palm rejection:** rest your palm on the screen while you write. Do you get stray marks, or does the page scroll under your hand?
3. **Fingers scroll, Pencil writes:** flick through about 50 pages with one finger, then pinch-zoom with two. A finger should never draw. Starting a stroke with the Pencil should never scroll the page.
4. **Writing while scrolled:** stop on a page halfway down so that two pages are visible, and write across the gap between them. Each page should keep its own part of the stroke, with nothing lost and nothing jumping.
5. **Writing while zoomed (A/B):** pinch to about 3–4× and write small text twice: once with **"Sharp zoom ink"** (top left) off, the default, and once with it on.
   - Off: is the ink under the Pencil tip while you write? How blurry is it compared with the PDF text?
   - On: is the ink sharp? Does the stroke you're drawing show up under the tip, or is it displaced, missing until you lift, or jumping when you lift?
   - In both cases, zoom out and back in: is anything blurry or misplaced, or does anything flicker?
6. **Ink stays put:** write on page 2, scroll to page 100 and back. Is the ink in the same spot on the page and still crisp?
7. **Tool picker:** try the pen, marker, pencil and eraser, plus a colour and a width change. Erase part of a stroke. Did each tool behave as you expected?
8. **Pencil gestures:** if your Pencil supports them, double-tap (Pencil 2 or Pro) or squeeze (Pro). Does double-tap switch to the eraser and back? Does squeeze show the palette?
9. **Survives relaunch:** write on 3 different pages. Swipe the app away in the app switcher, then reopen it. Is all the ink still there, and in the same places?
10. **Fast scroll with ink:** flick hard through the whole book. Are there stutters, blank pages, or ink that appears late compared with the page text?
11. **Anything else that felt off,** such as the first stroke being lost, the system text selection or loupe popping up, the tool picker hiding, or the app getting slow after a lot of ink.

Known limits of this spike build:
- There's no undo button. Use the eraser instead.
- Text selection is off while ink is enabled, because the view runs in PDFKit markup mode.
- The app has no visible "saved" indicator. Ink saves itself right after each stroke; the PNG follows about 0.5 s later.
- To look at the saved files, open the Files app → On My iPad → learnhub → `ink/<book>/`. Each page has a `.pkdrawing`, an `.ink.png` and an `.ink.json`. Open a PNG and compare it with what you wrote, including your thinnest pen.
