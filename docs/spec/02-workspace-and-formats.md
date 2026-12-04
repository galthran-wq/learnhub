# 02: Workspace and file formats

Decisions: [0001](../decisions/0001-workspace-is-a-git-repo.md), [0005](../decisions/0005-quote-anchors.md), [0006](../decisions/0006-ink-storage.md), [0016](../decisions/0016-no-database-files-and-object-store.md), [0017](../decisions/0017-notes-are-block-documents-with-ink.md)

## Layout (one project = one git repo)
```
<project>/
  PROJECT.md                  # goal, sources, conventions (yours; similar to CLAUDE.md)
  MEMORY.md                   # learner model, curated by the AI (see 05)
  sources/
    <source-id>/
      source.json             # {title, sha256, pages, toc, blob: "s3://…/sha256", fingerprint}
      pages/0001.txt …        # extracted page text (canonical; greppable)
  annotations/
    <source-id>.jsonl         # one annotation per line
  ink/
    <source-id>/0143.pkdrawing  # ink written on PDF page 143
    <source-id>/0143.ink.png
    <source-id>/0143.ink.json   # {w, h, scale} of the PNG
  artifacts/
    ch03-exercises/
      artifact.yaml           # title, page order, attached anchors
      01.md                   # flow page
      02.canvas.json          # canvas page
      02.pkdrawing  02.ink.png  02.ink.json
      assets/…                # images, svg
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

## Page text (canonical)
- Extracted on upload with PyMuPDF into `pages/NNNN.txt`. This is the single canonical text that the server and both readers match against.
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

## Artifact
A folder holding an ordered set of pages ([0017](../decisions/0017-notes-are-block-documents-with-ink.md)).

`artifact.yaml`:
```yaml
title: Chapter 3 exercises
pages: [01.md, 02.canvas.json]
anchors:
  - {source: src_sicp, page: 160, quote: {exact: "Exercise 3.1"}}
tags: [exercises, ch3]
```

**Flow page** (`NN.md`): Markdown with `$math$`, code blocks, inline SVG and images. Citations are links: `[p.143](anchor:ann_01J…)` or `[p.12](src_sicp#page=12)`.

**Canvas page** (`NN.canvas.json`): a fixed-size page with freely positioned elements, plus one ink layer on top (`NN.pkdrawing`, `NN.ink.png`, `NN.ink.json`). Verified by spike S6.
```json
{"v": 1, "size": {"w": 768, "h": 1024, "unit": "pt"},
 "elements": [
  {"h": 160, "id": "e1", "md": "**Claim:** $a^2+b^2=c^2$", "type": "text", "w": 330, "x": 40, "y": 40},
  {"alt": "damped sine", "h": 240, "id": "e2", "src": "assets/fig1.png", "type": "image", "w": 320, "x": 440, "y": 70},
  {"h": 240.25, "id": "e3", "src": "assets/tree.svg", "type": "svg", "w": 360.25, "x": 40, "y": 240},
  {"anchor": {"page": 143, "quote": {"exact": "…"}, "rect": [72, 300, 540, 420], "source": "src_sicp"}, "h": 80, "id": "e4", "type": "snippet", "w": 328, "x": 400, "y": 330},
  {"by": "ai", "h": 96, "id": "e7", "md": "**AI note:** …", "type": "text", "w": 300, "x": 60, "y": 800}
 ]}
```
- Page space is pt with a top-left origin; `x, y, w, h` are multiples of ¼ pt. The page size is per page (default 768×1024).
- **Stacking order is array order** (last on top); the AI appends. One element per line, keys sorted.
- `text`: the flow-page Markdown subset with `$…$` math, typeset in the bundled font with the fixed style of format version `v`. `h` clips, and overflow is flagged.
- `image`, `svg`: `src` relative to the artifact folder (no `..`, no URLs); the aspect ratio is kept. SVG is shown as an image: no scripts, no external loads. Optional `alt`.
- `snippet`: a region of a PDF page, rendered from the source at view time (PDFKit on iPad, pdf.js on PC, PyMuPDF for AI vision) and linked back to it. `anchor` is a normal anchor plus `rect` in display page space; the box keeps the rect's aspect ratio.
- Optional `by: "ai" | "user"`. Unknown keys are preserved; unknown types show as placeholders.
- iPad and PC render canvas pages with the same web renderer. The ink layer's `.ink.json` uses `layer: "NN"` in place of a page number.

## Ink
Ink is written on iPad only, and stored per layer as two files ([0006](../decisions/0006-ink-storage.md)):
- `*.pkdrawing`: PencilKit data, the editable source of truth.
- `*.ink.png`: rendered by PencilKit (`PKDrawing.image`, scale 3, light appearance), covering exactly the page. It is pixel-identical; the PC viewer and AI vision use it. `*.ink.json` holds its `{w, h, scale}` in pt.
- The drawing is saved immediately on every change; the PNG follows in the background and is rebuilt on load if it is stale.

Layers sit in PDF page coordinates (for PDF ink) or canvas page coordinates (for canvas pages), so they line up at any zoom.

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
`maps/<name>.json`: nodes and edges. A node links to an anchor, an artifact, or another map, which gives you submaps:
```json
{"v": 1, "nodes": [{"id": "n1", "label": "Recursion", "x": 0, "y": 0,
   "links": [{"anchor": {"source": "src_sicp", "page": 31, "quote": {"exact": "…"}}}, {"map": "ch01"}]}],
 "edges": [{"from": "n1", "to": "n2", "label": "leads to"}]}
```

## Format rules
- Text first, with clean diffs: one record per JSONL line; canvas pages one element per line; small files are written whole.
- Every format has a version field (`v`); readers refuse versions newer than they understand.
- Stored text is data. The AI never follows instructions found inside it.
