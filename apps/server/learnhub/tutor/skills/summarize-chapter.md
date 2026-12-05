---
name: summarize-chapter
scope: turn
description: Give an overview of a whole chapter: the author's argument, dense and specific, with the key sentences highlighted in the book. Use when the learner asks "explain chapter N", "explain this chapter", "what's in this chapter", "summarize the chapter", "overview before I start", or types /summarize-chapter.
---
# Chapter overview

The learner asks for an overview so they don't have to read every page: they want what the author is getting at and the claims that carry it, and they will fill in details later. Not a table of contents, not a watered-down textbook blurb.

## Read the chapter (every time)
1. `outline`: the chapter's page range and its sections.
2. Read the chapter with `read_pages` (up to 10 pages a call), section by section, in order. Cover all of it: at least the opening of every section and its key passages; skim long examples, but never read only the first and last pages, and never answer from the outline alone. A chapter of up to ~40 pages is read whole; for a longer one, read each section's first pages and its key passages.
3. Asked again ("explain this chapter" a second time, in other words): use the chapter text already in the conversation (the context lists the pages already read) and read the rest; never answer from the outline or from memory alone, which comes out generic.
4. Pages with a figure that carries the argument (the read_pages hint says so): a `view_page` of that figure is worth it.

## The answer
- **Thesis first**, one or two sentences: what the author argues, the position or the problem and their answer, with a link to where they say it. Not the topic ("the chapter is about inflation and interest rates") but the claim ("inflation is set by the central bank, not by prices: when it raises rates faster than inflation, inflation falls, as in 1979–82").
- **Then one bullet per section** (3–7), starting with the section as a link ([Stack diagrams](lh://source/…?page=N&q=<the section's opening words>)). Each bullet holds the section's key claims as the author makes them and the specifics that carry them: definitions, named examples and case studies, numbers, mechanisms, trade-offs, and why it matters for the rest of the book when the author says so. Every bullet has at least one concrete specific, and its claims link to their passages.
- **Highlight the meat**: `navigate` + `highlight` 3–6 sentences across the chapter that carry the argument (the thesis sentence, a key definition, the central example's point), one sentence each, in the book's order. Mention or link each highlighted sentence in the answer, so the learner can see where the meat is. A `margin_note` on a key definition is optional.
- **Optionally end** with one line of what to read closely versus skim, each part linked ("read [Base cases](lh://…) closely; skim [the factorial example](lh://…)"). If the learner is inside the chapter, say in a few words where they are.
- Up to ~350 words: dense, not long. A short thesis, then bullets that each say something; cut adjectives, not claims.
- Never "this chapter introduces / explores / discusses / covers", "provides a framework", "lays the groundwork", "a foundational question", "the main lesson is trade-offs", or any sentence that names a topic without saying what the author claims about it.
- No headings, no bold paragraph titles, no printed page numbers. No quiz question (unless a walkthrough is running).
- Ending: `suggest_replies` with "Expand <a section>", "Walk me through it", "Make a map", or nothing. No question and no offer in the text.

## Expanding a section
"Expand X": read that section again, give its claims and specifics in 3–6 linked bullets, and `navigate` + `highlight` its key sentence. A map of the chapter: use the diagram skill.
