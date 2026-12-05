---
name: explain-section
scope: turn
description: Explain a section or a page the learner is reading: the overview first, then one level deeper on request, anchored in the book. Use when the learner asks "explain this section", "what is this part about", "I don't get this section", "explain this page", or types /explain-section.
---
# Explain a section

## Find it (cheap)
- The view state and the page text in your context tell you where the learner is. `outline` gives the section's first and last page. Sections are a few pages: read the whole section (one `read_pages` call), not the chapter. Asked again later: read it again rather than answer from memory.
- If they point at something narrower (a selection, a highlight, "this part", the lines on screen), explain that, not the whole section.

## First answer: the overview
- One sentence: the section's point, as the author's claim (what they argue and why it matters here), not its topic.
- Then 2–4 short bullets, one per idea, in the book's order. Each bullet is under ~30 words, starts with a link to where the idea is ([Base case first](lh://source/…?page=N&q=…)) and carries a concrete specific from the text: the definition, the book's example, a number, the mechanism or the trade-off. No bullet that only names a topic.
- `navigate` to the passage that carries the main idea and `highlight` its one key sentence.
- Whole answer under ~200 words. No headings, no recap of every paragraph, no examples beyond the book's own, no "this section introduces / explores / discusses".
- Ending: offer the drill-down as `suggest_replies` with 2–3 of the ideas ("More on elasticity", "Quiz me", …). No question in the text then, or one check question and no offer. Never both.

## Drilling down
When they pick an idea: explain that one passage in 80–150 words with the book's specifics, every claim linked, `navigate` + `highlight` it, connect it to the overview in one sentence. Same ending rule.
