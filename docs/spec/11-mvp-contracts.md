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

## Chat over the project WebSocket
Client → server request `chat_send`:
```
{chat_id?: string, text: string, quotes: [{source, page, quote, anchor?}], source?: string, device: string}
→ reply {chat_id, turn_id}
```
Server → client events (`id: ""`), all with `{chat_id, turn_id}`:
- `chat_delta {text}`: streamed assistant text
- `chat_tool {name, args, status: started|done|error, summary?}`
- `chat_done {message}`: final assistant message (same shape as stored)
- `chat_error {code, message}`
Client → server `chat_stop {chat_id, turn_id}`.

REST: `GET /api/p/{p}/chats` → `[{id, title, source?, updated}]`; `GET /api/p/{p}/chats/{id}` → `{id, title, messages: [...]}`; `POST /api/p/{p}/chats {source?}` → new chat. Storage: `chats/<id>.jsonl` in the workspace.

Assistant message text is Markdown. Book references are links `lh://source/<id>?page=N&q=<quote>`; the UI renders them as page chips that navigate and highlight. Quotes the user attached are stored on the user message.

## Client tools (server → the device that sent the chat message)
Sent as server→client WebSocket requests (`hub.request`). The web app answers them on PC; on iPad the web panel forwards them over the bridge to the native reader and returns the result.
- `get_view_state {}` → `{source, page, visible_pages, selection?}`
- `navigate {source, page, quote?}` → `{ok}`
- `highlight {source, quote, page?, color?, note?}` → `{ok, annotation_id}` (creates an annotation record, kind `ai`)
- `annotate {source, items: [...]}` → `{ok}`, transient page annotations, items:
  - `{kind: "arrow", from: {page, quote}, to: {page, quote}, label?}`
  - `{kind: "brace", span: {page, quote}, label?}`
  - `{kind: "underline", span: {page, quote}}`
  - `{kind: "margin_note", at: {page, quote}, text}`
  - The client computes geometry from the text layer (PC) or PDFKit selections (iPad). Quotes that can't be found are reported back as `missing: [...]`.
- `clear_annotations {source}` → `{ok}`
If no device answers: `no_reader`.

## Notes (0017)
`notes/<folder…>/<slug>.md` with frontmatter `title`, `created`, `updated`, `author: you|ai`, optional `anchor: {source, page, quote, prefix?, suffix?}` (0005). Images next to the note (`<slug>.assets/…`) or `/api/blobs/<sha>`. Ink: `<slug>.pkdrawing`, `<slug>.ink.png`, `<slug>.ink.json` in note coordinates; the note column is **720 CSS px wide** (scaled to fit). Body Markdown: math `$…$`/`$$…$$`, fenced code, images, `lh://` links.

## Maps
`maps/<folder…>/<slug>.excalidraw` in the S7 normalized format (`apps/web/S7-RESULTS.md`). Links: `lh://source/<id>?page=N&q=…`, `lh://note/<path>`, `lh://map/<path>`.

## Collections
`collections/<name>.jsonl` via record ops. Item: `{id, term, translation?, gloss?, example?, tags?, first_seen: {source, page, quote}, added, author}`.

## Annotations
`annotations/<source>.jsonl` via record ops. Record: `{id, kind: highlight|ai, color, anchor: {page, quote, prefix?, suffix?, rects?}, comment?, note?: "<note path>", created, author}`.
