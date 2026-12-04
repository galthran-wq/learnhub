# 01: Concepts

The building blocks. Every feature is built from these.

Decisions: [0001](../decisions/0001-workspace-is-a-git-repo.md), [0016](../decisions/0016-no-database-files-and-object-store.md), [0017](../decisions/0017-notes-are-block-documents-with-ink.md)

| Block | What it is | Stored as |
|---|---|---|
| **Source** | A PDF (later EPUB, audio, web page). Read-only. | Bytes in the object store; `sources/<id>/` holds metadata and the extracted page text |
| **Anchor** | A pointer to an exact passage in a source (page + quote) | Inside annotations, artifacts and maps |
| **Annotation** | A highlight or comment, by you or the AI | `annotations/<source-id>.jsonl` |
| **Artifact** | A durable **document of one or more pages**. Each page is either a *flow* page (text, math, code, figures, SVG, images, as Markdown) or a *canvas* page (freely placed text boxes, images, figures and PDF snippets, plus a Pencil ink layer). Can be attached to anchors. | `artifacts/<slug>/` |
| **Thread** | A chat that belongs to the project. Disposable, but kept and searchable. | `threads/<id>.jsonl` |
| **Map** | A high-level spine or mind map whose nodes link to anchors, artifacts or **other maps** (submaps). A project can have several. | `maps/<name>.json` |
| **Collection** | A structured set the AI maintains (vocabulary, grammar points, exercises) | `collections/<name>.jsonl` |
| **Memory** | The learner model and project state, curated by the AI | `MEMORY.md` |
