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

## Tell me
- Pencil feel, zoom sharpness (with and without "Sharp zoom ink"), scroll smoothness.
- Select vs draw: is "Pencil writes, finger long-press selects" right, or should the Pencil select by default?
- Anything that looked wrong, with a screenshot.
