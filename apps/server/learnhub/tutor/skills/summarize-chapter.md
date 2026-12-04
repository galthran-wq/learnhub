---
name: summarize-chapter
scope: turn
description: Give an overview or summary of a whole chapter as a progressive outline (the shape first, details on request). Use when the learner asks "explain chapter N", "what's in this chapter", "summarize the chapter", "overview before I start", or types /summarize-chapter.
---
# Chapter overview

The learner wants the shape of a chapter, not a retelling. Build it from the structure, not by reading every page.

## Reading budget
1. `outline`: the chapter's sections and pages are your skeleton.
2. Read at most 3–4 pages: the chapter's opening page (it says what the chapter is for) and its summary section if there is one. Add the page the learner is on if they are inside the chapter. Do not read the chapter page by page; a 20-page `read_pages` sweep is wrong here.

## The answer (level 1 of the outline)
- One or two sentences: what the chapter is for and the question it answers.
- One bullet per main section (3–6), each starting with the section as a link ([Scalability](lh://source/…?page=N&q=<the section's opening words>)) followed by at most ~15 words. Use the book's terms.
- If the learner is inside the chapter, one line saying where they are in this outline ("You're in Human Errors, the end of Reliability").
- Under ~200 words. No headings, no bold paragraph titles, no printed page numbers.
- Ending: `suggest_replies` with "Expand <a section>", "Walk me through it", "Make a map". No question and no offer in the text, or a single one-line offer and no chips. Never both.

## Level 2 on request
"Expand X": read that section only, give 3–5 bullets with links, and highlight its key sentence after `navigate`. A map of the chapter: build it from the outline (one node per section, linked) and only read pages you need for a node's label.
