# 04: Agent and tools

Decisions: [0005](../decisions/0005-quote-anchors.md), [0021](../decisions/0021-pdfium-not-pymupdf.md), [0007](../decisions/0007-harness-pydantic-ai.md), [0008](../decisions/0008-no-mcp-in-core.md), [0009](../decisions/0009-single-vm-gvisor-sandbox.md), [0010](../decisions/0010-no-approval-git-undo.md), [0012](../decisions/0012-no-vector-db.md), [0016](../decisions/0016-no-database-files-and-object-store.md)

## Harness
- A pydantic-ai loop. It provides streaming, compaction, steering (messages mid-run), untrusted-content fencing, and a cost ledger with monthly and daily caps.
- **Models are pluggable** through configuration (OpenRouter by default; any OpenAI-compatible or self-hosted endpoint). Prompt caching where the provider supports it.
- **Context sent each turn:**
  - the system prompt;
  - the active strategy's rules ([05](05-tutor.md));
  - `PROJECT.md`;
  - the `MEMORY.md` index;
  - the view state (source, page, selection);
  - the visible page text (capped);
  - the recent thread (older messages are compacted into a summary).

## Tools
These are plain Python functions in one tool list (pydantic-ai tools) and are independent of any framework. They can later be exposed as an MCP server unchanged.

| Tool | Params | Runs on |
|---|---|---|
| `get_view_state` | — returns `{source, page, page_count, zoom, visible_pages, selection{text, page, before, after}?}` | client; also sent automatically with every user message |
| `outline` | `source` returns the table of contents with pages | server |
| `read_pages` | `source, start, end (≤10)` returns numbered lines | server (cached) |
| `search` | `query, scope: source\|workspace` | server (ripgrep over page text, artifacts, annotations and past threads) |
| `locate_quote` | `source, quote, page?` returns `[{page, occurrence, context}]` | server |
| `highlight` | `source, quote, page?, occurrence?, color?, note?` | server verifies the quote (§Quote verification), writes the annotation and notifies the client |
| `navigate` | `source, page? \| annotation? \| quote?` | client: jumps, and keeps a "← back" stack |
| `create_artifact` / `edit_artifact` | `slug, body_md, anchors?` / `slug, patch` | server |
| `canvas_add` / `canvas_get` | `artifact, page, {type, x, y, w, h, md\|src\|anchor}` returns `{id, element}` / the page JSON | server (writes the file; an open iPad canvas updates) |
| `attach` | `artifact, anchor` | server |
| `open_artifact` | `slug` | client |
| `view_page` | `source, page, region?` returns an image (figures, handwriting) | server (PDFium render) |
| `collection_upsert` / `collection_find` | `name, item` / `name, query` | server |
| `memory_update` | `section, content` (curated, not appended) | server |
| `bash` | `cmd` (sandboxed; cwd = project repo) | server sandbox: grep, SVG generation, Python and plots |

## Quote verification
Verified by spike S3: 0 wrong highlights over 610 cases. Full rules are in [0005](../decisions/0005-quote-anchors.md).

Result shape: `{status: ok|corrected|ambiguous|not_found, page, occurrence, start, end, rects, corrected_from?, continued?, candidates?, suggestion?, reason}`. A `suggestion` (the nearest passage for a `not_found`) is never highlighted.

- Try an exact match on the given page first, then a normalized match, then search the whole document. If the match turns up on another page, return `corrected_from`.
- **If the quote is ambiguous, ask for `occurrence`. If it isn't found, refuse.** Never guess coordinates.
- `navigate` with an unverified quote still goes to the page but doesn't highlight, and tells the model why.

## Execution model
- Server tools run inside the agent loop.
- Client tools are sent to the connected client over a WebSocket as `{id, type, payload}`, the same messages the iPad shell's bridge uses ([0003](../decisions/0003-swift-shell-not-capacitor.md)). The caller times out; with no client connected, they return `"no reader connected"`.
- Each AI turn that changes files becomes **one git commit** (`ai: …`). Undo means reverting that commit.
- AI highlights appear immediately in a distinct "AI" style, and you can reject each one with one tap.
