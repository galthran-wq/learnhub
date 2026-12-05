# 03: Reader and ink

Decisions: [0002](../decisions/0002-native-ipad-reader.md), [0005](../decisions/0005-quote-anchors.md), [0006](../decisions/0006-ink-storage.md), [0010](../decisions/0010-no-approval-git-undo.md)
Research: [ipad-platform-and-ink](../research/2026-12-03-ipad-platform-and-ink.md), [reader agent tools](../research/2026-12-03-prior-art-reader-agent-tools.md)

> **Superseded on the iPad by [0023](../decisions/0023-ipad-app-is-the-web-app.md) (2026-12-05):** the iPad runs the same pdf.js reader as the PC, in the web app; only the ink is native (a PencilKit layer per scroll container over the web view, same files as below). The native-reader parts of this section are history.

There are two readers with one behaviour: a **native reader on the iPad** (PDFKit + PencilKit) and a **web reader on the PC** (pdf.js). Both read and write the same files.

## Requirements (both readers)
- **Tabs:** several sources (and artifacts) open at once; tabs are restored per project.
- **Continuous scroll** and zoom.
- **Select text, then:**
  - highlight (colours);
  - comment;
  - "ask AI about this", which sends the selection with its quote, prefix and suffix to the chat.
- **Annotation list** per source and per project: filter by colour or author, jump on tap. This is the old Acrobat comments panel.
- **AI highlights** are visually distinct (style or badge) and can be removed with one tap.
- **Back stack:** every jump (from the AI, a citation link or the list) can be undone with "← back". It stores page numbers (PDFKit's saved positions drifted by pages in S4).
- **Attached artifacts** appear as margin markers at their anchor; tap to open.
- **Keyboard first on iPad:** shortcuts for highlight, comment, ask AI, next/previous annotation, back, switching tabs.

| Shortcut | Action |
|---|---|
| ⌘↓ / ⌘↑ | next / previous page |
| ⌘[ | back |
| ⌘⇧H | highlight the selection (⌘H is the system Home shortcut) |
| ⌘J | ask AI about the selection |
| ⌘L | focus the chat input; again to return to the reader |
| ⌘\\ | show or hide the side panel |
| Esc | return to the reader (unverified in the simulator) |

## iPad only: ink
- Write **directly on the PDF while it scrolls and zooms**, like Goodnotes, through PencilKit on each page (`PDFPageOverlayViewProvider`).
- The Pencil draws and fingers scroll. Palm rejection comes from the system.
- PencilKit tool picker; Pencil double-tap and squeeze switch tools.
- The same ink canvas is available on artifact ink pages.
- **Text selection must still work** for highlights. PDFKit turns selection off while the Pencil can draw (markup mode), so the reader provides its own selection gesture (finger or trackpad) or a mode switch (spike S1; see [09](09-open-questions.md)).
- **Ink stays sharp when zoomed in.** If sharp rendering conflicts with live strokes, the page re-renders sharp after the Pencil lifts (spike S1).
- On save, the app writes `.pkdrawing` and `.ink.png` ([02 §Ink](02-workspace-and-formats.md)) and syncs them to the server.

## Highlights vs ink
- **A highlight is text data:** a quote in `annotations/*.jsonl`. It appears in the list, is searchable, the AI can read it, and it works on both readers.
- **Ink is a drawing:** the app doesn't know which text is under it.
- **To highlight,** select text (with a finger, the Pencil or the trackpad), then tap "highlight". The Pencil marker makes **ink only** for now.
- Later, maybe: a marker stroke over text also creates a text highlight. See [09](09-open-questions.md).

## PC: ink read-only
Each pdf.js page is a stack of layers (bottom to top):
1. the rendered PDF page;
2. the text layer (invisible, for selection);
3. highlights and comments (interactive);
4. the ink image from the iPad: `*.ink.png` (pixel-identical, rendered by PencilKit). It is positioned in page units and scaled with zoom, and clicks pass through it.

## Reader interface (implemented by both readers)
| Call | Direction | Purpose |
|---|---|---|
| `view_state()` | server → reader → server | current source, page, zoom, visible pages, selection |
| `navigate(source, page?, annotation?, quote?)` | server → reader | jump, and push onto the back stack |
| `render_annotations(source)` | reader ← files | draw annotations from `annotations/<source>.jsonl`, turning quotes into rectangles locally |
| `back()` | server → reader | pop the back stack |
| `pageChanged / selectionChanged / highlightAdded / on_ink_saved` | reader → panels and server | user events (selection is debounced) |

Turning a quote into rectangles on screen:
- **iPad:** `page.string` + the shared normalizer + `page.selection(for: NSRange)`, with per-line segments merged. Never use `findString` or `characterBounds` (spike S2).
- **PC:** rectangles from pdf.js glyph geometry (not text-layer DOM rects), with the same normalizer.
- Both fall back to the cached `rects`.
- "Ask AI about this" puts a quote card (text, page, prefix, suffix) in the chat, which is attached to the next message.

## Risks
The riskiest parts are verified first by spikes **S1** (live ink on a scrolling PDF), **S2** (PDFKit and pdf.js geometry and quote parity) and **S4** (the native reader + web panel shell). Pass/fail checks are in [08](08-roadmap.md).
