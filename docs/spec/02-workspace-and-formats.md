# 02: Workspace and file formats

Decisions: [0001](../decisions/0001-workspace-is-a-git-repo.md), [0005](../decisions/0005-quote-anchors.md), [0006](../decisions/0006-ink-storage.md), [0016](../decisions/0016-no-database-files-and-object-store.md), [0021](../decisions/0021-pdfium-not-pymupdf.md), [0017](../decisions/0017-notes-are-block-documents-with-ink.md)

## Layout (one project = one git repo)
```
<project>/
  PROJECT.md                  # goal, sources, conventions (yours; similar to CLAUDE.md)
  MEMORY.md                   # learner model, curated by the AI (see 05)
  sources/
    <source-id>/
      source.json             # see §Source
    folders.json              # book folders on Home, kept while empty (§Source)
      pages/0001.txt …        # extracted page text (canonical; greppable)
  annotations/
    <source-id>.jsonl         # one annotation per line
  ink/
    <source-id>/0143.pkdrawing  # ink written on PDF page 143
    <source-id>/0143.ink.png
    <source-id>/0143.ink.json   # {w, h, scale} of the PNG
  notes/
    <folder…>/<slug>.md       # a note: Markdown with frontmatter (§Note)
    <folder…>/<slug>.pkdrawing  <slug>.ink.png  <slug>.ink.json   # its ink, if any
  maps/
    overview.json             # any number of maps; nodes can link to submaps
    ch03.json
  collections/
    vocab.jsonl
  threads/
    <thread-id>.jsonl         # chat history (messages + tool calls)
```
- **PDF bytes are not in git.** They live in an S3-compatible object store keyed by sha256 (self-hosted SeaweedFS, or R2), and `source.json` points to them.
- There is no database and no cache: page text is extracted once on upload, and search is ripgrep over the repo.

## Source
`sources/<id>/source.json`, written by the server on upload ([0020](../decisions/0020-server-api-and-sync.md)):
```json
{"v": 1, "id": "sicp", "title": "Structure and Interpretation…", "filename": "sicp.pdf",
 "sha256": "…", "size": 4890123, "blob": "/api/blobs/<sha256>", "status": "ready", "added": "2026-12-04T15:00:00Z",
 "pages": 657, "sizes": [[612, 792], …], "toc": [{"title": "1 Building Abstractions", "page": 21, "level": 1}]}
```
- `status` is `processing` until page text, sizes and TOC are extracted, then `ready` (or `error` with `error`).
- `sizes` are display page sizes in pt (CropBox clipped to MediaBox, `/Rotate` applied), one per page, so readers lay out pages without opening each one.
- `toc` pages are 1-based physical pages (`null` if an entry has no destination).
- `blob` is where clients fetch the PDF bytes; `sha256` is the key in the object store.
- `folder` (optional) is the book's folder on Home, one level. Moving a book changes only this field; ids and paths stay. `sources/folders.json` (`{"v": 1, "folders": ["French"]}`) lists the book folders so that empty ones persist.
- `lang` (optional) is the book's language: its highlights' pronunciations are read aloud in it. Unset, it is guessed from the page text ([11](11-mvp-contracts.md) §Annotations, Pronunciations).

## Page text (canonical)
- Extracted on upload with PDFium ([0021](../decisions/0021-pdfium-not-pymupdf.md)) into `pages/NNNN.txt` (four digits, more for books over 9,999 pages): line breaks as `\n`, C0 controls stripped. This is the single canonical text that the server and both readers match against.
- Normalize before comparing (verified by spike S3):
  - NFKC, then keep only letters and digits, lowercased;
  - strip C0 control characters;
  - rejoin hyphenated line breaks;
  - matches must start and end on word boundaries; a change in font size or baseline also counts as a boundary;
  - quotes shorter than 16 chars must also match punctuation;
  - a space-insensitive fallback level.
- A matching index is cached next to `pages/` (about 5–7 s to build per 1,000-page book, once on upload).

## Anchor and annotation (W3C Web Annotation style)
```json
{
  "id": "ann_01J…",
  "source": "src_sicp",
  "author": "user" | "ai",
  "kind": "highlight" | "comment" | "question",
  "color": "yellow",
  "target": {
    "page": 143,
    "quote": { "exact": "…", "prefix": "…32 chars", "suffix": "…32 chars" },
    "position": { "start": 1204, "end": 1290 },
    "rects": [[x1, y1, x2, y2]]
  },
  "body": "markdown comment",
  "created": "2026-12-03T14:00:00Z",
  "thread": "thr_…"
}
```
- `page` is the **1-based physical page index**, not the printed page label.
- `position` holds character offsets within that page's canonical text.
- `rects` are in **display page space** (CropBox-relative, rotation applied, top-left origin, points), one per visual line. They are the fallback whenever a reader's own text search fails.
- `continued: {page, position, rects}` (optional) is set when a quote crosses a page break.
- The quote may contain `…`; the anchor then covers the full passage from head to tail.
- Each reader resolves `quote` to rectangles with its own text engine ([03](03-reader-and-ink.md)).
- Removing an annotation deletes its line; git keeps the history.

## Note
One kind of note ([0017](../decisions/0017-notes-are-block-documents-with-ink.md)): `notes/<folder…>/<slug>.md`, Markdown with frontmatter.
```markdown
---
title: Chapter 3 exercises
created: 2026-12-04T14:00:00Z
anchor: {source: sicp, page: 160, quote: {exact: "Exercise 3.1"}}   # optional: pinned to a passage
---
Blocks: headings, text, lists, code, math ($…$, $$…$$), images, SVG, quotes.
Citations are links: [p.143](anchor:ann_01J…) or [p.12](sicp#page=12).
```
- Folders are plain directories. Images live next to the note (or as blobs).
- Ink over a note uses the [Ink](#ink) files with the note's slug, in note coordinates (fixed column width).

## Ink
Ink is written on iPad only, and stored per layer as two files plus a sidecar ([0006](../decisions/0006-ink-storage.md)):
- `*.pkdrawing`: PencilKit data, the editable source of truth.
- `*.ink.png`: rendered by PencilKit (`PKDrawing.image`, scale 3, light appearance), covering exactly the page. It is pixel-identical; the PC viewer and AI vision use it. `*.ink.json` holds its `{w, h, scale}` in pt.
- The drawing is saved immediately on every change; the PNG follows in the background and is rebuilt on load if it is stale.

Layers sit in PDF page coordinates (for PDF ink) or note coordinates (for notes), so they line up at any zoom.

## Thread
`threads/<id>.jsonl`: one JSON object per message:

`{role, content, tool_calls?, tool_results?, strategy, view_state?, at}`

Threads are written by the server as the chat happens and committed at the end of each AI turn, together with any files that turn changed. Old chats are searchable with grep, by you and by the AI.

## Collection item (example: vocabulary)
```json
{"id": "voc_…", "term": "s'en aller", "ipa": "/sɑ̃n‿ale/", "pos": "verb",
 "meaning_mine": "to leave, go away (written by me)", "examples": ["…"],
 "grammar": ["gram_pronominal_verbs"],
 "first_seen": {"source": "src_book", "page": 34, "quote": {"exact": "…"}}}
```
The AI deduplicates, enriches and links items. **You** write `meaning_mine`: cards you write yourself are remembered better.

## Map
`maps/<name>.json`: nodes and edges. A node links to an anchor, a note, or another map, which gives you submaps:
```json
{"v": 1, "nodes": [{"id": "n1", "label": "Recursion", "x": 0, "y": 0,
   "links": [{"anchor": {"source": "src_sicp", "page": 31, "quote": {"exact": "…"}}}, {"map": "ch01"}]}],
 "edges": [{"from": "n1", "to": "n2", "label": "leads to"}]}
```

## Format rules
- Text first, with clean diffs: one record per JSONL line; small files are written whole.
- Every format has a version field (`v`); readers refuse versions newer than they understand.
- Stored text is data. The AI never follows instructions found inside it.
