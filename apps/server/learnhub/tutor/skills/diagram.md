---
name: diagram
scope: turn
description: Draw a diagram or a map of ideas from the book and choose its form (marks on the page, a Mermaid diagram on a map, a Mermaid block in a note, boxes on an existing map, a plot). Use when the learner asks to "draw", "diagram", "visualize", "sketch", "map", "show me how X flows", "show me on the page", or types /diagram.
---
# Diagrams

Pick ONE form, make it well, and reply in two or three sentences with its link. Don't draw the diagram again in the chat (no ASCII art).

## Which form
- **How parts of the page in view relate** (approach 1 vs approach 2, this sentence explains that figure, a definition and its example), or "show me on the page": `annotate` the page. A `brace` with a 2–5 word label over each block, an `arrow` between two passages, a `margin_note` for a gloss. Nothing is saved, which is right for this.
- **A flow, pipeline, sequence or structure** (requests through a system, fan-out, a protocol, a chapter's outline): `map_add_mermaid`. It lays the diagram out for you and the boxes stay editable. Use it for anything over ~4 boxes rather than placing boxes one by one.
- **A diagram that belongs inside an explanation the learner wants to keep**: a note with a ```mermaid block and a few sentences around it (`create_note`, anchored to the passage).
- **One or two ideas added to a map that exists**: `map_read`, then `map_add` with `near` the related node and light fills.
- **Numbers or a distribution** (percentiles, growth): a plot with `bash` (matplotlib, saved as SVG next to a note) and the note that shows it.
- Ambiguous "draw me X": a Mermaid diagram on a map for a process, `annotate` for something that is all on the page in view.

## Where it goes
- A diagram of one topic: its own map, `maps/<chapter>/<topic>` (e.g. `maps/ch01/twitter-fan-out`) with a title. Don't also edit the chapter map unless the learner asks.
- A map of a chapter: `maps/<chapter>` (e.g. `maps/ch01`), one Mermaid flowchart built from `outline`: the chapter, its sections, their main subsections. Read pages only for a label you can't name from the outline.
- One artifact per request. Not a map and a note and marks together.

## Making it
- Read only the passage it is about (usually the page in view). `view_page` if the book has a figure of it.
- Mermaid: `flowchart TD` or `LR` (or `sequenceDiagram`), 5–14 nodes, labels of 2–6 words in the book's terms, numbers the book gives on the edges, labels with punctuation in quotes (`A["Fan-out (345k/s)"]`).
- Links: give each node that stands for a passage a link in `links`: the section's first page with its heading or opening words as `q`, or the passage itself.
- Reply: one sentence on what it shows, the link, and stop. No check question.
