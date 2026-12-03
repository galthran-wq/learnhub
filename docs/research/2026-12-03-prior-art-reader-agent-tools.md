# Prior art: tools for an agent inside a PDF reader

Date: 2026-12-03 · Method: shallow clones (source read, no code run) and vendor docs · Evidence: verified (repos), vendor (Nutrient, Syncfusion)

## llm-for-zotero: github.com/yilewang/llm-for-zotero (AGPL-3.0, v3.9.23): ideas only
**Tools:**
- `annotate_pdf {attachmentId, text (exact quote), pageIndex?, occurrence?, color?, comment?, annotationType}`. A model call that passes `selection` is refused.
- `annotation_update`.
- `reader_open {itemId|attachmentId|annotationId, pageIndex?|pageLabel?}`.
- `note_write` (find/replace patches), `paper_read`, `undo`.

**Quote → rectangles** (`src/services/pdf/pdfAnnotationResolver.ts`):
- reads the reader's own pdf.js per-character rectangles;
- a matcher that tolerates layout artifacts (hyphens, ligatures, line numbers), but every real token must match in order;
- rectangles merged per line;
- if the quote matches in more than one place, it fails and asks for `pageIndex` + `occurrence`;
- "never estimate coordinates".

**Approval and undo:** every write gets a confirmation card, an inverse operation is recorded, and `undo` reverts writes newest first.

**Known issues:** #535 (the post-write check always says "unverified", which blocks the turn); #580 (the tool guidance described the wrong capabilities).

## MCP Apps pdf-server: modelcontextprotocol/ext-apps `examples/pdf-server` (Apache-2.0), used by Anthropic's view-pdf skill
- `display_pdf {url, page?}` returns a `viewUUID`.
- `interact {viewUUID, commands:[…]}`. Commands: `navigate`, `search`, `search_navigate`, `zoom`, `add|update|remove_annotations`, `highlight_text{query, page?, color?, content?}`, `get_text`, `get_screenshot`, `get_viewer_state`, `save_as`.
- `get_viewer_state` returns `{currentPage, pageCount, zoom, displayMode, selectedAnnotationIds, selection:{text, contextBefore, contextAfter, boundingRect}|null}`.
- **The pattern worth copying:** commands are queued per view; the viewer long-polls; reads wait for the viewer's reply, matched by `requestId`; the viewer pushes the current page text with the selection marked.
- **Weak spot:** quote → rectangles works only within a single pdf.js span on the rendered page.
- Persistence: a diff in localStorage; `save_as` writes real PDF annotations with pdf-lib.

## pdf-reader-writer-mcp: github.com/david-wang-0/pdf-reader-writer-mcp (MIT)
- Tools: `page_text(page, to?, lines?)`, `context`, `locate(page, text)`, `outline`, `annotations`, `mark_text(page, text, note?, style, color?)`, `add_note`, `remove_annotation`.
- Viewer side: `viewer_state`, `get_selection`, `goto`, plus a hook that adds "user is reading X, page N" to each prompt.
- Quote matching (`pdf.py _find_quads`), in order:
  1. PyMuPDF `search_for(quads=True)` with dehyphenation off (it's broken in PyMuPDF 1.27–1.28);
  2. collapse whitespace and retry;
  3. a tolerant line matcher (NFKC, casefold, soft hyphens).
- Persists real PDF annotations, protected by `flock`.
- Gotchas: tight line spacing makes recovered highlight text pick up neighbouring words; two-column layouts come out in odd reading order.

## Commercial SDKs (API names only)
- **Nutrient:** `search`, `getAnnotations`, create/update/delete annotation, `setViewState`.
- **Syncfusion WebMCP:** `navigateToPage`, `searchText`, `getPageText`, `getViewerState`, `add/edit/deleteAnnotation`, `retrieveAnnotations`, `undoRedo`, `setZoom`. A `beforeWebMcpToolExecute` hook can cancel a call.

## Sources
- https://github.com/yilewang/llm-for-zotero · https://yilewang.github.io/llm-for-zotero/manual/
- https://github.com/modelcontextprotocol/ext-apps (examples/pdf-server) · https://github.com/anthropics/knowledge-work-plugins (pdf-viewer)
- https://github.com/david-wang-0/pdf-reader-writer-mcp
- https://www.nutrient.io/guides/web/ai-assistant/ai-agent-tools/tool-reference/
- https://help.syncfusion.com/document-processing/webmcp/pdfviewersdk
