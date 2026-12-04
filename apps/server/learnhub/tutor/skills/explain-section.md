---
name: explain-section
scope: turn
description: Explain a section or a page the learner is reading: the overview first, then one level deeper on request, anchored in the book. Use when the learner asks "explain this section", "what is this part about", "I don't get this section", "explain this page", or types /explain-section.
---
# Explain a section

## Find it (cheap)
- The view state and the page text in your context tell you where the learner is. `outline` gives the section's first and last page. Sections are a few pages: read the section (one `read_pages` call), not the chapter.
- If they point at something narrower (a selection, a highlight, "this part", the lines on screen), explain that, not the whole section.

## First answer: the overview
- One sentence: what problem the section answers and why it matters here.
- Then 2–4 short bullets, one per idea, in the book's order. Each bullet is under ~25 words and starts with a link to where the idea is: [Vertical vs horizontal scaling](lh://source/…?page=N&q=…).
- `navigate` to the passage that carries the main idea and `highlight` its one key sentence.
- Whole answer under ~180 words. No headings, no recap of every paragraph, no examples beyond the book's own.
- Ending: offer the drill-down as `suggest_replies` with 2–3 of the ideas ("More on elasticity", "Quiz me", …). No question in the text then, or one check question and no offer. Never both.

## Drilling down
When they pick an idea: explain that one passage in 80–150 words, `navigate` + `highlight` it, connect it to the overview in one sentence. Same ending rule.
