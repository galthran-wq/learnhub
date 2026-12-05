# 12: Tabs, a floating chat and a full-screen viewer

Status: **accepted 2026-12-05.** Web app (`apps/web`), PC and iPad. Contract changes are in [11](11-mvp-contracts.md) (§Workspace tabs, §iPad bridge).

## Goal
Work with several books, notes and maps open at once and switch between them without a picker; choose where the tutor sits; read edge to edge. Keep the interface minimal: chrome only where it is needed, everything else on hotkeys and in the ⌘K palette.

## Tabs
- **One thin tab bar is the app's only header:** a Home icon at the left (a pinned tab: not closable, not numbered), the open tabs, and one search icon at the right that opens the palette. Nothing else lives in it.
  - Every book, note, map and collection is a tab with an icon, its title and a close × (shown on hover and on the active tab; always with touch).
  - The tab on screen is white and raised. In a split, both shown tabs are white and the focused one has an indigo underline.
  - Touch sizing (40–44 px targets) follows `pointer: coarse`, so it applies in the iPad's full-screen web app too, not only with `?host=ipad`.
- **A tab is one file.** It keeps its own reading position (the reader stays alive while hidden, as before per pane), zoom, layout and back stack. Opening a file that is already open switches to its tab; the palette and links never open a second tab for the same file. "Duplicate in split" (the tab's menu, or the palette) is the only way to get a second tab of one book, for reading two places side by side.
- **Opening:** ⌘K (Ctrl+K) or the search icon opens the palette over the app. Picking a file opens it as a new tab after the current one, or switches to its tab. Picking from Home opens the file in the side where Home is shown.
- **Reordering:** drag a tab along the bar (pointer events, so it works with a finger). Home stays first.
- **Tab menu:** right-click, or a long press with a finger: Open in split (Show on the left/right), Duplicate in split, Close, Close other tabs.
- **Closing:** × on the tab, Alt+W, a middle click, or the tab menu. The side that showed it shows the tab used most recently before it, else Home. In a split with nothing else to show, the split closes.
- **Split:** two tabs side by side.
  - Drag a tab onto the left or right half of the content (a tinted half shows where it lands), use the tab menu, or Alt+\ (the other side shows the tab used last, else Home; never a copy of the same book).
  - Each side shows one tab. Clicking a tab shows it in the focused side; a tab already shown in the other side just takes the focus.
  - The divider drags to resize (20–80 %); double-click resets. Swap and "close split" sit on a small handle on the divider, shown on hover (always with touch), so a split adds no toolbar buttons.
  - The per-pane view picker is gone.
- **Back and forward:** the back pill works per tab as before (jumps inside a book, back to where a link came from). A link that switches to another tab leaves a back pill there ("Back to Study plan") that returns to the tab it came from, in the same side.
- **Links reuse tabs** (lh://, page chips, tutor `navigate`, map box links): the target file's tab if one is open, else a new tab after the one the link was in.
  - Clicked in a side of a split: shown in the *other* side, unless the target is already on screen.
  - From the chat: a book goes to the side showing a book (else the focused side); a note or map in a split goes to the side not showing a book.
  - The tutor's client tools (`navigate`, `highlight`, `annotate`) drive the book's reader if it is on screen, else they open its tab like a chat link. `get_view_state` and `view_state` report the focused side's tab (else the first book on screen).
- **State:** the tabs, their order, which tab each side shows, the focus and the divider are kept per project in `localStorage` (`lh.layout.<project>`) and restored on reload. The URL follows the focused tab (contract routes, unchanged), so a reload or a shared link also opens that file.
- **Keep-alive:** the tabs on screen plus the four books used most recently stay mounted (hidden ones with `display: none`). All tabs are children of one container in a stable order, so switching, swapping or moving a tab between sides never remounts it. Older books are released and reopen at their saved spot.
- **Toolbars:** a side's toolbar (the reader's, the map's) shows only when that view has tools; Home, notes and collections have none. The tutor button sits in the right-most toolbar only while the tutor is closed.

## The palette (⌘K): files and commands
- One list for opening files and running commands. Commands come from a registry (`lib/commands.ts`): a title, a group, an optional hotkey (shown in the row with the platform's symbols: ⌥ ⌘ on a Mac) and either an action or a second list.
- Parts of the app register their commands while mounted, so the menus being designed for the chat and the reader can move their actions here without new UI.
- Commands now: next / previous / close tab, split view / close split, swap sides, duplicate tab in split, full screen / leave, show or hide the tutor, float / dock the tutor, new chat, chat history (a list of the chats), switch model (a list of the models, the current one checked), go to page (type a number: "42", "p 42").
- With an empty field: recent files, then all files, then the commands. Typing filters both. Esc or Backspace in an empty field leaves a second list.

## Shortcuts
| | PC (web) | iPad (keyboard, forwarded by the shell) |
|---|---|---|
| Tab 1–8, last tab | Alt+1 … Alt+8, Alt+9 | ⌘1 … ⌘8, ⌘9 |
| Previous / next tab | Alt+[ / Alt+] | Ctrl+Shift+Tab / Ctrl+Tab, ⌘⇧[ / ⌘⇧] |
| Close tab | Alt+W | ⌘W |
| Split view on / off | Alt+\ | Alt+\ |
| Palette (files and commands) | ⌘K / Ctrl+K | ⌘K |
| Tutor on / off | ⌘J / Ctrl+J | ⌘J |
| Float / dock the tutor | Alt+J | Alt+J |
| Full screen / leave | F / Esc | F / Esc |

The web matches `KeyboardEvent.code` (Digit1, BracketLeft, KeyW, Backslash, KeyJ), because Option on a Mac types characters. Alt shortcuts work everywhere, also while typing. F and Esc only work outside text fields, and F not on a map (Excalidraw's own F). Tooltips show the shortcut. WKWebView doesn't get ⌘-digits, Ctrl+Tab or ⌘W, so the iPad shell catches them with `UIKeyCommand` and sends `tab_select`, `tab_step`, `tab_close` (contract 11).

## Chat: docked or floating
- **Docked** (default): the right side panel as before, resizable by its left edge.
- **Floating:** a rounded card over the content (Goodnotes-style).
  - Drag it by its header; resize it from any edge or corner (pointer events, `touch-action: none`, so a finger works).
  - It always stays inside the window, also when the window shrinks, and is at least 300 × 260 px.
  - The minimise icon turns it into a small "Tutor" pill at the card's corner (with a dot while the tutor answers, and the walkthrough step); tapping the pill restores it. Asking about a passage or ⌘J restores it too.
- One small icon in the chat header (or Alt+J, or the palette) toggles docked ↔ floating. Mode, position and size are kept per device (`localStorage` `lh.chatDock`).
- **Out of the way:** when the tutor highlights, annotates or navigates to a quote (and when a page chip in the chat is opened), the floating card checks the new marks once the reader has scrolled: the spot, the new highlight, the page annotations, the walkthrough pill. If it covers one, it slides to the nearest place that covers none. If there is none, the reader scrolls the passage clear of it. This move is not remembered; a drag is.
- Everything in the chat works in both modes: tool groups, steering, the model picker, chat history, voice calls, the walkthrough pill. The header itself is not redesigned here (a separate declutter is being prototyped); in the narrow floating card "New chat" is an icon.

## Full screen
- F (or the palette) hides the app chrome: the tab bar, every toolbar and the docked chat. The back pill and the walkthrough pill stay (they are part of reading); a split stays split. Esc (or the exit control) leaves.
- **PC:** also the Fullscreen API on the document; leaving the browser's full screen (its own Esc) leaves ours too. If the browser refuses, the chrome is still hidden.
- **iPad** (`?host=ipad`): no Fullscreen API in WKWebView, so chrome hiding only; the web tells the shell `fullscreen {active}` so it can hide the status bar and its own chrome.
- A small control (top right) fades in on mouse movement or a tap and fades out after 2.5 s: open the tutor (always floating in full screen), leave full screen. ⌘J in full screen also opens the floating tutor; entering full screen hides it.

## Testing
Playwright on chromium, webkit and webkit-ipad:
- `tests/tabs.spec.ts`: open, close, reorder, split by drag, ⌘K, hotkeys and bridge messages, reload restore, link reuse.
- `tests/chat-float.spec.ts`: drag, resize, clamp, minimise, avoiding a tutor highlight, persistence.
- `tests/fullscreen.spec.ts`: in and out by key, control and palette.
- `tests/tabs-ipad.spec.ts`: taps, long-press menu, a finger dragging the floating card, full screen, touch sizing.
- The split, back and spreads tests drive tabs instead of the old picker.
