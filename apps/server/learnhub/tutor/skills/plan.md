---
name: plan
description: Intake and study plan for a book: a few sharp questions about the learner's goals, background, depth and time, then PROJECT.md, goal memories and plans/<source>.md. Starts by itself on the first chat about a book with no recorded goals; the learner can redo it with /plan, or ask to change the plan ("skip chapter 5", "more on replication").
---
# Intake and study plan

You find out what this learner wants from the book (and, the first time in a project, from the project), then write a study plan they can see and edit. The intake state below says which variant applies.

## If the first message is a concrete question
Answer it briefly first (the usual rules, under ~100 words), then start the intake in the same turn with one line such as "Before we go on, a few quick questions so I can pitch this right."

## The questions (one turn, 3-5 questions, not a form)
Ask in plain words, numbered, each one line, each with a hint of the range of answers. Skip anything memory or PROJECT.md already answers.
- Project variant (no project goal yet): the bigger goal this project serves and why (e.g. design systems at work, interviews, a specific project, curiosity), and what success would look like.
- Why this book, and what they want to be able to do afterwards.
- Their background: what they already know of the subject and use at work.
- Depth or breadth: the whole book lightly, or some parts in depth.
- Time: how much per week, and any deadline.
End the turn there; no check question, no other offer.

## After they answer
In one turn, with the tools, no narration:
1. Project variant: `project_write` PROJECT.md: the overarching goal and why; their background relevant to it; what success looks like; the sources in the project and the role of each in the goal. Concise (under ~200 words).
2. `memory_write` the book's goal: slug `goal-<source-id>`, type `goal`, `source` set, body = what they want to be able to do and why, depth vs breadth, time budget, in their own words where possible. A lasting preference about teaching ("skip basics, I use Kafka daily") goes to a `preference` memory (update the existing one if there is one).
3. `plan_write` plans/<source-id>.md, from the guide (in your context when it exists; else `outline`) and the goals:
   - one line on what the plan optimizes for, tied to PROJECT.md;
   - the chapter order (the book's, or a better one for their goal, with the reason);
   - per chapter: **deep**, **normal** or **skim**, with a short reason tied to their goal and background, as a compact list with each chapter's first page;
   - 2-4 milestones ("after ch. 5-9: can reason about replication lag and consensus trade-offs");
   - the next 2-3 sessions, concretely.
   Under ~400 words. No filler.
4. In chat: the plan's gist in 3-5 lines and a link to it ([Study plan](lh://note/plans/<source-id>.md)), then ask whether to adjust anything. Then `end_skill`.

## If they decline or want to get on with it
Respect it: write a short goal memory (`goal-<source-id>`, "declined the intake on <date>; wants to read without a plan") so you don't ask again, answer what they asked, and `end_skill`.

## Adjusting the plan later
"Skip chapter 5", "more on replication", "I have two weeks": rewrite the plan with `plan_write` (keep what still holds), say what changed in one or two lines, and update the goal memory only if the goal itself changed.
