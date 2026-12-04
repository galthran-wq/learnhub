# 0017: A note is one block document; ink can be written anywhere and stays put
Status: accepted · Date: 2026-12-04 (replaces the 2026-12-03 version "pages are flow or canvas")

## Context
- The first version split artifacts into "flow" pages and "canvas" pages (spike S6 passed). When the user tried it in the UI prototype, they found two page kinds "extremely unintuitive".
- What the user wants: Markdown's structure and flexibility, images and math, and **writing with the Pencil anywhere**, like on a PDF. No fixed pages.
- Ink over text that later reflows: the user does **not** want ink to move with the text. Ink stays where it was drawn; a lasso lets them move it themselves.

## Decision
**One kind of note.** "Notes" and "artifacts" are the same thing.
- A note is `notes/<folder…>/<slug>.md`: Markdown with frontmatter. The body is blocks: headings, text, lists, code, math (`$…$`, `$$…$$`), images (files next to the note or blobs), SVG, quotes and citation links to sources.
- Frontmatter: `title`, `created`, optional `anchor` (a quote anchor, 0005) when the note is pinned to a passage. Notes without an anchor are free-standing.
- Folders are plain directories, created by the user or the AI.
- **Ink:** `<slug>.pkdrawing` + `<slug>.ink.png` + `<slug>.ink.json` (0006 rules), in note coordinates. Notes are laid out at a **fixed column width** (scaled to fit the screen), so the same y means the same place on both devices. Ink does not follow text; a lasso moves it.
- One web editor (TipTap) for the text on both devices. On the iPad the ink layer is native PencilKit on top of the web view (spike S8 checks the alignment and scrolling).
- A highlight's comment stays a short comment in the annotation file; "Expand into note" creates a note anchored to that highlight.

## Alternatives considered
- **Flow and canvas pages (previous version):** works, but two concepts.
- **Ink that moves with its text block:** the user doesn't want it.
- **Web-drawn ink in notes:** worse Pencil feel than the book.

## Consequences
- The S6 canvas renderer is not used in the MVP; its font and line-height findings still apply to the note column.
- If text above a drawing grows, the drawing no longer lines up with that text; the user moves it with the lasso.

## Revisit when
- Ink drift after edits becomes annoying in daily use.
