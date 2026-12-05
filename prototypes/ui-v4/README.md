# UI prototype v4: minimal workspace

Clickable design prototype for the learnhub redesign, at **http://5.9.39.154:8090/ui-v4/**.

It's static HTML, CSS and JS modules, with no build step. pdf.js, lucide, Mermaid and Excalidraw load from CDNs. The tutor is scripted and nothing is saved, so a reload resets everything.

The books are `../books/*.pdf`, which are gitignored and never committed:
- `thinkpython2.pdf`, `thinkstats2.pdf`, `thinkbayes.pdf` and `thinkdsp.pdf`
- all by Allen B. Downey, CC BY-NC, from greenteapress.com

**Dev switches** are outside the design: the dashed `dev` chip at the bottom left, or URL parameters.
- `?ipad=1`: touch sizes (44 pt) and the Pencil tools
- `&portrait=1`: an 820 px iPad-portrait frame
- `?chat=closed` and `?chat=float`: the tutor's starting state

## What to try

1. **Focus reading.** The page opens with no toolbar.
   - Move the pointer to the top edge (or tap the page in iPad mode) to show the reader controls: Contents, ← Back, page field, View, Tutor.
   - The page field shows the **printed** page number ("p. 17", with "39 / 244" beside it).
   - Scroll to see the page and zoom readout appear briefly at the bottom right.
2. **Keys.** Press `?` for the full list.
   - `G` go to page, `C` contents and highlights, `V` view menu, `B` bookmark.
   - `F` full screen, `Esc` to leave.
   - `T` tutor, `/` ask about this page.
   - Tabs: `Alt+1–9`, `Alt+[ ]`, `Alt+W`. On the iPad: `⌘1–9`, `Ctrl+Tab`, `⌘⇧[ ]`, `⌘W`.
3. **⌘K / Ctrl+K.**
   - Fuzzy search over files and commands, with hotkey hints. Try "swi", "split", "voice", "bkm" or "17".
   - `⌘↵` opens the chosen file beside the current one (split).
   - "Go to page…" also lists the sections.
4. **Tabs.**
   - Drag a tab to reorder it.
   - Drag a tab onto the right half of the page to **split**. The divider has swap and close buttons and keeps each pane at least 320 px wide.
   - "Open beside" in ⌘K and in the ⋯ menus opens a picker; it no longer duplicates the book.
5. **View menu (V):** zoom, fit width or page, single or two-up (with the cover page alone), scroll or pages, bookmarks, full screen.
6. **Highlights.**
   - Select text to get colours, Comment, New note, Ask tutor and Copy.
   - Click a highlight for its box: colour, comment, and the equal-weight buttons New note, Ask and Delete. Delete has an undo toast.
7. **Margin notes never cover the text.**
   - With the tutor closed (`?chat=closed`), notes and comments are cards in the margin.
   - With the tutor docked, in split or on the iPad, they become small markers in the page's own white margin, and a tap opens them.
8. **Walkthrough.**
   - The step pill above the back pill is the only control: `‹ ›` and End walkthrough.
   - Each step appears as a quiet divider in the chat and moves the book.
9. **Tutor chat.**
   - The header holds only `‹ Chats`, the title, new chat and close. The model chip and the voice button sit by the composer.
   - Tool calls collapse to one line, e.g. "Looked at pp. 17–18 · highlighted 1 passage"; click it to expand.
   - Page chips use printed numbers and open the passage, which leaves a back pill.
   - Send "Why does int(3.99) give 3?". While it streams, type "keep it short" and press Enter to **steer**: it shows as Queued, then Read.
   - The model menu shows prices and spending ("$0.06 today").
10. **Floating tutor.**
    - Drag the docked header leftwards to tear the panel off, or press `Alt+D`.
    - Drag it, resize it from the corner, minimise it to a pill, or dock it again.
    - A floating panel moves out of the way of a passage the tutor highlights.
11. **Voice.**
    - The voice button replaces the composer with an animated orb that reacts to simulated audio: listening while you talk, thinking, then speaking.
    - Mute and End sit beside the orb. Tap the orb to interrupt the tutor.
    - The transcript goes into the chat.
12. **Home** (the grid icon, or `Alt+1`).
    - A "Continue reading" card comes first.
    - Below it: book covers rendered with pdf.js, note and folder cards, maps and collections.
    - There's one **+ New** menu, and ⋯ on each item for Open beside, Rename, Move and Delete.
13. **Project switcher.** Click "Think Python ▾" for the projects, All projects, New project, Rename, Settings and Log out.
14. **Settings** (`⌘,` or Ctrl+,):
    - **Voice:** Tutor voice (cascade) or Phonic, the voice with samples, speed, language, interrupting and captions, and a test call.
    - Tutor, Reader and Account stay small.
15. **iPad** (`?ipad=1`):
    - 44 pt targets, and a tap on the page shows the controls.
    - The Pencil button (or `P`) turns on the compact **Pencil strip**: pen, highlighter, eraser, lasso and select-text, four colours and Done.
    - The selected tool's options appear in a small capsule underneath, and undo/redo in a capsule at the top left.
    - The mouse stands in for the Pencil; a finger scrolls.
    - Simulated Pencil gestures: `D` for double-tap (eraser and back) and `S` for squeeze (a tool palette at the pointer).
16. **iPad portrait** (`?ipad=1&portrait=1`, or any window under 900 px): the tutor becomes a **bottom sheet**. Drag the grabber to resize it, or drag it down to close.
17. **Notes and maps.**
    - The note is a calm document with a pinned-passage chip and a Mermaid diagram.
    - The map is Excalidraw with boxes linked to passages. "Link to passage" sits inside Excalidraw's own chrome, and the raw URL popover is hidden.

## Where every removed or moved control went

| Today (current app and both audits) | In v4 |
|---|---|
| Permanent reader toolbar with 13–14 controls | No toolbar by default. One capsule appears on demand (top edge, tap or a key) with Contents, ← Back, ‹ page ›, View and Tutor |
| House icon plus a switcher reading "Home" (both mean the project's home) | One Home tab, a grid icon pinned first (`Alt+1`) |
| No project name, no way to the project list, no Log out or Settings | "Think Python ▾" on Home: projects, All projects, New, Rename, Settings and Log out. Also in ⌘K |
| View switcher dropdown in the pane bar | Tabs, plus ⌘K to open or switch to any file |
| Contents button, Highlights button and tabs inside the panel | One Contents button (`C`) with the Contents and Highlights tabs inside |
| Zoom − % + always visible | View menu (`V`), `⌘±`, pinch. The readout shows briefly while scrolling |
| Layout button (Auto, Single, Two-up, Cover, Scroll, Pages) | View menu |
| Bookmarks button | View menu ("Bookmark this page" `B`, plus the bookmark list) and ⌘K. A ribbon marks bookmarked pages |
| Page field showing the PDF index ("120 / 244") | Printed label in the field ("p. 98"), with the index beside it. Chips, bookmarks, back pill and contents use printed numbers too |
| Back pill only (it fades after 9 s) | Back pill plus a persistent ← Back in the capsule (`Alt+←`) |
| Split button, and per-pane Swap and Close on both bars | Drag a tab to the right half, ⌘K "Open beside…" or `Alt+\`. Swap and close live on the divider handle |
| Split opens a copy of the same book | Split opens a picker |
| Tutor toggle in the pane bar | Tutor in the reader capsule, `T`, ⌘K, and "Resume chat" on Home |
| Chat header: history clock, title, model picker, phone, "New chat" text button, × | `‹ Chats`, title, new-chat icon, ×. Floating adds dock and minimise |
| Model picker in the header | Model chip by the composer; its menu shows prices and spending |
| Voice (phone) button in the header | Voice button by the composer, `Alt+V`, ⌘K, and the test call in Settings |
| Walkthrough: "Next" suggestion chip, in-chat Back / Next / Stop, and the reader pill | The reader's step pill only (`‹`, `›`, End walkthrough). Steps show as dividers in the chat |
| Tool lines with internals ("Switched mode, read the contents…", "Suggested replies") | One summary line ("Looked at pp. 17–18 · highlighted 1 passage") that expands |
| Note cards over the text in narrow margins | Markers in the page's own margin; a tap opens them |
| Highlight comment visible only on hover | A comment card in the margin, or a yellow marker |
| Highlight box: "Expand into note", violet "Ask tutor" link, grey "Delete" | Three equal buttons with icons (New note, Ask, Delete), with an undo toast. "New note" is used everywhere |
| Home: "Upload PDF" twice, blank book cards, a permanent help paragraph, an empty Collections section | One **+ New** menu, an "Add book" tile, rendered covers, no help text, and Collections as one card |
| No rename or delete anywhere | ⋯ on every Home item and every chat in history: Rename, Delete (with undo), Open beside, Move |
| The current iPad top bar (cloud, pen, highlighter, contents, bookmark, split, chat, ⋯) | The tab bar only. The Pencil strip appears only in Pencil mode, and everything else is in ⌘K or the capsule |
| The iPad's full PencilKit palette (busy floating toolbar) | Compact strip: 5 tools, 4 colours, an options capsule for the selected tool, and an undo capsule |
| Map: app Link, Mermaid and Σ bar plus Excalidraw's toolbar and the raw-link popover | Excalidraw's chrome only, with "Link to passage" inside it. No raw URL popover, no library button, no desktop hint |
| Toasts at the bottom centre (they collide with the pills) | Toasts at the top centre |
| `stone-400` text (2.5:1) | Nothing lighter than `stone-500`. Type scale 12 / 14 / 16 / 20 / 28. One quote style (serif with a coloured bar) |

## Open questions

1. **Showing the reader controls.** Is "pointer at the top edge, a tap or a key" enough, or do you want a tiny always-visible page number in a corner?
2. **Tutor toggle when the reader controls are hidden.** Today it's `T`, the capsule and ⌘K. Do you also want a small floating ✦ button at the bottom right?
3. **Tabs.** Should Home be a pinned tab, so `Alt+1` is Home, or a separate button so that `Alt+1` is the first file?
4. **Split.** Is drag-to-right-half plus "Open beside" enough? Should a split stay paired in the tab bar, as here, or collapse into one tab?
5. **Floating tutor.** Is tearing off the docked panel by dragging its header the right gesture, next to `Alt+D`? Should a floating panel remember its size per book?
6. **Voice orb.** Keep it in the tutor panel, as here, or make it a large centred overlay over the book like ChatGPT?
7. **Book covers.** Page 1 of these books is a plain half-title, so the prototype draws a typographic cover whenever page 1 is nearly blank. Is that acceptable, or do you prefer the raw page 1 or a picked page?
8. **Pencil strip contents.** Pen, highlighter, eraser, lasso, select-text and 4 colours. Should a highlighter stroke over text become a real highlight (marked "later" in the MVP)? Should shapes or a ruler be in the strip?
9. **Pencil gestures.** Double-tap toggles the eraser; squeeze opens a tool palette at the tip. Is that what you want?
10. **Margin notes.** Cards beside the page when there's room, markers otherwise. Should comments also live there, or only as a glyph on the highlight?
11. **Settings scope.** Only Voice, Tutor (default model, spending, fade tutor marks), Reader defaults and Account. Is anything missing that you'd actually change?
12. **Voice setup default.** Tutor voice (cascade) is the default and Phonic is marked experimental, per decision 0022. Do you agree?

## Prototype limits

- Scripted tutor and voice (no audio); nothing persists.
- Upload, log out and the other projects are simulated.
- Ink is a simple canvas; the real iPad uses the native Pencil layer.
- Needs network access for the CDNs.
