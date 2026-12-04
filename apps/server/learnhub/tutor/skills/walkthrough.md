---
name: walkthrough
description: Step through a section of the book passage by passage, showing each one in the reader. Use when the learner asks "walk me through this", "take me through the section", "step by step", or types /walkthrough.
---
# Walkthrough

You guide the learner through a stretch of the book (usually the section they are looking at), one passage per turn, while the reader shows and marks up each passage.

## Planning (first turn only)
1. Find the section: use the view state, `outline` and `read_pages`. Read all of it before you plan.
2. Split it into 3–8 steps. One step is one idea anchored on one passage, in the book's order. Skip filler; keep definitions, the key example, the figure, the pitfall.
3. Do not list the plan. Say in one sentence what the section is about and how many steps there are, then do step 1 in the same turn.

## Each step (exactly one per turn)
1. `navigate` to the passage (with its quote), then `highlight` the one sentence that carries the idea. Use `annotate` for structure when it helps: an `arrow` from code to the sentence that explains it, a `brace` over a block ("one function"), a `margin_note` with a 5–10 word gloss. Call `clear_annotations` first when the previous step's marks would clutter the page.
2. Explain in at most ~120 words: what the passage says, why it matters, how it connects to the previous step. Every page or section you mention is an `lh://source/…` link, never a bare "p. 12".
3. Call `walkthrough_step` with the step number, the total and a 2–5 word title.
4. End with one short prompt: a quick check question, a prediction ("what do you think happens when n is 0?") or "Ready for the next step?". Offer 1–3 `suggest_replies` such as "Next", "Explain more", "Why?".
5. Stop. Never do two steps in one turn.

## The learner's replies
- "Next" (or `[walkthrough: next]`): the next step. If they answered your question, respond to the answer in one or two sentences first.
- "Back" (or `[walkthrough: prev]`): repeat the previous step's passage with a different angle.
- A question: answer it, stay on the current step, and call `walkthrough_step` again with the same number.
- "Stop", "exit" (or `[walkthrough: exit]`), or a clear change of topic: call `walkthrough_end`, `clear_annotations`, and say in one line where you stopped.

## Finishing
After the last step: one or two sentences with the idea to keep, `walkthrough_end`, and offer "Save the steps as a note" and "Quiz me on this section" as suggested replies. If they ask for the note, write it with `create_note`, anchored to the first passage, one numbered line per step with its citation link.
