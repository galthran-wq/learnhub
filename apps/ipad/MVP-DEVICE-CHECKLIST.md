# iPad app (the web app with native Pencil ink): what to try on the device

About 25 minutes. Install the `learnhub-unsigned-ipa` artifact with Sideloadly ([INSTALL.md](INSTALL.md)). The app is the web app you use on the PC, full screen (decision [0023](../../docs/decisions/0023-ipad-app-is-the-web-app.md)); the only native parts are the login, the Pencil ink and the voice call's audio. Note pass, fail or a short remark for each item, with a screenshot when something looks wrong.

## 1. Log in, and it looks like the PC
1. Open learnhub. The native login shows the server `https://learnhub.5.9.39.154.sslip.io`; enter your password and, if set up, the authenticator code.
2. The web app's home appears: your projects, as on the PC. **No black native bar, no native buttons.** The top of the screen is the web app's own bar.
3. Close the app (swipe it away) and reopen it: you are still logged in, straight into the web app.
4. Open a project, then a book: the **pdf.js reader** in a tab, the same toolbar as on the PC (contents, highlights, page field, zoom, layout, bookmarks). No Pencil strip yet: it comes up when you use the Pencil (item 15).

## 2. The reader
5. Scroll with a finger; fling fast. Smooth?
6. **Pinch** with two fingers on the pages: the book zooms about your fingers. The % in the toolbar follows. Tap the % to fit again.
6a. **Zoom out** slowly and fast, down to the smallest, then back to fit; hold your fingers still mid-pinch for a second. No page ever blinks or goes white (pages that come into view show a soft preview, then sharpen), and nothing re-renders while your fingers are down.
7. Layout menu: **Two-up** (spreads), **Book cover**, then **Pages** (flip with a swipe, ← →, the page edges). All as on the PC.
8. Tabs and split, as on the PC: open a note in a second tab, drag a tab to the right half (or ⌘K → Open beside), drag the divider, swap and close from the divider. Open the chat; try it floating. Full screen (⌘K → Full screen, or F on a keyboard): the status bar hides; the Pencil strip stays. With a keyboard: ⌘1–9, Ctrl+Tab, ⌘⇧[ / ], ⌘W switch and close tabs.

## 3. Pencil ink on PDF pages (the main thing)
9. **Feel:** write with the Pencil straight on a page, at fit and zoomed in. Latency as good as the old app or better?
10. **Sharp at every zoom:** write at fit, then pinch to about 3×: is the ink as crisp as the text, not blurry? Write at 3× and zoom back out.
10a. **Ink while zooming out:** with ink on several pages, pinch out to the smallest zoom and back. The ink stays visible and on its words the whole time, on every page that comes into view, also in two-up and Pages.
11. **Stays on the text:** with ink on several pages, scroll slowly, fling, pinch, switch to two-up and to Pages and flip. Does the ink ever leave its words, even for a frame?
12. **Two panes:** the same book (or two books) in both panes: write in each. Ink stays in its pane (clipped at the pane edges) and on its page.
13. **Old ink:** pages you wrote on with the old app show their ink, in the same places.
14. **PC:** open the same page on the PC: your ink is there, on the same words (after a few seconds).

## 4. The Pencil tools (Goodnotes layout)
15. **Only while you use the Pencil:** with fingers only, no strip and no undo capsule. Touch the screen with the Pencil, or hover it just above the screen (M2 iPads and later), or double-tap / squeeze it: a compact strip floats at the top of the page (**pen, highlighter, eraser, lasso, Select text**, four colours and **Done**) with a small **undo / redo** capsule at the top left. No Apple tool palette. Put the Pencil down for about 25 s: both go away. **Done** hides them at once (the Pencil keeps writing); they come back the next time you pick the Pencil up. The pen button in the reader's capsule (tap near the top) opens the strip by hand.
16. Tap the selected pen again: a small capsule under the strip with **3 sizes**. Same for the highlighter (its own 4 colours in the strip). The eraser's capsule: **Whole strokes / Partial**. Pick some, write, check.
17. **Undo / redo** in the capsule: undo a stroke, an erase and a lasso move; redo them. Zoom in between: undo still works.
18. **Lasso:** pick it, circle some strokes, drag them (also onto the next page). They move and stay after reopening the book. While the lasso is picked, fingers don't scroll that pane (intended).
19. **Pencil double-tap** (2nd-gen Pencil) or **squeeze** (Pencil Pro): it does what Settings → Apple Pencil says: switch to the eraser and back, switch to the previous tool, or open the colour capsule.
20. **Pencil taps** on the toolbar, menus and the chat work like taps (the Pencil presses buttons; it doesn't draw there).

## 5. Selecting text: all three ways
21. **Trackpad or mouse** (Magic Keyboard): click-drag over a sentence selects it; double-click selects a word. The selection menu appears (Highlight, New note, Ask tutor). **Ask tutor** puts the quote in the chat. The pointer never draws.
22. **Pencil:** pick **Select text** in the strip (or press ⌘⇧D on a keyboard). Drag the Pencil over a sentence: it is selected, and the same menu appears. ⌘⇧D again goes back to the pen.
23. **Finger:** long-press a word, then drag the handles: selected, same menu. A plain finger swipe scrolls and never selects or draws.

## 6. Notes
24. Open a note in a pane. Fingers: tap to place the caret, type, double-tap to select, swipe to scroll. The Pencil never moves the caret, never selects, never turns into typed text (Scribble stays off).
25. Write on the note with the Pencil over the text and below it. The note keeps writing room below the ink. Fling: the ink stays on its words.
26. Type new lines above a drawing: the text moves down, the ink stays where it was (0017).
27. The note's ink on the PC: same place.

## 7. Voice and the rest
27a. **Keyboard:** tap the chat's message box with a hardware keyboard or the Pencil attached (the compact bar with the language, arrows and mic at the bottom) and with the full on-screen keyboard. A walkthrough's step pill, "Back to p. N" and the floating chat stay above it, readable and tappable.
28. **Voice:** start a call in the chat (the phone button). You hear the tutor, it hears you, no echo; hang up. Plug in or unplug headphones during a call: audio follows.
29. **Maps:** open a map (once the map fix has landed): it renders and edits as on the PC.
30. **Rotate, Split View, Stage Manager:** the layout refits; ink stays on its words.
31. **Offline:** Airplane mode, write on a page, turn it off: the ink uploads by itself (check on the PC).
32. **Log out** (projects page): the native login comes back.

## Tell me
- Items 9–11 (feel, sharpness, alignment) above all.
- Whether the tools layout (15–16) is right, and what's missing.
- Which selection way you'd use (21–23), and anything that stopped working compared with the PC.
