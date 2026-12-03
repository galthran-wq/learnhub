# S4 on-device check (real iPad + hardware keyboard)

Install the `learnhub-unsigned-ipa` artifact from a green `ipad` run on branch `spike/s4-shell`, for example https://github.com/galthran-wq/learnhub/actions/runs/47207497941 (see [INSTALL.md](INSTALL.md)).
You need a hardware keyboard (Magic Keyboard, Smart Keyboard or Bluetooth). The status line at the bottom-left of the PDF shows `page N/12 · focus=… · back=…`. Each item takes 1–3 minutes.

1. **Reader shortcuts when the web panel is not focused.**
   - Tap the PDF once and hold ⌘. The shortcut overlay should list Next/Previous page, Back, Highlight selection, Ask AI about selection, Focus chat and Toggle panel.
   - Press ⌘↓ twice, then ⌘↑ once. The page counter should go +2, then −1.
   - Press **Page Down**. Expected: next page. This was not testable in the simulator.
   - Tap **Navigate p.8** in the right panel, then press ⌘[. You should be back on the previous page.
   - Expected: each press acts exactly once, with no double page turns and no beep.
2. **Focus handoff to the chat and back.**
   - Press ⌘L. The chat input gets a blue focus ring and the status line says `focus=web`.
     - Does only the small shortcut bar appear, or the full on-screen keyboard?
   - Type `hello` and press Enter. The message appears in the chat.
   - Press ⌘↓. The **page must not change**; the caret moves instead.
   - Press **Esc**. Expected: the focus ring disappears, `focus=reader`, and ⌘↓ turns pages again. This could not be verified in the simulator.
   - If Esc does nothing, check whether ⌘L brings you back to the reader instead.
3. **Ask AI, latency on hardware, window sizes.**
   - Select a sentence in the PDF with your finger and press ⌘J. A yellow quote card with that sentence appears in the chat.
   - Press ⌘⇧H with a selection. The selection gets a yellow highlight.
   - Tap **Bench x60** in the panel and wait about 1 minute. Read the `bench:` line under the status line, which looks like `paced n=180: p50=… p95=…`.
     - Report both p95 numbers. On the CI simulator, paced p95 was 89–173 ms because of slow CPU rendering. The goal is < 100 ms.
   - Optional:
     - Rotate to landscape.
     - Try Split View or a Stage Manager window.
     - Drag the grey divider.
     - Press ⌘\ twice.
     - Note any layout or safe-area glitches.

Report back: which steps failed, the bench line, and a screenshot if something looks wrong.
