# iPad app v1: what to try on the device

About 20 minutes. Install the `learnhub-unsigned-ipa` artifact with Sideloadly ([INSTALL.md](INSTALL.md)).

## 1. Log in
1. Open learnhub. The server field shows `https://learnhub.5.9.39.154.sslip.io`; leave it.
2. Enter your password and, if TOTP is set up on the server, the 6-digit code from your authenticator app. Tap **Log in**.
3. You stay logged in (the token is in the Keychain, valid for 180 days of use). To check or revoke it from the PC: sessions on the server (`GET /api/auth/sessions`, or `python -m learnhub.admin sessions`). **Log out** is under the person icon on the projects screen, or ⋯ in the workspace.

## 2. A book
4. Pick or create a project (+). Tap **Upload PDF** and choose a textbook from Files. It shows "Processing…" and then its page count.
5. Tap the book. The first open downloads it once; reopening is instant.

## 3. Read, highlight, write
6. Scroll with a finger, pinch to zoom. Is scrolling smooth with ink on pages?
7. **Write with the Pencil** straight on the page, at 1× and zoomed in. Does it feel right? Is the ink sharp when zoomed? Try ⋯ → **Sharp zoom ink** and compare.
8. **Select text:** long-press a word with a finger, then drag. Lift: the menu offers Highlight, Comment, Ask tutor, New note, Copy. Highlight something and comment on something else.
9. Tap a highlight: change its colour, edit the comment, delete one.
10. The **Pencil-mode** button in the bar (pencil tip ↔ text cursor, ⌘⇧D): in "Pencil selects", drag the Pencil over text to select it. Which default do you prefer?
11. The list button: annotations (filter by colour or author, tap to jump), bookmarks, contents. Bookmark a page with the bookmark button.
12. Open the same book in the browser on the PC: your highlights and ink are there (ink after a few seconds; the cloud button in the bar shows anything still waiting to upload).

## 4. Panes and the tutor
13. The **second-pane** button: a second pane opens next to the reader. Use its header to pick another book, a note, a map or a collection; drag the divider; swap sides. Close and reopen the project: the layout comes back.
14. The **chat** button opens the chat panel. Select a passage → **Ask tutor**: the quote appears in the chat. Ask something about it: the tutor should move your view, highlight (purple underline) and draw arrows or margin notes. ⋯ → **Clear tutor marks** removes the drawings.
15. Ask for a walkthrough: the "Step 1 of N ‹ › ×" control over the page drives it.
16. Select a passage → **New note**: a note pinned to it opens in the other pane. Tap a link to the book inside a note or the chat: it opens in the other pane. The ↩ pill in the bar takes you back after any jump.

## 5. Keyboard (if you use one)
17. ⌘↓/⌘↑ pages, ⌘[ back, ⌘⇧H highlight, ⌘J ask tutor, ⌘L into the chat and back, ⌘\\ chat panel, Esc out of the chat input.

## 6. Network
18. Turn on Airplane mode, highlight and write, then turn it off: everything uploads by itself (the cloud button goes back to a tick).

## 7. Pencil on notes (about 10 minutes)
Open a note in a pane: the pane picker → Notes, or select a passage → **New note**. Note pass, fail or a short remark for each item.

19. **Feel:** write with the Pencil over the text and in the blank space below it. Do latency and smoothness feel like writing on a book page?
20. **Pencil vs finger:**
    - A finger tap places the caret and the keyboard types there. A finger double-tap or long press selects a word. A finger swipe scrolls.
    - A finger never draws.
    - The Pencil never moves the caret, never selects text and never scrolls.
21. **Scribble off:** writing over the text with the Pencil stays ink. It never turns into typed text, even with Settings → Apple Pencil → Scribble on.
22. **Scrolling:** flick fast through a note with ink on it. Does the ink ever lag behind the text, even for a frame?
23. **Zoom:** pinch to about 3×. Is the ink sharp and still on the same letters?
24. **Lasso:** pick the lasso in the tool palette, circle some strokes and drag them elsewhere. Do they move? Is the palette still there to switch back to the pen? Close and reopen the note: are they still where you put them? (While the lasso is picked, fingers don't edit the text; that is intended.)
25. **Same palette as the book:** pick a highlighter on a book page, then write on the note: same tool. ⌘⇧D (or the Pencil-mode button) → "Pencil selects": the palette hides, the Pencil selects text in the note and draws nothing. ⌘⇧D again: the Pencil writes.
26. **Text grows above the ink:** type a few new lines above a drawing. The text moves down, the ink stays where it was (0017). Is that acceptable with the lasso to fix it up?
27. **Rotate and Split View:** rotate the iPad, drag the pane divider, put the app in Split View. The note re-fits the width and the ink stays on the same words.
28. **Keyboard:** does the tool palette stay usable while the keyboard is up?
29. **PNG render time:** write a long note (several screens of ink, or ink far down a long note), stop, and watch the cloud button in the bar: how long until it goes back to the tick? Then open the note on the PC: the ink is there, on the same words. (The simulator needed 1.5–6 s for a 2160 × 10638 px PNG; report the device's time and whether anything stutters meanwhile.)
30. **Files:** on the server, the note's folder has `<note>.pkdrawing`, `<note>.ink.png` and `<note>.ink.json` next to `<note>.md`. Erase all the ink on a note: the three files go away.

## Tell me
- Pencil feel, zoom sharpness (with and without "Sharp zoom ink"), scroll smoothness.
- Notes: items 19–30, especially the lasso (24), Scribble (21) and the PNG time (29).
- Select vs draw: is "Pencil writes, finger long-press selects" right, or should the Pencil select by default?
- Anything that looked wrong, with a screenshot.
