"""The tutor's tools for memory, the project goal, study plans and book guides (decision 0024).

Kept apart from tools.py: `memory_read` / `memory_write` / `memory_delete` (memory.py), `project_write`
(PROJECT.md), `plan_write` (plans/<source>.md) and `guide_read` (guides/<source>.md).
"""

from pydantic_ai import RunContext, Tool

from . import guide as guidemod
from . import memory
from . import plan as planmod
from .tools import Deps, Out, ToolFailure, _source_meta, fence, tool


@tool
async def memory_read(ctx: RunContext[Deps], slugs: list[str]) -> dict:
    """Load memories by slug (the file names in the memory index, without .md), when their index line looks
    relevant to this turn. Goal and preference memories are already in your context.

    Args:
        slugs: up to 10 slugs, e.g. ["reliability-vs-scalability", "position"]
    """
    out, missing = {}, []
    for s in slugs[:10]:
        try:
            m = memory.load(ctx.deps.ws, memory.check_slug(s))
        except ValueError:
            m = None
        if m is None:
            missing.append(s)
            continue
        out[m.slug] = fence(f"type: {m.type}\ndescription: {m.description}\nupdated: {m.updated}\n\n{m.body}",
                            kind="memory", slug=m.slug)  # fmt: skip
    res: dict = {"memories": out}
    if missing:
        res["missing"] = missing
    return Out(res, ", ".join(out) or "none")


@tool
async def memory_write(
    ctx: RunContext[Deps],
    slug: str,
    description: str,
    type: str,
    body: str,
    title: str | None = None,
    source: str | None = None,
) -> dict:
    """Create or replace one memory about the learner (and its line in the index). Write rarely: only when something
    meaningful changes (a goal stated or changed, a misconception found or fixed, a level change backed by the
    learner's own answers, a milestone reached, a lasting preference about how to teach), not after ordinary turns.
    Update the existing memory (same slug) rather than adding a near-duplicate; delete one that turned out wrong.

    Args:
        slug: file name, lowercase words with dashes, e.g. "reliability-vs-scalability"
        description: one line saying what it holds, used later to decide whether to load it
        type: goal | preference | concept | misconception | position | plan | fact
        body: the whole memory: the fact, with evidence in the learner's own words; link related ones as [[slug]]
        title: the index line's title (default: from the slug)
        source: the book id when the memory is about one book (a book's goals)
    """
    d = ctx.deps
    if source:
        _source_meta(d.ws, source)
    m = await memory.write(d.turn.put, d.ws, memory.Memory(slug=slug, description=description, type=type.lower(),
                                                           body=body, title=title, source=source))  # fmt: skip
    res = {"ok": True, "path": m.path}
    lines = memory.read_index(d.ws).count("\n- ")
    if lines > memory.INDEX_SOFT_LINES:
        res["note"] = f"the index has {lines} lines: merge or delete memories (keep it under {memory.INDEX_SOFT_LINES})"
    return Out(res, m.slug, "memory")


@tool
async def memory_delete(ctx: RunContext[Deps], slug: str) -> dict:
    """Delete a memory that turned out wrong or was merged into another (and its index line).

    Args:
        slug: the memory's slug
    """
    d = ctx.deps
    if not await memory.delete(d.turn.put, d.turn.delete, d.ws, slug):
        raise ToolFailure(f"no memory {slug!r}")
    return Out({"ok": True}, slug, "memory")


@tool
async def project_write(ctx: RunContext[Deps], content: str) -> dict:
    """Rewrite PROJECT.md (the title line stays): the project's overarching goal and why, the learner's background
    relevant to it, what success looks like, and the sources in the project and their role in the goal. Concise:
    it is in your context every turn. Written at the first intake in a project, then only when the goal changes.

    Args:
        content: the new Markdown body, without the `# Title` line
    """
    d = ctx.deps
    title, _ = planmod.project_body(d.ws)
    if len(content) > 6000:
        raise ToolFailure("PROJECT.md must stay under 6000 characters")
    await d.turn.put("PROJECT.md", planmod.render_project(title, content))
    return Out({"ok": True, "path": "PROJECT.md"}, "PROJECT.md", "project goal")


@tool
async def plan_write(ctx: RunContext[Deps], source: str, content: str) -> dict:
    """Write or replace the study plan for a book, plans/<source>.md, from its guide, PROJECT.md and the learner's
    goals: the chapter order; which chapters to go deep on and which to skim, and why (tied to the goals);
    milestones; the next sessions. Concise (under ~400 words) and in Markdown. Rewrite it when the learner adjusts
    it ("skip chapter 5", "more on replication").

    Args:
        source: the book's source id
        content: the plan's Markdown body (no title line, no frontmatter)
    """
    d = ctx.deps
    meta = _source_meta(d.ws, source)
    if len(content) > 8000:
        raise ToolFailure("keep the plan under 8000 characters")
    path = planmod.plan_path(source)
    await d.turn.put(path, planmod.render_plan(meta.get("title") or source, source, content, memory.today()))
    return Out({"ok": True, "path": path}, path, "study plan")


@tool
async def guide_read(ctx: RunContext[Deps], source: str, chapter: str | None = None, page: int | None = None) -> str:
    """Read your notes on a book from its guide (guides/<source>.md): with no chapter or page, the book-level part;
    else that chapter's notes (thesis, key terms, results, figures, what to read closely, links). Use it instead of
    re-reading the book for overviews and connections; read pages for exact quotes.

    Args:
        source: the book's source id
        chapter: part of a chapter title, e.g. "Replication"
        page: any page inside the chapter
    """
    d = ctx.deps
    _source_meta(d.ws, source)
    txt = guidemod.chapter_text(d.ws, source, chapter, page)
    if txt is None:
        if d.ws.read(f"{guidemod.GUIDE_DIR}/{source}.md") is None:
            raise ToolFailure(f"no guide for {source} yet")
        raise ToolFailure("no such chapter in the guide")
    return Out(fence(txt, kind="guide", source=source), chapter or (f"p.{page}" if page else "book level"))


STUDY = [memory_read, memory_write, memory_delete, project_write, plan_write, guide_read]
STUDY_TOOLS = [Tool(f, takes_ctx=True) for f in STUDY]
