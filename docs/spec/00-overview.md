# 00: Overview

A study workspace where **real sources (textbooks, PDFs) are the spine** and an **AI tutor works inside the reader** with you. The tutor can read what you're reading, highlight passages, move your view, and write durable notes attached to exact passages. It remembers you across sessions.

It is not a course generator. The AI's job is to guide you through the best existing source: to skip, simplify, question, draw and connect.

## Principles
1. **The source is the spine.** The AI points into the book. It does not replace it.
2. **Chats are disposable; artifacts are durable.** Anything worth keeping becomes a file in the workspace.
3. **A workspace is a git repo of plain files.** It is portable, diffable and can be undone. Every AI edit is a commit.
4. **The tutor teaches; it doesn't just answer.** How it teaches is a pluggable *strategy* ([05](05-tutor.md)). Research shows that assistants which answer everything hurt independent performance.
5. **The iPad comes first.** Pencil ink is native and iPad-only, written directly on the scrolling PDF. On the PC, everything except ink editing works, and ink is shown exactly as drawn.
6. **No approval dialogs.** The AI acts immediately; anything can be undone ("undo that" reverts the AI's commit).
7. **Small and focused.** Each feature must serve the reading → understanding → retention loop.

## Use cases (in priority order)
1. **Technical textbook study:**
   - read the book, and ask about a passage;
   - get simpler explanations, or skip ahead;
   - keep exercise and proof pages per chapter, including handwriting;
   - have the AI review them.
2. **Language learning** (any language):
   - a textbook with dialogs, grammar points and exercises;
   - AI-maintained vocabulary and grammar collections, deduplicated and linked to where you met each item;
   - conversational review.
3. **System design:** design notes and diagrams per project, and AI discussion that produces artifacts.

## Non-goals (for now)
- Generating courses.
- Multiple users, sharing, collaboration.
- Editing ink anywhere other than the iPad.
- Scanned PDFs that need OCR.
- Embedding-based retrieval ([0012](../decisions/0012-no-vector-db.md)).
- Spaced-repetition cards (deferred, [0013](../decisions/0013-fsrs-scheduling.md)).
