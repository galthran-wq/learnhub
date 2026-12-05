# UI prototype v4: minimal workspace

Clickable design prototype for the learnhub redesign, at **http://5.9.39.154:8090/ui-v4/**.

It's static HTML, CSS and JS modules, with no build step. pdf.js, lucide, Mermaid and Excalidraw load from CDNs. The tutor is scripted and nothing is saved, so a reload resets everything.

The books are `../books/*.pdf`, which are gitignored and never committed:
- `thinkpython2.pdf`, `thinkstats2.pdf`, `thinkbayes.pdf` and `thinkdsp.pdf`
- all by Allen B. Downey, CC BY-NC, from greenteapress.com

**Dev switches** are outside the design: the dashed `dev` chip at the bottom left, or URL parameters.
- `?accent=ink|teal|terracotta|forest|slate`: the accent colour (ink is the default). The dev chip switches it live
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
   - Tabs: `Alt+1–9`, `Alt+[ ]`, `Alt+W`. On the iPad: `⌘1–9`, `Ctrl+Tab`, `⌘⇧[ ]`, `⌘W`. These are for tabs only; Home is the grid button at the far left of the tab bar.
3. **⌘K / Ctrl+K.**
   - Fuzzy search over files and commands, with hotkey hints. Try "swi", "split", "voice", "bkm" or "17".
   - `⌘↵` opens the chosen file beside the current one (split).
   - "Go to page…" also lists the sections.
4. **Tabs.**
   - Home isn't a tab: it's the small grid button at the far left.
   - Drag a tab to reorder it.
   - Drag a tab onto the right half of the page to **split**. The divider is a thin line. Hover over it (PC), or tap or long-press it (touch), to show swap and close. Each pane stays at least 320 px wide.
   - "Open beside" in ⌘K and in the ⋯ menus opens a picker; it no longer duplicates the book.
5. **View menu (V):** zoom, fit width or page, single or two-up (with the cover page alone), scroll or pages, bookmarks, full screen.
   - **Smooth zoom:** pinch, Ctrl/⌘ + wheel, `⌘±` and the View menu steps all zoom around the pointer (or the centre) without a blank flash. See "Smooth zoom" below.
6. **Highlights.** Both panels are one compact 32 px row: small inline colour dots, icon buttons with tooltips, and a short label only on the primary **Ask**.
   - Select text: colours · Comment · New note · Copy · **Ask**.
   - Click a highlight: colours · Comment (opens a one-line field under the row) · New note · drag handle · Delete (with undo) · **Ask**.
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
17. **Notes.** A calm document with a pinned-passage chip and a Mermaid diagram.
    - Type `/` at the start of a line or after a space for the block menu: heading, lists, code, quote, Mermaid diagram, link to the page you're reading, divider. Typing filters it (`/mer`); ↑↓ and Enter pick.
18. **Maps** (Excalidraw; there's no manual link tool any more):
    - Open the map beside the book (drag its tab to the right half). Drag a text selection, a row in Highlights, or the ⠿ handle in a highlight's box onto the map: you get a box linked to that passage.
    - Or select a box and use `⌘K` → **Link to current page**. It links to your selection in the other pane if there is one, else to the page showing there.
    - The tutor still makes linked boxes itself. An empty map shows one hint explaining this. Try "+ New → New map".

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
| Map: app Link, Mermaid and Σ bar plus Excalidraw's toolbar and the raw-link popover | Excalidraw's chrome only. Linking is by dropping a passage from the book onto the map, or ⌘K → "Link to current page". No raw URL popover, no library button, no desktop hint |
| Home as tab 1 (first ui-v4 draft) | A separate grid button at the far left; `Alt/⌘+1–9` are tabs only |
| Large selection menu and highlight box with labelled buttons | One compact 32 px icon row, with a label only on "Ask" |
| Swap and close always visible on the split divider | Shown on divider hover (PC), or tap or long-press (touch) |
| Toasts at the bottom centre (they collide with the pills) | Toasts at the top centre |
| `stone-400` text (2.5:1) | Nothing lighter than `stone-500`. Type scale 12 / 14 / 16 / 20 / 28. One quote style (serif with a coloured bar) |

## Open questions

1. **Accent colour.** Which of the five (ink, teal, terracotta, forest, slate blue) do you want? Switch with the dev chip or `?accent=`.
2. **Showing the reader controls.** Is "pointer at the top edge, a tap or a key" enough, or do you want a tiny always-visible page number in a corner?
3. **Tutor toggle when the reader controls are hidden.** Today it's `T`, the capsule and ⌘K. Do you also want a small floating ✦ button at the bottom right?
4. **Split.** Is drag-to-right-half plus "Open beside" enough? Should a split stay paired in the tab bar, as here, or collapse into one tab?
5. **Floating tutor.** Is tearing off the docked panel by dragging its header the right gesture, next to `Alt+D`? Should a floating panel remember its size per book?
6. **Voice orb.** Keep it in the tutor panel, as here, or make it a large centred overlay over the book like ChatGPT?
7. **Book covers.** Page 1 of these books is a plain half-title, so the prototype draws a typographic cover whenever page 1 is nearly blank. Is that acceptable, or do you prefer the raw page 1 or a picked page?
8. **Pencil strip contents.** Pen, highlighter, eraser, lasso, select-text and 4 colours. Should a highlighter stroke over text become a real highlight (marked "later" in the MVP)? Should shapes or a ruler be in the strip?
9. **Pencil gestures.** Double-tap toggles the eraser; squeeze opens a tool palette at the tip. Is that what you want?
10. **Margin notes.** Cards beside the page when there's room, markers otherwise. Should comments also live there, or only as a glyph on the highlight?
11. **Settings scope.** Only Voice, Tutor (default model, spending, fade tutor marks), Reader defaults and Account. Is anything missing that you'd actually change?
12. **Voice setup default.** Tutor voice (cascade) is the default and Phonic is marked experimental, per decision 0022. Do you agree?

## Smooth zoom (technique for the real app)

pdf.js re-rendering on every wheel tick or pinch frame is what makes web zoom clunky. The prototype (`js/reader.js`: `anchorAt`, `previewZoom`, `commitZoom`, `gestureZoom`) splits zoom into a cheap preview and one expensive commit:

1. **Anchor.** When a gesture starts, note the pointer (or pinch midpoint, or the viewport centre for ⌘±) and convert it to *page n plus a fraction (fx, fy) within that page*. Keep that anchor for the whole gesture.
2. **Preview: transform only.** For every wheel, pinch or gesture event, multiply the zoom factor and set `transform: scale(f)` on the page layer, with `transform-origin` at the anchor in layer coordinates (`scrollLeft + x`, `scrollTop + y`). No layout, no pdf.js: the compositor scales the existing bitmaps at 60 fps.
3. **Settle.** About 150 ms after the last event, remove the transform and rebuild the layout at `scale × f` in the same frame. Then set `scrollLeft`/`scrollTop` so the anchor point is back under the pointer: `page.x + fx·page.w − x`, `page.y + fy·page.h − y`.
4. **No blank flash.** When the layout is rebuilt, move each page's old `<canvas>` into the new, larger page box. CSS stretches it, so it's slightly blurry but never empty. pdf.js re-renders the visible pages at the new scale, and each sharp canvas replaces the stale one when it's ready.
5. **Steps animate too.** `⌘±`, the View menu's − / + and Fit width/page use the same preview with `transition: transform 160ms`, then commit when the transition ends (180 ms).
6. **Inputs.**
   - Chrome, Edge and Firefox trackpad pinch arrive as `wheel` with `ctrlKey`. Use the factor `exp(−deltaY · 0.006)` with `deltaY` clamped to ±60, and call `preventDefault` (the listener must be non-passive).
   - Safari's pinch arrives as `gesturestart/gesturechange/gestureend` (use `e.scale`).
   - Touch pinch uses two-finger `touchmove` (non-passive) on a scroller with `touch-action: pan-x pan-y`, so the browser doesn't zoom the whole page.
   - On the iPad the native reader does its own zoom; this technique is for the PC and the full-screen web app.

## Prototype limits

- Scripted tutor and voice (no audio); nothing persists.
- Upload, log out and the other projects are simulated.
- Ink is a simple canvas; the real iPad uses the native Pencil layer.
- Needs network access for the CDNs.
