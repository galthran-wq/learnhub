# S4 on-device check (real iPad + hardware keyboard)

Install the `learnhub-unsigned-ipa` artifact from a green `ipad` run on branch `spike/s4-shell` (see [INSTALL.md](INSTALL.md)).
You need a hardware keyboard (Magic Keyboard, Smart Keyboard or Bluetooth). Each item takes about a minute.

1. **Reader shortcuts with no web focus.** Tap the PDF once. Hold ⌘: the shortcut overlay should list *Next page, Previous page, Back, Highlight selection, Ask AI about selection, Focus chat, Toggle panel*.
   Press ⌘↓ twice, ⌘↑ once: the page counter in the bottom-left status line changes by +2, then −1.
   Tap **Navigate p.8** in the right panel, then press ⌘[: you are back on the previous page.
   Expected: every press acts once (no double page turns, no system beep).
2. **Focus handoff to the chat and back.** Press ⌘L: the chat input at the bottom of the right panel gets a blue focus ring, and the status line says `focus=web`.
   Type `hello` and press Enter: the message appears in the chat. Press ⌘↓: the **page must not change** (the caret moves instead).
   Press Esc: the focus ring disappears, the status line says `focus=reader`, and ⌘↓ turns the page again.
   Also check: with the input focused, does the iPad show only the small shortcut bar (not the full on-screen keyboard)?
3. **Selection → Ask AI, and Stage Manager / Split View.** Select a sentence in the PDF with your finger (long-press, then drag the handles), press ⌘J: a yellow quote card with that sentence appears in the chat.
   Press ⌘⇧H with a selection: it gets a yellow highlight. (Plain ⌘H is iPadOS "Home"; note if anything else is grabbed by the system.)
   Optional: put the app in Split View or a Stage Manager window, drag the grey divider to resize the panel, press ⌘\ twice (collapse/expand). Note any layout or safe-area glitches.

Report back: which steps failed, and a screenshot if something looks wrong.
