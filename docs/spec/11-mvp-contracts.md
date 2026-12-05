# 11: MVP contracts between server, web and iPad

Status: working contract for the MVP build (2026-12-04). The server API itself is in `apps/server/README.md` (0020). This file fixes what the three parallel workstreams must agree on. Change it only together with every side that uses it.

## Web app routes (apps/web, served by `api` at `/`)
One React app. Two hosts:
- **PC browser:** full app, pdf.js reader included.
- **iPad web panels:** the same build, loaded from the server in WKWebView with `?host=ipad`. In this mode the web app never renders the PDF; the native reader does. Book actions go over the bridge (0003).

Routes:
- `/login`
- `/` home: projects; inside a project: sources, notes folder tree, maps tree, collections
- `/p/:project/read/:source?page=N` reader (PC only)
- `/p/:project/notes/*path` note editor
- `/p/:project/maps/*path` map
- `/p/:project/collections/:name`
- `/p/:project/chat/:chatId?` chat panel (on PC it's the side panel; on iPad a panel route)

## Workspace tabs (added 2026-12-05, spec 12)
The PC workspace (and the iPad's full-screen web app) shows files as tabs: one tab per file, Home pinned first, one or two tabs on screen side by side. Details in [12](12-tabs-floating-chat-fullscreen.md).
- **URL:** unchanged routes. The URL follows the focused side's tab; opening a route shows its file's tab (opening one if needed). The tab set, order, sides, focus and divider are kept per project in `localStorage` `lh.layout.<project>` (`{tabs: [{id, view}], sides: [tab id], focus, split, recent: [tab id]}`; the older `{panes, active, split}` is still read).
- **Links** (`lh://`, page chips, map links) and the client tools reuse the file's tab, else open a new tab (§Client tools: `navigate`, `highlight` and `annotate` use the book's reader if it is on screen, else open its tab).
- **`get_view_state` and `view_state`** describe the focused side's tab when it is a book, else the first book on screen; with no book on screen, `{source: null, page: null, visible_pages: [], view: <kind>, path?}`.
- **Chat dock:** docked (side panel) or floating (card), per device in `localStorage` `lh.chatDock` `{mode, x, y, w, h}`.
- **Hotkeys (web):** Alt+1…9 (9 = last), Alt+[ / Alt+], Alt+W, Alt+\ (split), Alt+J (dock/float), ⌘K / Ctrl+K (palette), ⌘J / Ctrl+J (tutor), F / Esc (full screen), matched by `KeyboardEvent.code`.

## Chat over the project WebSocket
Client → server request `chat_send`:
```
{chat_id?: string, text: string, quotes: [{source, page, quote, anchor?}], source?: string, device: string,
 model?: string, msg_id?: string}
→ reply {chat_id, turn_id, steer?: string}
```
`model` sets the model of a chat the server doesn't have yet (see §Models); it is ignored for an existing chat. `msg_id` (`[A-Za-z0-9][A-Za-z0-9_-]{0,63}`) is the id the server stores the user message under; the web app sends one with steers.
Server → client events (`id: ""`), all with `{chat_id, turn_id}`:
- `chat_delta {text}`: streamed assistant text
- `chat_tool {name, args, status: started|done|error, summary?, offset?}`: `offset` (added 2026-12-04) is where the call happened in the assistant text: the length of the text so far, counted after leading whitespace is trimmed. After a steer (§Steering) it counts from the steer, because the text from there is a new assistant message.
- `chat_steer {message}`: the running turn read a steer (below); `message` is the stored user message, `steer: true`
- `chat_done {message, steers_unused?: [{id, text}]}`: final assistant message (same shape as stored)
- `chat_error {code, message}`
- `chat_title {chat_id, title}` (added 2026-12-05; no `turn_id`): the memory model named the chat after its first exchange (3–6 words; until then the title is the first message, cut short).
Client → server `chat_stop {chat_id, turn_id}`.

REST: `GET /api/p/{p}/chats` → `[{id, title, source?, model?, updated}]`; `GET /api/p/{p}/chats/{id}` → `{id, title, model?, messages: [...]}`; `POST /api/p/{p}/chats {source?, model?}` → new chat; `PATCH /api/p/{p}/chats/{id} {model?, title?}` → `{id, title, source?, model, updated}` (400 for a model not in the list; `title` ≤ 120 chars, trimmed, non-empty, renames the chat: it counts as titled, so the memory model doesn't replace it, a running turn keeps it, and it is broadcast as `chat_title`; 404 for a chat not saved yet). Deleting a chat: §Rename, delete, undo. Since 2026-12-05 a new chat is only an id until its first `chat_send` (which writes it with that id): nothing is saved before, the list leaves out chats without a message, and `PATCH` on such an id only sets the default model for new chats. Storage: `chats/<id>.jsonl` in the workspace; the header line carries `model` (and `titled: true` once the memory model named it).

### Steering
A `chat_send` for a chat whose turn is still running doesn't start a turn and doesn't stop the running one. Its message steers that turn:
- The reply is `{chat_id, turn_id: <the running turn>, steer: <message id>}`.
- The message waits until the turn's next model request (after the tool calls in flight). There the model reads it as a user message, right after the tool results. The server broadcasts `chat_steer {message}`.
- The chat file stores the turn in the order things happened: the user message, the assistant text and tools up to the steer, the steer (`{role: "user", steer: true, turn_id}`), then the rest of the answer. All of them carry the turn's `turn_id`. Only the last assistant message has the turn-level fields (`model`, `cost`, `stopped`, `suggestions`, …) and is the one `chat_done` sends.
- A steer that arrives after the turn's last model request is never read. `chat_done` lists it in `steers_unused`, and the client that sent it decides what happens: after a normal end it sends the text as a new turn; after `chat_stop` or an error it puts the text back in the composer. If the turn has already closed for steering but isn't saved yet, the server waits for it to finish and starts a normal turn (the reply has no `steer`).
- `chat_stop` works as before. Steers the turn already read stay stored; unread ones come back in `steers_unused`.
- Web UI: while the tutor answers, the composer stays open, showing Stop and, when there is text, Send. A steer shows as "Queued" under the streaming answer. On `chat_steer`, the answer so far is frozen above the steer and the rest streams below it.

### Models
The tutor model is chosen per chat:
- `LEARNHUB_TUTOR_MODELS` lists the models the picker offers: comma-separated OpenRouter ids. The default is `moonshotai/kimi-k3.1-pro,deepseek/deepseek-v4.1-flash,x-ai/grok-4.7,qwen/qwen3.8-max-0902`. `LEARNHUB_TUTOR_MODEL` (default `moonshotai/kimi-k3.1-pro`) is the default until one is picked, and it is added to the list if it is missing.
- `anthropic/`, `openai/` and `google/` models are never offered, even if listed: they return 403 for this account.
- Names, prices and capabilities come from OpenRouter's `GET /api/v1/models`. They are cached in memory and in `<data_dir>/openrouter-models.json` for 6 h. Without a key or a network connection, the list shows bare ids with unknown prices.
- A new chat takes the last model picked, kept in `<data_dir>/tutor.json` (else `LEARNHUB_TUTOR_MODEL`). The chat panel header has a small picker. It `PATCH`es the chat, and that pick also becomes the default for new chats. A chat whose model is no longer in the list runs on the default.
- The cost ledger records each turn's model. The cost is what OpenRouter reports, else that model's catalog price, else `LEARNHUB_TUTOR_PRICE_INPUT/OUTPUT`.
- The memory model (`LEARNHUB_TUTOR_MEMORY_MODEL`, default `deepseek/deepseek-v4.1-flash`) is global.

Assistant message text is Markdown. Book references are links `lh://source/<id>?page=N&q=<quote>`; the UI renders them as page chips that navigate and highlight. Quotes the user attached are stored on the user message.

Message shapes (added 2026-12-04 by the server build; everything beyond the original fields is optional):
- user: `{id, role: "user", turn_id, text, quotes?, source?, device, view_state?, walkthrough?, to?, steer?: true, at}`. A user message with `walkthrough` is a step control press (below), not something the learner wrote; `to` (added 2026-12-05) is the walkthrough state it led to.
- assistant: `{id, role: "assistant", turn_id, text, tools?: [{name, args, status, summary?, offset?}], skill?, walkthrough?: {active, step, total, title?}, suggestions?: [string], stopped?, error?: {code, message}, model?, cost?, at}`
- **Tool calls in the text:** clients don't show the tutor's bookkeeping calls (`use_skill`, `end_skill`, `suggest_replies`, `walkthrough_step`, `walkthrough_end`: the chips, step header and dividers show their effect); summaries are phrased as results ("Read pages 39–41, showed p. 39, highlighted 2 passages on p. 39"). `tools[].offset` is a character offset into `text` (as stored, after leading whitespace is trimmed). Clients split `text` at the offsets and show each run of consecutive calls as one collapsible line between the text segments (collapsed by default, a summary such as "Read pages 65–67, searched 2×"; expanded, one line per call built from `args` and `summary`; errors in red with `summary` as the reason). Calls without `offset` (older messages) go before the text.
- **Page references:** every page or section the tutor mentions is an `lh://source` link (system prompt). Bare "p. 12", "pp. 25–28" or "page 12" left in an answer are linked by the server to the book in view (else the chat's book) before the message is stored; a range links to its first page.
- **Chips:** `lh://` link chips are inline and wrap like words; link texts over 60 characters are clamped with "…" and the full text is in the tooltip.
- **Walkthrough step controls:** when the latest assistant message has `walkthrough.active`, show "Step n of total" with Back / Next / ×. They send `chat_send` with `walkthrough: "prev" | "next" | "exit"` and a `text` ("Back", "Next", "End walkthrough"; older clients sent "Stop"). The iPad bridge's `walkthrough {active, step, total, title?}` is this object; `walkthrough_step {action}` maps to the same three values.
  - (2026-12-05) The server moves the step: Next goes to `step + 1`, Back to `step − 1` (at least 1), Next on the last step and End finish the walkthrough (`active: false`). A message that is only "next", "back" or "end walkthrough" does the same. The model's `walkthrough_step` follows that step. Every step message carries `walkthrough`; `text` may be empty when `walkthrough` is set.
  - A press is a **control event**: stored as a user message with `walkthrough` and `to: {active, step, total, title?}`, and shown as a thin divider ("→ Step 2 · Title", "Walkthrough ended"), not as a user bubble. Older chats have presses without `to`: show "→ Next step", "← Previous step" or "Walkthrough ended". The step header ("Step n of total" and the title) goes on every assistant message whose `walkthrough.active` is true, not on the one that ends it.
  - "Next" and "Back" are not offered as `suggestions` while a walkthrough is active.
- `suggestions`: quick replies; tapping one sends it as `text`.
- `chat_error` codes: `not_configured` (message `Tutor not configured: add OPENROUTER_API_KEY`), `cost_cap`, `model_error`, `internal`. `chat_done` follows every turn that started, also after `chat_stop` (`stopped: true`) or an error. A `chat_send` while that chat is still answering steers the turn (§Steering). It no longer gets `busy`.
- `GET /api/tutor` → `{configured, model, models: [{id, name, price_in, price_out, vision, tools}], memory_model, costs: {today, month, daily_cap, monthly_cap}, message}`. `model` is the default for new chats (the last pick). Prices are USD per million tokens, and any field the catalog doesn't know is `null`.

## Rename, delete, undo (added 2026-12-05)
Each of these is its own `you: …` commit right away (your other pending edits are committed first, separately) and sends `file_changed` for every path it touched (`sha: null` for a removed one). Errors: 400 bad path or body, 404 nothing there, 409 in the way; `{detail}` as elsewhere.
- `POST /api/p/{p}/trash {paths: [str]}` → `{commit, message, files: [deleted paths]}`. A path ending in `/` means every file under it; missing paths are skipped, 404 if none matched. Message `you: deleted <paths>`. 409 if the tutor is answering in a chat being deleted (stop the turn first), if a book being deleted is still `processing`, or if an AI turn is writing one of the files.
- `POST /api/p/{p}/restore {commit}` → `{commit, message, files}`: brings back every file that commit deleted (content from its parent) as `undo: <message> (<short sha>)`. This is the undo for `trash`, chats included (`/undo` never reverts `chats/`). 409 if one of the files exists again, or the commit deleted nothing.
- `POST /api/p/{p}/move {from, to}` → `{commit, message, files: [{from, to}]}`: a file, or a folder when both end in `/` (every file under it). 404 if `from` is missing, 409 if `to` exists (or a file sits where a folder of `to` would go), 400 for a folder into itself. Message `you: renamed <from> → <to>`. The client rewrites links (and moves a note's ink files) itself; the undo of a move is the move back.
- `PATCH /api/projects/{p} {title}` → `{id, title}`: rewrites `PROJECT.md`'s first `# ` line.
- `PATCH /api/p/{p}/sources/{id} {title}` → the book's `source.json` without `sizes` (as in the list). Drops `title_from`, so extraction keeps your title instead of the PDF's.
- **Deleting a book:** `trash` with `["sources/<id>/", "annotations/<id>.jsonl", "ink/<id>/", "bookmarks/<id>.json"]`; notes and maps that link to it stay. The PDF stays in the blob store, so `restore` brings the book back whole.
- **Deleting a chat:** `trash` with `["chats/<id>.jsonl"]`.

## Client tools (server → the device that sent the chat message)
Sent as server→client WebSocket requests (`hub.request`). The web app answers them on PC; on iPad the web panel forwards them over the bridge to the native reader and returns the result.
- `get_view_state {}` → `{source, page, visible_pages, visible?, selection?, active_annotation?}`
  - `selection`: `{page, quote, prefix?, suffix?}`.
  - `visible` (optional, added 2026-12-04): `[{page, top, bottom}]`, one entry per page on screen. `top` and `bottom` are the on-screen part of the page, **page-normalized 0..1** from the top edge of the displayed page (display orientation, `/Rotate` applied; 0 = top, 1 = bottom), rounded to 3 decimals. A fully visible page is `{top: 0, bottom: 1}`. The server multiplies by the page's display height (`sizes` in `source.json`) to find the lines in view.
  - `active_annotation` (optional, added 2026-12-04): `{id, quote, comment?, page}`, the highlight (annotation record, §Annotations) the user is on: the one hovered with its comment shown, else the one whose box is open, else the one last clicked or opened. Omitted after a click anywhere else in the reader, or when the highlight is deleted.
  - The same reader fields (`source, page, visible_pages, visible?, active_annotation?`) are what a client sends as `view_state` (client → server request, `{…} → {}`), kept current while reading (web: every few seconds). The tutor uses the reply of `get_view_state`, else the last `view_state`.
  - In the tutor's prompt: the lines of the current page inside its `visible` range ("On screen now"), the active highlight, and up to 12 of the user's annotations on `visible_pages` (quotes cut to 120 chars), all fenced as untrusted, next to the page text.
- `navigate {source, page, quote?}` → `{ok}`
- `highlight {source, quote, page?, color?, note?}` → `{ok, annotation_id}` (creates an annotation record, kind `ai`)
- `annotate {source, items: [...]}` → `{ok}`, transient page annotations, items:
  - `{kind: "arrow", from: {page, quote}, to: {page, quote}, label?}`
  - `{kind: "brace", span: {page, quote}, label?}`
  - `{kind: "underline", span: {page, quote}}`
  - `{kind: "margin_note", at: {page, quote}, text}`
  - The client computes geometry from the text layer (PC) or PDFKit selections (iPad). Quotes that can't be found are reported back as `missing: [...]`.
- `clear_annotations {source}` → `{ok}`
- `map_mermaid {mermaid, id_prefix}` → `{elements, nodes}`: Mermaid → new Excalidraw elements at their own origin (ids `<id_prefix><node id>` for nodes and edges), `nodes` = Mermaid node id → element id. Errors `bad_mermaid` (syntax, with the parser's message) and `unsupported_diagram`. Answered by the web app itself, also in the iPad's web panel (not forwarded to the native reader); see §Maps.
If no device answers: `no_reader`.

Each call goes to exactly one connection of that device: a non-panel connection (`kind` not ending in `-panel`, so the iPad's native app) before a panel, then the most recent. The server verifies every quote before sending it: in `navigate`, `highlight` and `annotate`, `page` is the verified page and `quote` is the page's own text for the passage. `navigate` and `highlight` also carry optional `prefix`, `suffix` (≤ 32 chars of page text) and `rects` (display space, the 0005 fallback). Clients may use these to break ties or to fall back on when their own search fails.

## Notes (0017)
`notes/<folder…>/<slug>.md` with frontmatter `title`, `created`, `updated`, `author: you|ai`, optional `anchor: {source, page, quote, prefix?, suffix?}` (0005). Images next to the note (`<slug>.assets/…`) or `/api/blobs/<sha>`. Ink: `<slug>.pkdrawing`, `<slug>.ink.png`, `<slug>.ink.json` in note coordinates; the note column is **720 CSS px wide** (scaled to fit). Body Markdown: math `$…$`/`$$…$$`, fenced code, images, `lh://` links. A fenced ` ```mermaid ` block stays plain Mermaid in the file; the app renders it as a diagram (Pele, loaded on demand), with an edit mode (source + live preview), inline errors and "Copy to map" (§Maps, Mermaid).

**Note ink** (added 2026-12-04, spike S8). Written only by the iPad; every client finds it from the note's path:
- Files: `notes/<folder…>/<slug>.md` → `notes/<folder…>/<slug>.pkdrawing`, `.ink.png`, `.ink.json`, next to the note. They move with the note (the web's move copies them).
- **Note coordinates:** CSS px from the top-left corner of the note column `#note` (its border box, which holds the title, the meta line and the body), unzoomed. The column is 720 px wide on every host and lays out the same: bundled Inter, integer line heights, and a meta line of fixed height (touch sizing on the iPad must not move the text).
- `.pkdrawing`: strokes in note coordinates. `.ink.png`: `PKDrawing.image` of `[0, 0, 720, h]` at scale 3 (2160 × 3h px), light appearance, rendered in bands of at most 2000 pt and stitched (GPU texture limit). `h` follows the ink, not the text: the bottom of the lowest stroke + 2, rounded up. `.ink.json`: `{v: 1, w: 720, h, scale: 3, layer: "<slug>", space: "note column (top-left origin)"}`.
- Saving: the `.pkdrawing` is written locally on every change. After a pause in writing it is queued in the outbox, then the PNG and the sidecar are rendered in the background and queued after it (whole-file PUTs with `If-Match`, as for PDF ink). Erasing every stroke deletes all three files.
- **PC:** the PNG is an `<img>` at the column origin, stretched to `w × h` note px, under the column's zoom, `pointer-events: none`. The column is at least `h + 160` px tall.
- The text and the ink don't move together (0017): text inserted above a drawing moves the text, the ink stays.

## Maps
`maps/<folder…>/<slug>.excalidraw` in the S7 normalized format (`apps/web/S7-RESULTS.md`). Links: `lh://source/<id>?page=N&q=…`, `lh://note/<path>`, `lh://map/<path>`.
On an element, `customData.lh` is `{anchor: {source, page, quote: {exact}}}`, `{note: "<path under notes/>"}` or `{map: "<path under maps/>"}`, and `link` is derived from it as the `lh://` URL above (S7's `{artifact}` and `lh:anchor/…` forms are replaced). The server's `map_add` writes this. Its normalizer (`apps/server/learnhub/tutor/maps.py`) is checked byte for byte against `apps/web/src/map/mapFile.ts` in server CI.

**Mermaid.** A Mermaid diagram becomes ordinary, editable elements (shapes with bound labels, arrows bound to them, text, lines), converted by `@excalidraw/mermaid-to-excalidraw` (layout by Pele, no Mermaid runtime). Flowchart, sequence, class, state, ER, Gantt, quadrant and timeline diagrams convert; other types are refused (`unsupported_diagram`), never stored as images. The diagram is placed as one block at the nearest free spot (16 px margin): nothing already on the map moves, nothing overlaps. Elements the AI adds carry `customData.by = "ai"`.
- In the app: "Insert a diagram" on the map (code box, live preview of the elements, Insert); placed around the viewport centre.
- The tutor: `map_add_mermaid {path, mermaid, near?, links?, title?}`. `near` is an element id, or an `lh://` link of an element on the map (placed below it, else right of everything); `links` maps Mermaid node ids to `lh://` URLs (passage quotes verified, as in `map_add`). The server sends the client tool `map_mermaid` (§Client tools) to a connected web app (the sender's first; not the iPad's native app), then checks the elements, places them, sets links and writes the map with its normalizer in the turn's commit. A syntax error comes back to the model (`bad_mermaid`).
- With no app connected (or none answering), the server writes a **pending diagram**: a placeholder rectangle with `customData: {by: "ai", kind: "mermaid", mermaid, links: {<node id>: <customData.lh>}}` and a bound label. The web app converts it when the map is opened: the diagram goes to the free spot nearest the placeholder (element ids `<placeholder id>_<node id>`, so two devices agree), the placeholder is removed and the map saved. `map_read` lists it as `{type: "pending_mermaid", mermaid}`.

## Collections
`collections/<name>.jsonl` via record ops. Item: `{id, term, translation?, gloss?, example?, tags?, first_seen: {source, page, quote}, added, author}`.

## Annotations
`annotations/<source>.jsonl` via record ops. Record: `{id, kind: highlight|ai, color, anchor: {page, quote, prefix?, suffix?, rects?}, comment?, note?: "<note path>", created, author}`.

## iPad bridge (web panel ↔ native shell, 0003)
Only in `?host=ipad`. The shell injects, before any page script, `window.lhHost = {host: "ipad", device, project, noteInk?}`. `device` is the iPad's device name (`ipad-<uuid>`): the panel uses it in `hello {device, kind: "ipad-panel"}` and in `chat_send.device`. The native app is also connected under the same name and answers the client tools itself, so a tool call reaches the reader whichever connection the server picks.

**Native note ink** (added 2026-12-04, spike S8). `noteInk: true` (pane panels, not the chat panel) means the shell draws note ink itself with a PencilKit layer over the web view, which copies the web view's scroll view (zoom, offset, content size) on every change. While a note is open in such a panel, the web app:
- sets `<meta name="viewport" content="width=720, maximum-scale=6">`, so WebKit scales the column to the pane's width and pinch zooms it. The shell loads pane panels with `preferredContentMode = .mobile`; desktop-class browsing would ignore the fixed width.
- puts the column `#note` at the document origin, unzoomed, and lets the document scroll (`html.note-ink-host`: no inner scroller, no CSS zoom). One note pt = one CSS px = one unit of the shell's ink layer. Nothing may sit above or left of the column; notices are `position: fixed`.
- keeps 480 px of writing room below the last text and below the ink (`min-height` = ink extent + 480).
- doesn't show the PNG overlay (the shell shows the live ink), and restores the viewport when the note closes.
A panel without `noteInk` (an older shell) keeps the PC layout and the PNG overlay.

The shell's input routing: the Pencil draws, fingers scroll, place the caret, select and type. The canvas's drawing recognizer sits on an ancestor of the web view and accepts only the Pencil. WebKit's own recognizers (and the scroll view's pan and pinch) don't accept the Pencil, and Scribble is off. While the lasso tool is picked, the canvas takes touches itself. In "Pencil selects" (⌘⇧D) the canvas takes nothing and the Pencil is given back to WebKit.

Envelope as on the WebSocket: `{id, type, payload}` → `{id, ok: true, result}` | `{id, ok: false, error: {code, message}}`.
- **Web → native:** `await window.webkit.messageHandlers.lh.postMessage(env)` resolves to the reply envelope.
  - The client tools, unchanged: forward each server request whose type is `get_view_state | navigate | highlight | annotate | clear_annotations` and send the reply's `result`/`error` back over the WebSocket.
  - `open {url}`: an `lh://source|note|map/…` link (or an app path such as `/p/x/notes/a.md`). The shell opens it in the *other* pane (from the chat: sources in the reader, notes and maps in the second pane). Panels should not navigate themselves for `lh://` links.
  - `walkthrough {active, step, total, title?}`: the chat panel reports walkthrough state; the shell shows "Step 2 of 6 ‹ › ×" over the reader. Send `{active: false}` when it ends.
  - `focus_changed {focused}` (a text input got/lost focus) and `focus_reader {}` (Esc): keyboard plumbing.
  - `note_view {path, column: 720}` / `note_view {path: null}` (only with `lhHost.noteInk`): a note is laid out for native ink (`path` = `notes/…/<slug>.md`), or none is any more. The shell puts its ink layer over that note (files per §Notes, Note ink) and removes it on `null`, a reload or another route.
  - `fullscreen {active}` (added 2026-12-05, spec 12): the web app entered or left full screen (F, Esc, the palette). WKWebView has no Fullscreen API, so the web only hides its own chrome; the shell hides the status bar (`prefersStatusBarHidden`) and any chrome of its own while `active`, and shows them again on `false`, a reload or a new page load.
- **Native → web:** the shell calls `window.lhBridge.receive(env)`; requests return a value or a Promise (timeout 5 s on the shell's side), events have `id: ""`.
  - `ask_tutor {quotes: [{source, page, quote, prefix?, suffix?}]}` (chat panel): add the quote cards to the composer and focus it.
  - `insert_quote {source, page, quote, prefix?, suffix?}` (note panel): insert a quote block with an `lh://source` citation at the cursor.
  - `walkthrough_step {action: "next" | "prev" | "exit"}` (chat panel).
  - `focus_input {}` / `blur_input {}` (⌘L toggles between the chat input and the reader).
  - Events: `view_changed {source, page, visible_pages, visible?, active_annotation?}` (fields as in `get_view_state`), `selection_changed {source, page, quote, prefix, suffix}` or `null`.
  - `ink_extent {h}` event (note panel with `noteInk`): the bottom of the note's ink in note px (0 = no ink), sent after `note_view` and whenever it changes by more than 1 px. The note grows to `h` + 480.
  - **Tab shortcuts** (added 2026-12-05, spec 12; full-screen web app). WKWebView never receives ⌘-digits, Ctrl+Tab or ⌘W, so the shell registers them as `UIKeyCommand`s (with `wantsPriorityOverSystemBehavior = true`, discoverability titles for the ⌘-hold overlay) and forwards each press as a request; the web replies `{ok: true}`:
    - `tab_select {index}`: ⌘1 … ⌘9 → `index` 1 … 9; 1–8 are the tabs after Home in bar order, 9 is the last tab.
    - `tab_step {dir}`: Ctrl+Tab and ⌘⇧] → `dir: 1`; Ctrl+Shift+Tab and ⌘⇧[ → `dir: -1` (wraps).
    - `tab_close {}`: ⌘W closes the focused tab (Home stays).
    - The shell sends them also while a text field has focus (`focus_changed`), like a browser does. Other keys (⌘K, ⌘J, F, Esc, Alt+…) reach the web view as normal key events and need nothing from the shell.
- "New note" from a selection is created by the shell (a note file per §Notes with `anchor`, body = a quote block) and opened in the second pane at `/p/:project/notes/<path>?host=ipad`.

## Bookmarks
`bookmarks/<source>.json` = `{v: 1, pages: [N, …]}`, written whole with version checks. Written by the iPad; the PC may show them.
