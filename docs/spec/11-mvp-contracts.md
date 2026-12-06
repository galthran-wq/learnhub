# 11: MVP contracts between server, web and iPad

Status: working contract for the MVP build (2026-12-04). The server API itself is in `apps/server/README.md` (0020). This file fixes what the three parallel workstreams must agree on. Change it only together with every side that uses it.

## Web app routes (apps/web, served by `api` at `/`)
One React app, the same interface on both hosts (0023):
- **PC browser:** the full app, pdf.js reader included.
- **iPad app:** the same full app, loaded from the server in one full-screen WKWebView. The shell adds the login, Pencil ink drawn natively over pages and notes, and the voice call's audio session (§iPad bridge).

Routes:
- `/login`
- `/` home: projects; inside a project: sources, notes folder tree, maps tree, collections
- `/p/:project/read/:source?page=N` reader
- `/p/:project/notes/*path` note editor
- `/p/:project/maps/*path` map
- `/p/:project/collections/:name`
- `/p/:project/chat/:chatId?` chat (the side panel)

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
- `seq` (added 2026-12-05): `chat_delta`, `chat_tool`, `chat_steer` and `chat_user` of a running turn carry `seq`, numbered 1, 2, … per turn, for replays (§Reconnecting).
Client → server `chat_stop {chat_id, turn_id}`; `chat_sync {chat_id, turn_id?, since?}` (§Reconnecting).

REST: `GET /api/p/{p}/chats` → `[{id, title, source?, model?, updated}]`; `GET /api/p/{p}/chats/{id}` → `{id, title, model?, messages: [...], compactions?: [...]}`; `POST /api/p/{p}/chats {source?, model?}` → new chat; `PATCH /api/p/{p}/chats/{id} {model?, title?}` → `{id, title, source?, model, updated}` (400 for a model not in the list; `title` ≤ 120 chars, trimmed, non-empty, renames the chat: it counts as titled, so the memory model doesn't replace it, a running turn keeps it, and it is broadcast as `chat_title`; 404 for a chat not saved yet). Deleting a chat: §Rename, delete, undo. Since 2026-12-05 a new chat is only an id until its first `chat_send` (which writes it with that id): nothing is saved before, the list leaves out chats without a message, and `PATCH` on such an id only sets the default model for new chats. Storage: `chats/<id>.jsonl` in the workspace; the header line carries `model` (and `titled: true` once the memory model named it).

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
- The memory model (`LEARNHUB_TUTOR_MEMORY_MODEL`, default `deepseek/deepseek-v4.1-flash`) is global. It titles chats, compacts them and consolidates the memory (§Book guide, memory, intake and plans).

### Compaction (added 2026-12-05)
The model doesn't get a long chat in full. The older part becomes one summary, written by the memory model. Manual and automatic compaction are the same mechanism (`tutor/compact.py`):
- **What the model gets:** the latest summary, then the messages after it (at most `LEARNHUB_TUTOR_HISTORY_MESSAGES`, default 30, as a safety net), with tool calls replayed compactly as before.
- **Manual:** `/compact [instructions]` in the composer sends `chat_compact {chat_id, instructions?}` → `{chat_id, status: "started" | "queued"}`. The whole conversation so far is summarized; the instructions steer the summary ("keep the exercise details"). Errors in the reply: `nothing_to_compact` (no messages since the last summary), `not_configured`, `cost_cap`.
- **While a turn runs** the compaction is queued: it starts when the turn ends (reply `queued`), so it covers that turn too. Messages sent meanwhile start turns as usual; they come after the summary.
- **Automatic:** after a turn, when more than the cap of messages follow the latest summary, everything but the latest half of them is summarized. The idle memory consolidation no longer writes summaries.
- **Summary:** the previous summary and the messages since it are merged into one Markdown summary for tutoring: learner and goals (and the rules they set), what was covered with exact page links, understanding and misconceptions (open / resolved), open threads (questions, offers, an exercise in progress in full), walkthrough state, and the notes, maps, highlights and files made in the chat, with paths and ids. Under about 700 words.
- **Storage:** a line `{type: "summary", kind: "manual" | "auto", upto, text, tokens_before, tokens_after, instructions?, model, cost, at}` appended to `chats/<id>.jsonl` (`upto`: the last message it covers). Nothing is deleted: the messages stay in the file and in the chat. One `ai: compact chat <title>` commit. Older summaries without `kind` (from the memory consolidation) are read as before: they go in only for chats over the cap, followed by the last 30 messages.
- **Ledger:** one line per summary run, `kind: "compact"`, with `compact: "manual" | "auto"`.
- **Events:** `chat_compact {chat_id, status: "queued" | "running" | "done" | "error", compaction?, message?}` to every client (automatic ones send `done` only). `compaction` is `{kind, upto, text, tokens_before, tokens_after, instructions?, at}`. `GET /api/p/{p}/chats/{id}` lists them in `compactions`.
- **Token counts:** `tokens_before` is the context of the latest turn (its `context`, below) when known, else an estimate of the history (4 characters a token). `tokens_after` is that minus the estimated saving.
- **Context size:** each assistant message stores `context`: the input tokens of the turn's first model request (system prompt, tools and history). The model chip's menu shows "Context: 34k tokens · /compact to shrink", or "~2.1k tokens after compacting" after a compaction.
- **Web UI:** a thin divider after the message `upto`: "Context compacted · ~34k tokens → 2.1k" ("… automatically" for automatic ones). Tap it to expand the summary and the instructions. While a compaction runs or is queued, a divider says "Compacting context…" or "Compacting after this answer…".

### Slash commands (added 2026-12-05)
Typing `/` at the start of the composer opens a small menu above it. It lists the commands of the ⌘K registry (`lib/commands.ts`) that have `slash`, so each command is defined once, and filters them as you type. Keys: ↑↓ move, Enter runs, Tab completes, Esc closes. Touch rows are 44 pt high.
- `/compact [instructions]`: compact the context (above). Enter on the menu row runs it without instructions. To give instructions, type them after the name and send.
- `/new`: new chat. `/model <name>`: switch the chat's model. Once the name is complete, the models show as sub-options, filtered by what follows; `/model flash` sent as a message picks the first match. `/voice`: start a call (only when voice is on). `/help`: lists the commands in the chat (a local note, nothing is sent).
- A command with `slash.args` takes the rest of the line. One with `children` offers them as sub-options. `palette: false` keeps a command out of the ⌘K palette (`/help`).
- An unknown `/word` is sent as an ordinary message, so the tutor's skills (`/quiz`, `/walkthrough`) work as before.
- `/plan [what to change]`: the intake and study plan (§Book guide, below), sent to the tutor as `/plan …`.

### Book guide, memory, intake and plans (added 2026-12-05, decision 0024)
- **Workspace files.** `guides/<source-id>.md` is the book guide. `plans/<source-id>.md` is the study plan, with frontmatter `title, kind: study-plan, source, updated`. `PROJECT.md` holds the project goal under its `# Title` line: the goal and why, the background, what success looks like, the sources and their roles. `memory/MEMORY.md` is the memory index, one line per memory: `- [Title](slug.md) — hook`. Each memory is `memory/<slug>.md` with frontmatter `name, description, type: goal|preference|concept|misconception|position|plan|fact, updated, source?, title?`. All of them are Markdown and can be edited like notes; the note editor adds `title`/`updated`, which the server ignores. New projects start with `memory/MEMORY.md`. A project with the old root `MEMORY.md` is converted on its first turn, consolidation or server start (`ai: memory: one file per memory …`), and the old file stays in git history.
- **Guide format.** Frontmatter `title, kind: book-guide, source, model, updated, status: complete|partial, chapters, cost_usd`. `## The book` holds the argument, **Structure** and **Prerequisites** (with **Not reviewed yet** if partial). Then one `## <chapter> (pp. a–b)` per chapter: **Thesis.**, **Key terms**, **Results and claims**, **Figures and tables**, **Read closely**, **Skim** and **Links**, every item with `(p. N)`, a physical page. The server finds chapters by that heading pattern, so an edited guide keeps working as long as the headings do.
- **Building it.** It starts when a source becomes `ready`, if the guide model's provider key is set (`LEARNHUB_GUIDE_AUTO`, default on) and the PDF has at least `LEARNHUB_GUIDE_MIN_PAGES` (20) pages, or on request (also for shorter ones). `POST /api/p/{p}/sources/{id}/guide {rebuild?: bool = true}` → 202 with the status; `rebuild: false` finishes an unfinished guide instead of starting over. 409: the source isn't ready, or the model isn't configured. `GET /api/p/{p}/sources/{id}/guide` → the status, or `{status: null}`. Settings: `LEARNHUB_TUTOR_GUIDE_MODEL` (`venice:claude-opus-5-5`), `LEARNHUB_GUIDE_BUDGET_USD` (5), `LEARNHUB_GUIDE_CHUNK_TOKENS` (40000), `LEARNHUB_GUIDE_FIGURES` (on). Calls: one per chapter, or per piece of a chapter over the chunk size, then one synthesis over the chapter notes. Ledger lines: `kind: "guide"`, with `source` and `unit`.
- **Status** `{status: queued|running|done|partial|over_budget|error, done, total, cost, estimate, message?}`. `done` and `total` count chapters. `over_budget`: the estimate was over the budget and nothing was spent. `partial`: the budget, a cost cap or a failed chapter stopped it, and the guide holds what was done. It is on each item of `GET /api/p/{p}/sources` as `guide` and broadcast as `guide_progress {source, …status}`. The book card shows "Tutor is reviewing the book… 4/12 chapters" while it runs.
- **Intake.** A turn about a book (the one on screen, else the chat's) starts the `plan` skill when the project has no `plans/<id>.md` and no goal memory with `source: <id>`. It runs once per chat, not in voice calls, not for a source under `guide_min_pages` pages (a handout), and not when another skill is active that turn. The user message that started it carries `intake: "project" | "book"`. "project" means PROJECT.md has no goal yet, so the project-level questions are asked too. The assistant message has `skill: "plan"` until the skill ends. `/plan` starts or redoes it.
- **Tools.** These replace `memory_update`: `memory_read(slugs)`, `memory_write(slug, description, type, body, title?, source?)`, `memory_delete(slug)`, `project_write(content)`, `plan_write(source, content)` and `guide_read(source, chapter?, page?)`.
- **Context per turn.** The sources list shows each source's folder and upload date (`· folder: French · uploaded 2026-12-04`); today's date (UTC) is the last part of the instructions, so the parts before it stay cacheable. The turn gets PROJECT.md, the memory index with the goal and preference memories in full, and, when it is about a book, the guide's book-level part, its chapter list, the current chapter's notes (with budgets) and the plan.
- **Consolidation** after an idle chat returns at most 8 `write` / `delete` memory operations. It never rewrites everything and writes no chat summary (§Compaction).
- **Web UI.** Home has a "Tutor notes" section when there is anything in it: Project goal, study plans, book guides, and a Memory folder (its index and one card per memory). Cards open in the note editor. ⌘K has "Rebuild book guide" (one entry per book) and "Plan this book".

Assistant message text is Markdown. Book references are links `lh://source/<id>?page=N&q=<quote>`; the UI renders them as page chips that navigate and highlight. Quotes the user attached are stored on the user message.

Message shapes (added 2026-12-04 by the server build; everything beyond the original fields is optional):
- user: `{id, role: "user", turn_id, text, quotes?, source?, device, view_state?, walkthrough?, to?, steer?: true, intake?, at}` (`intake`: §Book guide, memory, intake and plans). A user message with `walkthrough` is a step control press (below), not something the learner wrote; `to` (added 2026-12-05) is the walkthrough state it led to.
- assistant: `{id, role: "assistant", turn_id, text, tools?: [{name, args, status, summary?, offset?}], skill?, walkthrough?: {active, step, total, title?}, suggestions?: [string], stopped?, error?: {code, message}, model?, cost?, context?, at}` (`context`: §Compaction)
- **Tool calls in the text:** clients don't show the tutor's bookkeeping calls (`use_skill`, `end_skill`, `suggest_replies`, `walkthrough_step`, `walkthrough_end`: the chips, step header and dividers show their effect); summaries are phrased as results ("Read pages 39–41, showed p. 39, highlighted 2 passages on p. 39"). `tools[].offset` is a character offset into `text` (as stored, after leading whitespace is trimmed). Clients split `text` at the offsets and show each run of consecutive calls as one collapsible line between the text segments (collapsed by default, a summary such as "Read pages 65–67, searched 2×"; expanded, one line per call built from `args` and `summary`; errors in red with `summary` as the reason). Calls without `offset` (older messages) go before the text.
- **Page references:** every page or section the tutor mentions is an `lh://source` link (system prompt). Bare "p. 12", "pp. 25–28" or "page 12" left in an answer are linked by the server to the book in view (else the chat's book) before the message is stored; a range links to its first page.
- **Chips:** `lh://` link chips are inline and wrap like words; link texts over 60 characters are clamped with "…" and the full text is in the tooltip.
- **Walkthrough step controls:** when the latest assistant message has `walkthrough.active`, show "Step n of total" with Back / Next / ×. They send `chat_send` with `walkthrough: "prev" | "next" | "exit"` and a `text` ("Back", "Next", "End walkthrough"; older clients sent "Stop").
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
- `PATCH /api/p/{p}/sources/{id} {title?, folder?}` → the book's `source.json` without `sizes` (as in the list). `title` drops `title_from`, so extraction keeps your title instead of the PDF's. `folder` moves the book into a book folder on Home (`""`/`null` = the top level; one level, no `/`, at most 80 characters); the files stay where they are.
- **Book folders** (added 2026-12-06): `folder` in `source.json`; `sources/folders.json {v, folders: [name…]}` keeps folders that have no books yet. `GET /api/p/{p}/book-folders` → `{folders}` (that list plus the folders books are in). `POST … {name}` → 201 `{name, folders}` (idempotent). `PATCH …/book-folders/{name} {name}` renames it and every book in it in one commit (404 unknown, 409 the new name exists). `DELETE …/book-folders/{name}` → 204, 409 while it has books. Upload accepts a `folder` form field (uploads made inside an open folder). Home shows a folder as one card with its count; it opens into its books, newest first. Books go in by drag and drop or their ⋯ menu (Move to folder: a folder, Top level, New folder…); a folder's ⋯ menu has Open, Rename and Delete (empty only).
- **Deleting a book:** `trash` with `["sources/<id>/", "annotations/<id>.jsonl", "ink/<id>/", "bookmarks/<id>.json"]`; notes and maps that link to it stay. The PDF stays in the blob store, so `restore` brings the book back whole.
- **Deleting a chat:** `trash` with `["chats/<id>.jsonl"]`.

## Client tools (server → the device that sent the chat message)
Sent as server→client WebSocket requests (`hub.request`). The web app answers them, on the PC and in the iPad app alike.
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
  - The client computes geometry from pdf.js glyphs. Quotes that can't be found are reported back as `missing: [...]`.
- `clear_annotations {source}` → `{ok}`
- `map_mermaid {mermaid, id_prefix}` → `{elements, nodes}`: Mermaid → new Excalidraw elements at their own origin (ids `<id_prefix><node id>` for nodes and edges), `nodes` = Mermaid node id → element id. Errors `bad_mermaid` (syntax, with the parser's message) and `unsupported_diagram`. Answered by the web app; see §Maps.
If no device answers: `no_reader`; if the device that sent the message is away (an iPad app in the background), the tool waits for it first (§Reconnecting) and fails with `device_away`.

Each call goes to exactly one connection of that device: a connection whose `kind` doesn't end in `-panel` before a panel, then the most recent. The iPad app's web view connects with `kind: "ipad-web"`. The server verifies every quote before sending it: in `navigate`, `highlight` and `annotate`, `page` is the verified page and `quote` is the page's own text for the passage. `navigate` and `highlight` also carry optional `prefix`, `suffix` (≤ 32 chars of page text) and `rects` (display space, the 0005 fallback). Clients may use these to break ties or to fall back on when their own search fails.

## Reconnecting (added 2026-12-05)
A device's socket can drop at any time. The common case is the iPad app going to the background: WKWebView suspends the page, and the socket dies or hangs. None of this may stop a turn or leave a client showing one that is over.
- **Turns are detached from connections.** A turn runs to its end whatever happens to the socket it came on. Only `chat_stop`, a voice barge-in (`interrupt`), steering rules (§Steering) or an error end it. `chat_send` and `chat_stop` are handled to the end even if their socket closes meanwhile; their reply is then dropped.
- **Replay buffer.** The server keeps every `chat_delta`, `chat_tool`, `chat_steer` and `chat_user` of a running turn, numbered by `seq`, until the turn ends. Client → server `chat_sync {chat_id, turn_id?, since?}` → `{chat_id, running: {turn_id, seq, events: [{type, payload}]} | null}`:
  - `events` are the turn's events after `since` when `turn_id` is the running turn, else all of them. Consecutive `chat_delta` are joined into one, which carries the last one's `seq`.
  - `running: null`: no turn is running in that chat. A client that was following one missed its end, so it reloads the chat (`GET /chats/{id}`): the turn's final message is in the file before the turn stops counting as running.
- **Web client:**
  - It applies a running turn's events in `seq` order, each once. A duplicate (`seq` ≤ the last applied) is dropped. A gap (`seq` > last + 1) is held back, and `chat_sync … since: last` fills it. An event of another turn while it follows one means that turn ended unseen: it syncs first.
  - It asks `chat_sync` for the open chat and every chat it follows a turn in: on every (re)connect, when the page comes back, and when a chat is opened (a turn started elsewhere, or before a reload, streams on from there).
  - Every `chat_send` carries `msg_id`. If the socket drops before the reply, the client checks after reconnecting whether the chat file has that message. If it does, the server took it, and the sync shows its turn. If not, the text goes back to the composer.
  - Queued steers that the file lacks once the missed turn has ended were never read, so they go back to the composer (as after a stop).
- **Reconnect timing (web):** with backoff after a drop (0.5 s doubling, at most 10 s). It reconnects at once on `visibilitychange` (visible), `pageshow`, `online` and the shell's `app_active`. A socket that still looks open then gets a `ping`. With no reply within 4 s, the client replaces it, because a suspended page's socket can die without a close event. A handshake that hangs for 10 s is retried. While the socket is down, the chat shows a slim "Reconnecting…" line (after 1.2 s, so a quick reconnect doesn't flicker), not an error.
- **Client tools while the device is away.** `hub.request` sends to the device that sent the message (§Client tools). When that device has no connection, the tool waits for it to come back for up to `LEARNHUB_TUTOR_DEVICE_GRACE` seconds (default 45). The device's next `hello` releases it, and after 1 s (for the page to settle) the tool runs.
  - A connection that drops after the request went out is retried on the device's next connection within the same grace, for the tools that are safe to repeat (`get_view_state`, `navigate`, `annotate`, `clear_annotations`). Otherwise the tool fails with `device_lost`.
  - If the device is still away at the end, the model gets `{error, code: "device_away"}`. The error says the reader is not visible right now, not to call reader tools again this turn, and to continue in text with `lh://` links. The rest of that turn's client tools don't wait again (they fail at once unless the device is back).
  - **`highlight` never waits.** With the device away, the server writes the annotation record itself (author `ai`), as with no reader at all. The reader shows it when it opens or reloads the book. That is the "queue": the record is the queue, and the model gets the annotation id at once.
  - **`annotate` (transient marks) is not queued.** Marks drawn minutes later on a page the learner may have left would be noise. It waits and then errors like the rest.
  - The turn's first `get_view_state` (the screen context) doesn't wait: it falls back to the device's last `view_state`, which the server keeps after the device leaves.
- **Voice calls.** In the iPad app a call ends when the app goes to the background: on `visibilitychange` (hidden) or `pagehide`, the web app hangs up (it leaves the room and releases the audio session). Nothing keeps audio alive in the background. The worker leaves when the learner does. A voice turn in progress runs on and is stored as text. Its gated visual tools stop waiting for speech once no voice worker is connected, and its client tools don't wait for the device (no grace) once the call is over. On any host, a call whose room dropped while the page was away is cleared when the page comes back, so the call UI never stays on a dead call.
- **Workers authenticate with a header.** The voice worker sends `Authorization: Bearer <worker token>`. `?token=` in the WebSocket URL still works for one release, but it is deprecated because URLs end up in access logs. The server redacts `token=` (and `access_token=`, `key=`) from uvicorn's access and error logs.

## Notes (0017)
`notes/<folder…>/<slug>.md` with frontmatter `title`, `created`, `updated`, `author: you|ai`, optional `anchor: {source, page, quote, prefix?, suffix?}` (0005). Images next to the note (`<slug>.assets/…`) or `/api/blobs/<sha>`. Ink: `<slug>.pkdrawing`, `<slug>.ink.png`, `<slug>.ink.json` in note coordinates; the note column is **720 CSS px wide** (scaled to fit). Body Markdown: math `$…$`/`$$…$$`, fenced code, images, `lh://` links. A fenced ` ```mermaid ` block stays plain Mermaid in the file; the app renders it as a diagram (Pele, loaded on demand), with an edit mode (source + live preview), inline errors and "Copy to map" (§Maps, Mermaid).

**Note ink** (added 2026-12-04, spike S8). Written only by the iPad; every client finds it from the note's path:
- Files: `notes/<folder…>/<slug>.md` → `notes/<folder…>/<slug>.pkdrawing`, `.ink.png`, `.ink.json`, next to the note. They move with the note (the web's move copies them).
- **Note coordinates:** CSS px from the top-left corner of the note column `#note` (its border box, which holds the title, the meta line and the body), unzoomed. The column is 720 px wide on every host and lays out the same: bundled Inter, integer line heights, and a meta line of fixed height.
- `.pkdrawing`: strokes in note coordinates. `.ink.png`: `PKDrawing.image` of `[0, 0, 720, h]` at scale 3 (2160 × 3h px), light appearance, rendered in bands of at most 2000 pt and stitched (GPU texture limit). `h` follows the ink, not the text: the bottom of the lowest stroke + 2, rounded up. `.ink.json`: `{v: 1, w: 720, h, scale: 3, layer: "<slug>", space: "note column (top-left origin)"}`.
- Saving: the `.pkdrawing` is written locally on every change. After a pause in writing it is queued in the outbox, then the PNG and the sidecar are rendered in the background and queued after it (whole-file PUTs with `If-Match`, as for PDF ink). Erasing every stroke deletes all three files.
- **PC:** the PNG is an `<img>` at the column origin, stretched to `w × h` note px, under the column's zoom, `pointer-events: none`. The column is at least `h + 160` px tall.
- The text and the ink don't move together (0017): text inserted above a drawing moves the text, the ink stays.

## Maps
`maps/<folder…>/<slug>.excalidraw` in the S7 normalized format (`apps/web/S7-RESULTS.md`). Links: `lh://source/<id>?page=N&q=…`, `lh://note/<path>`, `lh://map/<path>`.
On an element, `customData.lh` is `{anchor: {source, page, quote: {exact}}}`, `{note: "<path under notes/>"}` or `{map: "<path under maps/>"}`, and `link` is derived from it as the `lh://` URL above (S7's `{artifact}` and `lh:anchor/…` forms are replaced). The server's `map_add` writes this. Its normalizer (`apps/server/learnhub/tutor/maps.py`) is checked byte for byte against `apps/web/src/map/mapFile.ts` in server CI.

**Mermaid.** A Mermaid diagram becomes ordinary, editable elements (shapes with bound labels, arrows bound to them, text, lines), converted by `@excalidraw/mermaid-to-excalidraw` (layout by Pele, no Mermaid runtime). Flowchart, sequence, class, state, ER, Gantt, quadrant and timeline diagrams convert; other types are refused (`unsupported_diagram`), never stored as images. The diagram is placed as one block at the nearest free spot (16 px margin): nothing already on the map moves, nothing overlaps. Elements the AI adds carry `customData.by = "ai"`.
- In the app: "Insert a diagram" on the map (code box, live preview of the elements, Insert); placed around the viewport centre.
- The tutor: `map_add_mermaid {path, mermaid, near?, links?, title?}`. `near` is an element id, or an `lh://` link of an element on the map (placed below it, else right of everything); `links` maps Mermaid node ids to `lh://` URLs (passage quotes verified, as in `map_add`). The server sends the client tool `map_mermaid` (§Client tools) to a connected web app (the sender's first), then checks the elements, places them, sets links and writes the map with its normalizer in the turn's commit. A syntax error comes back to the model (`bad_mermaid`).
- With no app connected (or none answering), the server writes a **pending diagram**: a placeholder rectangle with `customData: {by: "ai", kind: "mermaid", mermaid, links: {<node id>: <customData.lh>}}` and a bound label. The web app converts it when the map is opened: the diagram goes to the free spot nearest the placeholder (element ids `<placeholder id>_<node id>`, so two devices agree), the placeholder is removed and the map saved. `map_read` lists it as `{type: "pending_mermaid", mermaid}`.

## Collections
`collections/<name>.jsonl` via record ops. Item: `{id, term, translation?, gloss?, example?, tags?, first_seen: {source, page, quote}, added, author}`.

## Annotations
`annotations/<source>.jsonl` via record ops. Record: `{id, kind: highlight|ai, color, anchor: {page, quote, prefix?, suffix?, rects?}, comment?, note?: "<note path>", created, author}`.

## iPad bridge (web app ↔ native shell, 0003, 0023)
The iPad app is the web app in one full-screen WKWebView. Before any page script the shell injects `window.lhHost = {host: "ipad", device, ink: true, version: 2}`. `device` is the iPad's device name (`ipad-<uuid>`): the web app uses it in `hello {device, kind: "ipad-web"}` and in `chat_send.device`, and answers client tools itself. The shell logs in natively (0019) and sets its device token as the `lh_session` cookie; WebKit's page zoom stays at 1 (`user-scalable=no`), so 1 CSS px = 1 pt for the ink layer.

Envelope as on the WebSocket: `{id, type, payload}` → `{id, ok: true, result}` | `{id, ok: false, error: {code, message}}`. Web → native: `await window.webkit.messageHandlers.lh.postMessage(env)` resolves to the reply envelope. Native → web: the shell calls `window.lhBridge.receive(env)`; events have `id: ""`.

**Web → native**
- `voice_audio_session {active}` → `{ok, granted?}`: before getUserMedia the shell sets the audio session to `.playAndRecord` / `.voiceChat` (echo cancellation); `{active: false}` after hang-up (S9).
- `auth_required {logout?}`: the web app got a 401, or the user logged out on the projects page (`logout: true`, the session is already revoked). The shell shows its login screen; queued ink waits for the next login.
- `ink_layout {seq, scrollers: [Scroller], occluders: [[x, y, w, h]]}`: every ink scroll container on screen, sent in the same frame as any change of their layout (zoom, spread, Pages flip, resize, pane moves, a note growing) and never for scrolling alone. `occluders`: web UI floating over the pages (menus, popovers, the ink capsules), viewport px; the shell shows no ink there.
  - `Scroller = {id, project, rect, content, scroll, scale, zoomable, pages, surfaces, shas}`: `rect` = the scrollport in viewport px; `content` = `[scrollWidth, scrollHeight]`; `scroll` = `[scrollLeft, scrollTop]` at the time; `scale` = CSS px per layer pt (the reader's zoom, the note column's zoom); `zoomable`: a reader (the shell's pinch zooms it).
  - `pages = {prefix: "ink/<source>/", first, rects: [x, y, w, h, …]}`: page `first + i` is at `rects[4i…4i+3]`, content px. Every page in scroll mode, the row on screen in Pages mode. Its layer is `prefix` + the page number in 4 digits.
  - `surfaces = [{layer: "notes/…/<slug>", kind: "note", rect}]`: the note column `#note`, content px.
  - `shas = {layer: sha}`: the server version of each layer's `.pkdrawing` (layers without one are absent); `null` while the file list is loading.
- `ink_tool {tool, color, width, eraser}`: `tool` is `pen | highlighter | eraser | lasso | select`; `color` `#rrggbb`; `width` in layer pt; `eraser` `stroke | pixel`. `select` = the Pencil selects text instead of drawing.
- `ink_undo {action: "undo" | "redo"}`.
- `fullscreen {active}` (added 2026-12-05, spec 12): the web app entered or left full screen (F, Esc, the palette). WKWebView has no Fullscreen API, so the web only hides its own chrome; the shell hides the status bar (`prefersStatusBarHidden`) and any chrome of its own while `active`, and shows them again on `false`, a reload or a new page load.

**Native → web** (events)
- **Tab shortcuts** (added 2026-12-05, spec 12; full-screen web app). WKWebView never receives ⌘-digits, Ctrl+Tab or ⌘W, so the shell registers them as `UIKeyCommand`s (with `wantsPriorityOverSystemBehavior = true`, discoverability titles for the ⌘-hold overlay) and forwards each press as a request; the web replies `{ok: true}`:
  - `tab_select {index}`: ⌘1 … ⌘9 → `index` 1 … 9; 1–8 are the tabs after Home in bar order, 9 is the last tab.
  - `tab_step {dir}`: Ctrl+Tab and ⌘⇧] → `dir: 1`; Ctrl+Shift+Tab and ⌘⇧[ → `dir: -1` (wraps).
  - `tab_close {}`: ⌘W closes the focused tab (Home stays).
  - The shell sends them also while a text field has focus, like a browser does. Other keys (⌘K, ⌘J, F, Esc, Alt+…) reach the web view as normal key events and need nothing from the shell.
- `ink_state {canUndo, canRedo}`; `ink_tool_changed {tool?, color?, eraser?}` (Pencil double-tap / squeeze changed the tool); `ink_palette {}` (they asked for the colours).
- `ink_extent {layer, h}`: the bottom of a note's ink in note px (0 = none). The note is at least `h` + 480 px tall.
- `app_active {}` (added 2026-12-05, §Reconnecting): sent on `UIApplication.didBecomeActiveNotification`, because WebKit doesn't always fire `visibilitychange` after a long suspension. The web app checks its socket, reconnects at once if needed, and resyncs the chat.
- `ink_pinch {scroller, phase: "begin" | "change" | "end", scale, x, y}`: a pinch over a reader driven by the shell (viewport px); the reader zooms as for its own touch pinch. The app doesn't send it today (the UI tests do): the reader handles touch pinches itself (a CSS transform on the page layer while the gesture runs, reported in `ink_layout` on every step, then a re-render once the fingers lift; never while they are down, even holding still). A report that is the previous one scaled about a point (every gesture step) zooms and shifts the shell's canvas; only a real re-layout re-assembles its drawing.
- `pencil_active {active}` (added 2026-12-05): `true` on the first sign of the Pencil (a touch-down anywhere, hover on iPads that have it, a double-tap or squeeze), `false` after 25 s without any (not during a stroke); sent again with `true` after a page load while active. The web shows its Pencil strip and the undo capsule only while active (never at launch, never for fingers alone) or when opened by hand from the reader's capsule; Done hides them until the Pencil has gone idle and comes back.
- `keyboard {bottom}` (added 2026-12-05): the strip at the bottom of the web view (pt = CSS px) covered by the keyboard: the full on-screen keyboard or iPadOS's compact shortcut bar (hardware keyboard or Pencil), from `keyboardWillChangeFrame`/`DidChangeFrame`/`WillHide`; `0` when hidden or floating away from the bottom edge; sent on every change and again after a page load. The web sets `--kb` and lifts its bottom-anchored overlays (the walkthrough step pill, the back pill, the zoom readout) and keeps the floating chat above it. In a browser the visual viewport's hidden bottom stands in for it.
- `ink_tap {x, y}`: a Pencil tap outside the ink areas (or with the Select text tool): the web app clicks there. `ink_select {phase, x, y}`: a Pencil drag with the Select text tool: the web app selects from the drag's start to the point, as a mouse drag would.

**Ink.** Files and formats are those of 0006 and §Notes "Note ink": `ink/<source>/<page:04>.pkdrawing|.ink.png|.ink.json` in page display space (PNG `[0, 0, w, h]` at scale 3, sidecar `{v: 1, w, h, scale: 3, page}`), notes in note coordinates. The shell draws them with one PencilKit canvas per scroller over the web view, clipped to the scrollport, synced every frame to WebKit's native scroll view for that element, with `zoomScale = scale`; the web app doesn't show the PNGs. Strokes belong to the page (or note) under their centre. Input: fingers and the trackpad/mouse pointer always go to WebKit (scroll, select, tap, long-press); WebKit never gets the Pencil; the Pencil draws in the ink areas, taps elsewhere, and selects with the Select text tool. ⌘⇧D toggles Select text. With the lasso, the canvas takes touches in its pane.

## Bookmarks
`bookmarks/<source>.json` = `{v: 1, pages: [N, …]}`, written whole with version checks by the reader (both hosts).
