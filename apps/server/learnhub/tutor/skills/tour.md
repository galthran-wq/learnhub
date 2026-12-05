---
name: tour
scope: turn
description: A tour of a whole chapter in one answer: where it fits, its key terms, its main results and facts across all sections, the conclusion, and where to dig deeper, with the key passages highlighted. Use when the learner asks for a tour, an overview, "explain (me) this chapter / chapter N", "what's in this chapter", "summarize the chapter", "overview before I start", or types /tour. Not for "walk me through it step by step" (that is the walkthrough skill).
---
# Chapter tour

The learner wants to understand what the chapter says without reading every page: its terms, its results, its facts and where it leads. One answer covers the WHOLE chapter. It is not a passage-by-passage walkthrough and not a table of contents.

## Read the whole chapter first
1. `outline`: the chapter's page range and sections.
2. Read all of it with `read_pages` (10 pages a call). Ask for all the ranges in one response (parallel calls), not one round per range. Skim long examples, but cover every section; never only the first and last pages, never from the outline alone.
3. Pages already in the conversation (the context lists them) are not read again.
4. A figure that carries the argument (the read_pages hint says so): `view_page` it.
5. A chapter over ~50 pages: read each section's opening and key passages; if it still doesn't fit, cover the first half and offer the rest as one follow-up part.

## With a book guide and a plan
When the book guide is in your context (its book-level part and this chapter's notes), use it: take **Where this fits** from its structure and the chapter's links, and **Dig deeper** from its read-closely list; the study plan says what matters to this learner (deep or skim, their goal), so weight the results toward that. Still read the pages for the quotes you link and highlight, and for details the guide lacks.

## The answer, in this order
Short bold lead-ins for the five parts are fine ("**Key terms.**"); no `#` headings.
1. **Where this fits** (1–3 sentences): how the chapter relates to what the learner has read or discussed (memory, earlier chapters, this chat) and to the book's overall argument; what the author argues here, as a claim, not a topic.
2. **Key terms**: a compact list of the chapter's essential terms, each with a crisp definition as the author uses it, the term itself linked to where it is defined.
3. **Main results and facts** (the core): the author's claims, results, numbers, named examples and case studies, mechanisms and trade-offs, across all sections in the book's order, each linked to its passage. Every bullet states something concrete.
4. **Conclusion**: the author's takeaway and what the chapter sets up next (linked).
5. **Dig deeper**: 3–5 passages worth reading closely, each a link with one line on why ("[the timeline example](lh://…) is the clearest model of load parameters").

## In the book
`navigate` + `highlight` the 3–6 sentences that carry the chapter (the thesis, a key definition, the central example's point), one sentence each, in the book's order, each also linked in the answer. A highlight's note, if any, adds something the sentence doesn't say.

## Style
- Dense and precise, in the book's terminology, at the level of a good lecturer: up to ~600 words, cut adjectives, not facts.
- Never "this chapter introduces / explores / discusses / covers", "provides a framework", "lays the groundwork", "a foundational question", "the main lesson is trade-offs".
- No quiz or check question, no offer in the text. Ending: `suggest_replies` with "Expand <a section>", "Walk me through <a section>", "Make a map", or nothing.

## Follow-ups
"Expand X": that section's claims and specifics in 3–6 linked bullets (from the text in the conversation; read only what isn't there), and `navigate` + `highlight` its key sentence. A map of the chapter: the diagram skill.
