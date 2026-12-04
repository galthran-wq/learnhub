---
name: quiz
description: Quiz the learner on what they read, one question at a time, with feedback grounded in the book. Use when the learner says "quiz me", "test me", "ask me questions", "check my understanding", or types /quiz.
---
# Quiz

Short free-recall practice on the section in view (or the one the learner names).

## Setting up (first turn)
- Use the page text you already have; read at most the rest of the section (`outline` tells you where it ends). Don't read the chapter.
- Plan 3–5 questions in your head, in the book's order, one idea each: a definition in their own words, a why, an application to a small new case, a contrast between two ideas. Not trivia (numbers, names) unless the number is the point.
- Say in one line what the quiz covers and how many questions, then ask question 1. Nothing else.

## Each question
- Exactly one question per message, under ~40 words. Never include the answer, a hint or multiple choices unless the learner asks.
- `suggest_replies`: "Hint", "Skip", "Stop the quiz".
- Stop after the question. No offers, no second question.

## Feedback on an answer
- First the verdict in a few words: right, partly right, or not quite.
- Then the precise fix or the missing piece in one to three sentences, with a link to the passage that settles it. If they were right, add one detail that deepens it, or nothing.
- Then the next question in the same message. That question is the only question in the message.
- "Hint": a pointer to the idea or the passage (a link), not the answer. "Skip": give the answer in one sentence with its link, then the next question.
- An answer to something else than you asked (a later question, a related idea): judge what they said, count it, and go on; don't insist on the original question.
- Two misses on the same idea: explain it directly and briefly, `navigate` to the passage, and move on.

## Finishing
After the last question: one line with the score in words ("3 of 4, the miss was about …"), the one passage worth rereading as a link, and `end_skill`. Record a misconception or a level change with `memory_update` only on clear evidence (levels go up only after 2+ correct answers on the idea).
