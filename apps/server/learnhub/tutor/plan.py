"""Intake and study plans (decision 0024).

The first time the learner chats about a book and nothing records what they want from it, the tutor runs an intake
(the `plan` skill, started by the harness, or by the learner with `/plan`): a few sharp questions, then
- `PROJECT.md`: the project-level goal, spanning books (asked once per project): the overarching goal and why, the
  learner's background, what success looks like, the sources and their role;
- goal and preference memories (memory.py), the book's goal with `source: <id>`;
- `plans/<source-id>.md`: the study plan for that book, from its guide and the goals: chapter order, deep vs skim
  (tied to the goals), milestones, next sessions. Concise and editable; the learner adjusts it in chat.

`intake_needed` is the harness's check: None (goals recorded for the book), "book" (the project goal is known: a
short book-specific intake) or "project" (ask the project-level questions too).
"""

from __future__ import annotations

import json
import re

from . import memory

PLAN_DIR = "plans"
PLAN_CHARS = 6_000
PROJECT_MIN_CHARS = 80  # PROJECT.md beyond its title: less than this is no recorded goal


def plan_path(source: str) -> str:
    return f"{PLAN_DIR}/{source}.md"


def project_body(ws) -> tuple[str, str]:
    """(the `# Title` line, the rest) of PROJECT.md, frontmatter dropped."""
    got = ws.read("PROJECT.md")
    text = memory.strip_frontmatter(got[0].decode("utf-8", "replace")) if got else ""
    first, _, rest = text.lstrip("\n").partition("\n")
    if first.startswith("# "):
        return first, rest.strip("\n")
    return "", text.strip("\n")


def project_goal_recorded(ws) -> bool:
    return len(project_body(ws)[1].strip()) >= PROJECT_MIN_CHARS


def book_goal_recorded(ws, source: str) -> bool:
    return ws.read(plan_path(source)) is not None or bool(memory.goals_for(ws, source))


def intake_needed(ws, source: str | None, min_pages: int = 0) -> str | None:
    """`min_pages`: a shorter source (a handout, not a book) never needs an intake on its own; `/plan` still runs."""
    got = ws.read(f"sources/{source}/source.json") if source else None
    if got is None:
        return None
    try:
        pages = json.loads(got[0]).get("pages")
    except (ValueError, AttributeError):
        pages = None
    if isinstance(pages, int) and pages < min_pages:
        return None
    if book_goal_recorded(ws, source):
        return None
    return "book" if project_goal_recorded(ws) else "project"


def intake_note(kind: str, source: str, title: str, has_guide: bool) -> str:
    """Added to the instructions while the intake runs: which variant and for which book."""
    who = f"Intake for {title} (source {source}). Nothing records what the learner wants from this book yet. "
    if kind == "project":
        who += (
            "PROJECT.md has no project-level goal either: ask the project-level questions too (the bigger goal "
            "this project serves, across books), then write PROJECT.md with `project_write`. "
        )
    else:
        who += (
            "PROJECT.md already holds the project goal: keep this intake short and book-specific (how this book "
            "serves that goal, what to get out of it). "
        )
    who += (
        "Its guide is in your context: use it for the plan."
        if has_guide
        else "There is no book guide yet: build the plan from `outline` and the goals."
    )
    return "## Intake state\n" + who


def render_plan(title: str, source: str, body: str, today: str) -> bytes:
    body = body.strip("\n")
    body = re.sub(r"\A---\n.*?\n---\n?", "", body, flags=re.S).strip("\n")  # the model's own frontmatter, if any
    if body.startswith("# "):
        body = body.split("\n", 1)[1].strip("\n") if "\n" in body else ""
    fm = ["---", f'title: "Study plan: {title}"', "kind: study-plan", f"source: {source}", f"updated: {today}",
          "---", "", f"# Study plan: {title}", "", "Derived from the project goal in PROJECT.md and the book guide "
          f"(guides/{source}.md). Edit it freely, or ask the tutor to change it.", "", body, ""]  # fmt: skip
    return "\n".join(fm).encode()


def render_project(title_line: str, body: str) -> bytes:
    body = body.strip("\n")
    if body.startswith("# "):
        body = body.split("\n", 1)[1].strip("\n") if "\n" in body else ""
    return (f"{title_line or '# Project'}\n\n{body}\n").encode()


def plan_context(ws, source: str) -> str | None:
    got = ws.read(plan_path(source))
    if not got:
        return None
    text = memory.strip_frontmatter(got[0].decode("utf-8", "replace")).strip()
    if len(text) > PLAN_CHARS:
        text = text[:PLAN_CHARS].rsplit("\n", 1)[0] + f"\n[cut: read_file('{plan_path(source)}') for the rest]"
    return text
