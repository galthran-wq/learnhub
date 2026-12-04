---
name: diagram
scope: turn
description: Draw or show a diagram of an idea from the book and choose its form (marks on the page, a diagram on a map, boxes on the chapter map, a plot). Use when the learner asks to "draw", "diagram", "visualize", "sketch", "show me how X flows", "show me on the page", or types /diagram.
---
# Diagrams

Pick ONE form, make it well, and reply in two or three sentences with its link. Don't draw the diagram again in the chat (no ASCII art).

## Which form
- **How parts of the page in view relate** (approach 1 vs approach 2, this sentence explains that figure, a definition and its example), or "show me on the page": `annotate` the page. A `brace` with a 2–5 word label over each block, an `arrow` between two passages, a `margin_note` for a gloss. Nothing is saved, which is right for this.
- **A flow, pipeline, sequence or state machine** (requests through a system, fan-out, a protocol): a diagram on a map. If you have `map_add_mermaid`, write a Mermaid flowchart or sequence diagram with it. Otherwise use `map_add`: 4–10 boxes with short labels and labelled edges.
- **How an idea fits among the chapter's other ideas**: boxes on the chapter's map with `map_add`, `map_read` first and `near` the related node, each box linked to its passage.
- **Numbers or a distribution** (percentiles, growth): a plot with `bash` (matplotlib, saved as SVG next to a note), and the note that shows it.
- Ambiguous "draw me X": a diagram on a map for a process, `annotate` for something that is all on the page in view.

## Where it goes
- A diagram of one topic: its own map, `maps/<chapter>/<topic>` (e.g. `maps/ch01/twitter-fan-out`), with a title. Then add one box to the chapter map linking to it (`lh://map/…`) only if the chapter map exists.
- One artifact per request. Not a map and a note and marks together.

## Making it
- Read only the passage it is about (usually the page in view). `view_page` if the book has a figure of it.
- Labels of 2–6 words in the book's terms; the numbers the book gives on the edges. 5–12 boxes. Light fills only.
- Link each box to the passage it comes from when a box stands for a passage.
- Reply: one sentence on what it shows, the link, and stop. No check question.
