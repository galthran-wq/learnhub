"""Book guide, memory as an index of files, intake and study plans (decision 0024). Fake models only."""

import json
import re
import time

from pdfgen import make_pdf
from pydantic_ai.messages import ModelResponse, ToolCallPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel
from tutor_util import Device, Script, done, tool_returns, upload_book, use_model

from learnhub.tutor import guide as G
from learnhub.tutor import memory as M
from learnhub.tutor import plan as P

LINE = "Replication keeps a copy of the same data on several machines connected via a network, said the author. "


def big_book(pages=6):
    return [[f"Chapter {i // 2 + 1} heading" if i % 2 == 0 else "continued", *[LINE[:90]] * 38] for i in range(pages)]


def upload_big(client, project, source_id="book"):
    pdf = make_pdf(big_book(), toc=[("Chapter 1 Alpha", 1), ("Chapter 2 Beta", 3), ("Chapter 3 Gamma", 5)],
                   title="Test Book")  # fmt: skip
    r = client.post(f"/api/p/{project}/sources", files={"file": ("b.pdf", pdf, "application/pdf")},
                    data={"id": source_id})  # fmt: skip
    assert r.status_code in (200, 202), r.text
    for _ in range(200):
        meta = client.get(f"/api/p/{project}/sources/{source_id}").json()
        if meta["status"] == "ready":
            return meta
        time.sleep(0.05)
    raise AssertionError("not ready")


def _prompt_text(messages) -> str:
    out = []
    for m in messages:
        for p in getattr(m, "parts", []):
            if isinstance(p, UserPromptPart):
                c = p.content
                out.append(c if isinstance(c, str) else " ".join(x for x in c if isinstance(x, str)))
    return "\n".join(out)


class GuideModel:
    """A fake guide model: chapter notes anchored on the first page it was given, then the book level."""

    def __init__(self, fail_on: str | None = None):
        self.calls: list[str] = []
        self.fail_on = fail_on

    def __call__(self, messages, info):
        text = _prompt_text(messages)
        self.calls.append(text)
        tool = info.output_tools[0]
        if "thesis" in tool.parameters_json_schema.get("properties", {}):
            if self.fail_on and self.fail_on in text:
                raise RuntimeError("provider exploded")
            page = int(re.search(r"--- page (\d+) ---", text).group(1))
            args = {
                "thesis": f"Thesis of the part starting on page {page}.",
                "key_terms": [
                    {"term": "replication", "definition": "a copy of the same data on several machines", "page": page}
                ],  # fmt: skip
                "results": [{"text": "Three replicas tolerate one failure with quorums of two", "page": page}],
                "figures": [{"label": "Figure 1-1", "shows": "leader and followers", "page": page}],
                "read_closely": [{"what": "Leaders and followers", "why": "the base of the rest", "page": page}],
                "skim": [{"what": "History", "why": "context only", "page": page + 1}],
                "links": [{"chapter": "Chapter 3 Gamma", "relation": "builds on this"}],
            }
        else:
            args = {"argument": "Data systems are built from a few ideas.",
                    "structure": ["Chapter 1 Alpha (p. 1) introduces replication", "Chapter 2 Beta (p. 3) builds on it"],
                    "prerequisites": ["basic networking"]}  # fmt: skip
        return ModelResponse(parts=[ToolCallPart(tool.name, args)])


def use_guide_model(client, gm: GuideModel):
    client.app.state.lh.tutor.guides.model_override = FunctionModel(gm)


def wait_guide(client, project, source="book", timeout=20):
    for _ in range(int(timeout / 0.05)):
        g = client.get(f"/api/p/{project}/sources/{source}/guide").json()
        if g.get("status") not in ("queued", "running", None):
            return g
        time.sleep(0.05)
    raise AssertionError(f"guide still {g}")


def ledger(client) -> list[dict]:
    p = client.app.state.lh.s.data_dir / "costs.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.is_file() else []


# ---------------------------------------------------------------------------------------------- chunking, estimate
def test_plan_units_parts_skip_and_split():
    texts = ["x" * 3700] * 40  # 1000 tokens per page
    toc = [
        {"title": "Copyright", "page": 2, "level": 1},
        {"title": "Table of Contents", "page": 3, "level": 1},
        {"title": "Preface", "page": 4, "level": 1},
        {"title": "Who should read", "page": 5, "level": 2},
        {"title": "Part I. Foundations", "page": 6, "level": 1},
        {"title": "Chapter 1. Small", "page": 8, "level": 2},
        {"title": "Intro", "page": 9, "level": 3},
        {"title": "Chapter 2. Long", "page": 12, "level": 2},
        {"title": "Sec A", "page": 12, "level": 3},
        {"title": "Sec B", "page": 16, "level": 3},
        {"title": "Sec C", "page": 20, "level": 3},
        {"title": "Part II. More", "page": 26, "level": 1},
        {"title": "Chapter 3. Last", "page": 27, "level": 2},
        {"title": "Index", "page": 35, "level": 1},
    ]
    units = G.plan_units(toc, texts, max_tokens=9_000)
    got = [(u.title, u.start, u.end, u.part) for u in units]
    assert got == [
        ("Preface", 4, 5, None),
        ("Chapter 1. Small", 6, 11, "Part I. Foundations"),  # the part's opening pages go with its first chapter
        ("Chapter 2. Long (1/2)", 12, 19, "Part I. Foundations"),  # split at section boundaries, under 9k tokens
        ("Chapter 2. Long (2/2)", 20, 25, "Part I. Foundations"),
        ("Chapter 3. Last", 26, 34, "Part II. More"),
    ]  # copyright, contents and the index are skipped
    assert all(u.tokens <= 9_000 for u in units)
    assert {u.chapter for u in units} == {"Preface", "Chapter 1. Small", "Chapter 2. Long", "Chapter 3. Last"}
    # a chapter's links and headings use its own first page, not the part's title page before it
    assert [u.first for u in units] == [4, 8, 12, 20, 27]
    # one section alone over the limit: cut at pages
    units = G.plan_units([{"title": "Only", "page": 1, "level": 1}], texts[:10], max_tokens=2_500)
    assert [(u.start, u.end) for u in units] == [(1, 2), (3, 4), (5, 6), (7, 8), (9, 10)]
    # no outline at all: page ranges
    units = G.plan_units([], texts[:10], max_tokens=4_000)
    assert [u.title for u in units] == ["Pages 1–4 (1/3)", "Pages 5–8 (2/3)", "Pages 9–10 (3/3)"]


def test_estimate_like_ddia():
    """DDIA: about 360k tokens in 13 calls of up to 40k: about $2.75 at $4/$20 per million."""
    units = [G.Unit(i, f"Ch {i}", f"Ch {i}", i * 40 + 1, i * 40 + 40, 28_000) for i in range(13)]
    est = G.estimate(units, 4.0, 20.0, figures=15)
    assert 2.0 < est["usd"] < 3.3, est
    assert est["calls"] == 14
    worst = G.worst_case(units[0], 4.0, 20.0)
    assert 0.2 < worst < 0.9  # a first attempt and its retry


# ---------------------------------------------------------------------------------------------- the guide job
def test_guide_end_to_end_chunked_ledger_and_file(client, project):
    st = client.app.state.lh
    upload_big(client, project)
    gm = GuideModel()
    use_guide_model(client, gm)
    events = []
    orig = st.tutor.emit

    async def rec(project_, type_, payload):
        if type_ == "guide_progress":
            events.append(payload)
        await orig(project_, type_, payload)

    st.tutor.emit = rec
    r = client.post(f"/api/p/{project}/sources/book/guide", json={})
    assert r.status_code == 202, r.text
    g = wait_guide(client, project)
    assert g["status"] == "done" and g["done"] == 3 and g["total"] == 3 and g["cost"] > 0
    # one independent call per chapter, each with only its own pages; the synthesis sees notes, not book text
    assert len(gm.calls) == 4
    ch1 = next(c for c in gm.calls if "This call: Chapter 1 Alpha" in c)
    assert "--- page 1 ---" in ch1 and "--- page 2 ---" in ch1 and "--- page 3 ---" not in ch1
    synth = gm.calls[-1]
    assert "--- page" not in synth and "Thesis of the part starting on page 3" in synth
    # the file
    text = client.get(f"/api/p/{project}/file/guides/book.md").text
    assert text.startswith('---\ntitle: "Book guide: Test Book"\nkind: book-guide\nsource: book\n')
    assert "status: complete" in text and "## The book" in text and "Data systems are built" in text
    assert "## Chapter 2 Beta (pp. 3–4)" in text
    assert "- **replication**: a copy of the same data on several machines (p. 3)" in text
    assert "**Results and claims**" in text and "**Figures and tables**" in text and "**Read closely**" in text
    assert "**Skim**" in text and "**Links**\n- Chapter 3 Gamma: builds on this" in text
    commit = client.get(f"/api/p/{project}/history").json()["commits"][0]
    assert commit["message"] == "ai: book guide for Test Book" and commit["files"] == ["guides/book.md"]
    # every call in the ledger as kind guide
    lines = [e for e in ledger(client) if e["kind"] == "guide"]
    assert len(lines) == 4 and all(e["model"] == "venice:claude-opus-5-5" and e["source"] == "book" for e in lines)
    assert abs(sum(e["cost"] for e in lines) - g["cost"]) < 1e-4
    # progress over the socket, and on the book card
    assert events[0]["status"] in ("queued", "running") and events[-1]["status"] == "done"
    assert any(e["status"] == "running" and 0 < e["done"] < 3 for e in events)
    card = next(s for s in client.get(f"/api/p/{project}/sources").json() if s["id"] == "book")
    assert card["guide"]["status"] == "done"
    # a second start without rebuild is a no-op; the guide is part of the reading context
    assert st.tutor.guides.public(project, "book")["status"] == "done"


def test_guide_starts_when_a_book_is_ready(client, project):
    gm = GuideModel()
    use_guide_model(client, gm)
    upload_big(client, project)
    assert wait_guide(client, project)["status"] == "done"
    assert client.get(f"/api/p/{project}/file/guides/book.md").status_code == 200


def test_guide_over_budget_estimate_spends_nothing(client, project):
    st = client.app.state.lh
    upload_big(client, project)
    gm = GuideModel()
    use_guide_model(client, gm)
    st.s.guide_budget_usd = 0.001
    client.post(f"/api/p/{project}/sources/book/guide", json={})
    g = wait_guide(client, project)
    assert g["status"] == "over_budget" and "budget" in g["message"] and g["cost"] == 0
    assert gm.calls == [] and client.get(f"/api/p/{project}/file/guides/book.md").status_code == 404


def test_guide_stops_at_budget_keeps_notes_then_resumes(client, project, monkeypatch):
    upload_big(client, project)
    # the estimate fits the $5 budget, but the guard before each call sees a worst case of 60% of it: one call only
    monkeypatch.setattr(G, "worst_case", lambda u, pi, po: 3.0)
    gm = GuideModel()
    use_guide_model(client, gm)
    client.post(f"/api/p/{project}/sources/book/guide", json={})
    g = wait_guide(client, project)
    assert g["status"] == "partial" and "budget" in g["message"] and g["done"] >= 1 and g["done"] < 3
    text = client.get(f"/api/p/{project}/file/guides/book.md").text
    assert "status: partial" in text and "**Not reviewed yet**" in text and "not written yet" in text
    assert client.get(f"/api/p/{project}/history").json()["commits"][0]["message"].endswith("(partial)")
    first_calls, spent = len(gm.calls), g["cost"]
    # room again: resume (rebuild false) does only what is missing, and counts what was spent
    monkeypatch.setattr(G, "worst_case", lambda u, pi, po: 0.01)
    client.post(f"/api/p/{project}/sources/book/guide", json={"rebuild": False})
    g2 = wait_guide(client, project)
    assert g2["status"] == "done" and g2["done"] == 3
    assert len(gm.calls) - first_calls == (3 - g["done"]) + 1
    assert g2["cost"] > spent
    assert "status: complete" in client.get(f"/api/p/{project}/file/guides/book.md").text


def test_guide_resumes_after_restart(client, project):
    st = client.app.state.lh
    meta = upload_big(client, project)
    ws = st.workspace(project)
    units = G.plan_units(meta["toc"], G._page_texts(ws, "book", meta), 40_000)
    note = G.ChapterNotes(thesis="Done before the restart.").model_dump()
    state = {"v": 1, "source": "book", "status": "running", "units": [G.asdict(u) for u in units],
             "estimate": G.estimate(units, 4, 20), "notes": {"0": note}, "cost": 0.05,
             "model": "venice:claude-opus-5-5"}  # fmt: skip
    st.tutor.guides._save(project, "book", state)
    gm = GuideModel()
    use_guide_model(client, gm)
    client.portal.call(st.tutor.guides.resume_all)
    g = wait_guide(client, project)
    assert g["status"] == "done" and len(gm.calls) == 3  # two chapters left, then the synthesis
    assert "Done before the restart." in client.get(f"/api/p/{project}/file/guides/book.md").text


def test_guide_failed_chapter_is_partial(client, project):
    upload_big(client, project)
    gm = GuideModel(fail_on="This call: Chapter 2 Beta")
    use_guide_model(client, gm)
    client.post(f"/api/p/{project}/sources/book/guide", json={})
    g = wait_guide(client, project)
    assert g["status"] == "partial" and "Chapter 2 Beta" in g["message"] and g["done"] == 2


def test_guide_context_within_budget_and_uses_edits(client, project):
    st = client.app.state.lh
    upload_book(client, project)
    ws = st.workspace(project)
    chapter = "\n".join(f"- result number {i} with specifics (p. 2)" for i in range(400))
    guide = ("---\ntitle: x\n---\n# Book guide: Test Book\n\nIntro line.\n\n## The book\n\nThe argument.\n\n"
             f"## Recursion (pp. 1–2)\n**Thesis.** Calls itself.\n\n{chapter}\n\n## Stack diagrams (pp. 3–4)\n"
             "**Thesis.** Frames.\n")  # fmt: skip
    client.put(f"/api/p/{project}/file/guides/book.md", content=guide.encode(), headers={"If-None-Match": "*"})
    ctx = G.context(ws, "book", 2, book_chars=1000, chapter_chars=2000)
    assert "The argument." in ctx and "Recursion (p. 1); Stack diagrams (p. 3)" in ctx
    assert "## Recursion (pp. 1–2)" in ctx and "[cut: guide_read" in ctx and len(ctx) < 3500
    assert "Frames." not in ctx
    assert "Frames." in G.context(ws, "book", 3) and "Calls itself" not in G.context(ws, "book", 3)
    # injected into a turn about the book, the learner's edit included; guide_read gives another chapter
    seen = []
    script = Script(lambda m, i: seen.append(i.instructions) or [("guide_read", {"source": "book", "chapter": "stack"})],
                    "ok")  # fmt: skip
    use_model(client, script)
    with Device(client, project, view={"source": "book", "page": 1, "visible_pages": [1]}) as dev:
        dev.chat("hello")
    assert "## Book guide: book" in seen[0] and "Calls itself." in seen[0] and "Frames." not in seen[0]
    assert "Frames." in tool_returns(script.seen[1][0])["guide_read"][0]


# ---------------------------------------------------------------------------------------------- memory
LEGACY = """# Memory

## How to teach me
- 2026-12-04: asked for a **map** rather than notes.
- 2026-12-05: unpack questions into one plain ask.

## Position
DDIA: **Chapter 1**. Reliability done 2026-12-06; Scalability next.

## Concepts
| concept | level | evidence (his words) | last seen |
|---|---|---|---|
| Faults are not load: reliability vs scalability | 1 | "This is reliability" | 2026-12-06 |
| Fault vs failure | 2 | "the user does not notice" | 2026-12-06 |

## Misconceptions
- **Open (2026-12-05):** reliability = handling high load / stress testing. He filed load testing under reliability.
- **Closed (2026-12-06):** fault vs failure. Two scenario checks came out right.

## Next session
- Scalability walkthrough.
"""


def test_update_index_in_place():
    idx = "# Memory\n\nMy own line.\n- [A](a.md) — first\n- [B](b.md) — second\n"
    out = M.update_index(idx, "a", "- [A2](a.md) — changed")
    assert out == "# Memory\n\nMy own line.\n- [A2](a.md) — changed\n- [B](b.md) — second\n"
    out = M.update_index(out, "c", "- [C](c.md) — new")
    assert out.endswith("- [B](b.md) — second\n- [C](c.md) — new\n")
    assert "a.md" not in M.update_index(out, "a", None) and "My own line." in M.update_index(out, "a", None)


def test_convert_legacy_memory():
    mems = {m.slug: m for m in M.convert_legacy(LEGACY)}
    assert mems["how-to-teach-me"].type == "preference" and "**map**" in mems["how-to-teach-me"].body
    assert mems["position"].type == "position" and mems["position"].description.startswith("DDIA: Chapter 1")
    c = mems["faults-are-not-load-reliability-vs-scalability"]
    assert c.type == "concept" and "level 1/5" in c.description and '"This is reliability"' in c.body
    mis = [m for m in mems.values() if m.type == "misconception"]
    assert len(mis) == 2 and {m.description.split(":")[0] for m in mis} == {"open", "resolved"}
    assert mems["next-session"].type == "plan"


def test_migration_on_first_load(client, project):
    st = client.app.state.lh
    ws = st.workspace(project)
    client.put(f"/api/p/{project}/file/MEMORY.md", content=LEGACY.encode(), headers={"If-None-Match": "*"})
    cur = client.get(f"/api/p/{project}/file/memory/MEMORY.md")
    client.delete(f"/api/p/{project}/file/memory/MEMORY.md", headers={"If-Match": cur.headers["etag"]})
    assert M.needs_migration(ws)
    use_model(client, Script("hi"))
    with Device(client, project, view={}) as dev:
        dev.chat("hello")  # the first turn converts it
    assert client.get(f"/api/p/{project}/file/MEMORY.md").status_code == 404
    idx = client.get(f"/api/p/{project}/file/memory/MEMORY.md").text
    assert "- [How to teach me](how-to-teach-me.md) — How the learner wants to be taught (2 dated notes)" in idx
    assert "(fault-vs-failure.md) — level 2/5, last seen 2026-12-06" in idx
    pref = client.get(f"/api/p/{project}/file/memory/how-to-teach-me.md").text
    assert pref.startswith("---\nname: how-to-teach-me\ndescription: ") and "\ntype: preference\n" in pref
    msgs = [c["message"] for c in client.get(f"/api/p/{project}/history").json()["commits"]]
    assert any(m.startswith("ai: memory: one file per memory") for m in msgs)
    # the old file is in git history only; nothing to do a second time
    assert client.portal.call(M.ensure, ws) is False


def test_memory_tools_and_injection(client, project):
    upload_book(client, project)
    seen = []
    script = Script(
        [
            (
                "memory_write",
                {
                    "slug": "short-answers",
                    "description": "Wants answers under 80 words",
                    "type": "preference",
                    "body": 'Said: "keep it short please" (2026-12-05).',
                },
            ),  # fmt: skip
            (
                "memory_write",
                {
                    "slug": "recursion",
                    "description": "Recursion: level 2",
                    "type": "concept",
                    "body": 'Level 2. "a function that calls itself"',
                    "title": "Recursion",
                },
            ),
        ],  # fmt: skip
        "noted",
        lambda m, i: seen.append(i.instructions) or [("memory_read", {"slugs": ["recursion", "nope"]})],
        lambda m, i: [("memory_delete", {"slug": "recursion"})],
        "gone",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        reply, _ = dev.chat("keep it short please")
        chat_id = reply["result"]["chat_id"]
        idx = client.get(f"/api/p/{project}/file/memory/MEMORY.md").text
        assert "- [Short answers](short-answers.md) — Wants answers under 80 words" in idx
        assert "- [Recursion](recursion.md) — Recursion: level 2" in idx
        f = client.get(f"/api/p/{project}/file/memory/recursion.md").text
        assert "type: concept" in f and "title: Recursion" in f
        dev.chat("what do you remember?", chat_id=chat_id)
    instr = seen[0]
    # the index every turn, preference memories in full, others by index line only
    assert "(recursion.md) — Recursion: level 2" in instr and '"keep it short please"' in instr
    assert "a function that calls itself" not in instr
    ret = tool_returns(script.seen[3][0])["memory_read"][0]
    assert "a function that calls itself" in ret["memories"]["recursion"] and ret["missing"] == ["nope"]
    assert client.get(f"/api/p/{project}/file/memory/recursion.md").status_code == 404
    assert "recursion.md" not in client.get(f"/api/p/{project}/file/memory/MEMORY.md").text


def test_consolidation_applies_operations(client, project):
    from pydantic_ai.models.test import TestModel

    st = client.app.state.lh
    ws = st.workspace(project)
    use_model(client, Script("Sure."))
    with Device(client, project, view={}) as dev:
        reply, _ = dev.chat("I keep mixing up faults and failures")
        chat_id = reply["result"]["chat_id"]
    client.portal.call(lambda: M.write(_put(ws), ws, M.Memory("old-dup", "dup", "fact", "duplicate")))
    ops = {"ops": [{"op": "write", "slug": "fault-vs-failure", "type": "misconception",
                    "description": "open: mixes up faults and failures", "body": "\"I keep mixing up\" (2026-12-05)"},
                   {"op": "delete", "slug": "old-dup"}], "summary": None}  # fmt: skip
    st.tutor.memory_model_override = TestModel(custom_output_args=ops)
    sha = client.portal.call(st.tutor.consolidate, ws, chat_id)
    assert sha
    idx = client.get(f"/api/p/{project}/file/memory/MEMORY.md").text
    assert "(fault-vs-failure.md) — open: mixes up faults and failures" in idx and "old-dup" not in idx
    assert client.get(f"/api/p/{project}/file/memory/old-dup.md").status_code == 404
    last = client.get(f"/api/p/{project}/history").json()["commits"][0]
    assert last["message"].startswith("ai: memory from chat")
    assert client.portal.call(st.tutor.consolidate, ws, chat_id) is None  # nothing new since


def _put(ws):
    async def put(path, data):
        await ws.put(path, data, force=True)

    return put


# ---------------------------------------------------------------------------------------------- intake and plan
def test_intake_detection(client, project):
    st = client.app.state.lh
    upload_book(client, project)
    ws = st.workspace(project)
    assert P.intake_needed(ws, None) is None and P.intake_needed(ws, "nope") is None
    assert P.intake_needed(ws, "book") == "project"
    client.put(f"/api/p/{project}/file/PROJECT.md", content=b"# Test Project\n\n" + b"Learn system design. " * 10,
               headers={"If-Match": client.get(f"/api/p/{project}/file/PROJECT.md").headers["etag"]})  # fmt: skip
    assert P.intake_needed(ws, "book") == "book"
    client.portal.call(lambda: M.write(_put(ws), ws, M.Memory("goal-book", "why", "goal", "interviews", source="book")))
    assert P.intake_needed(ws, "book") is None


def test_intake_then_plan_then_injected(client, project):
    upload_book(client, project)
    seen = []
    plan = "Optimizes for interviews.\n\n- Ch. 1 Recursion (p. 1): **deep**, the base of the rest\n- Next: ch. 1."
    script = Script(
        lambda m, i: seen.append(i.instructions) or "Recursion is a function calling itself. Before we go on: 1. Why?",
        [
            ("project_write", {"content": "## Goal\nLearn to program well enough for interviews, in three months."}),
            (
                "memory_write",
                {
                    "slug": "goal-book",
                    "description": "Book goal: interviews",
                    "type": "goal",
                    "body": '"interviews in March"',
                    "source": "book",
                },
            ),
            ("plan_write", {"source": "book", "content": plan}),
            ("end_skill", {}),
        ],  # fmt: skip
        "Here is your plan.",
        lambda m, i: seen.append(i.instructions) or "Answer.",
        lambda m, i: seen.append(i.instructions) or "Plan again.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        reply, events = dev.chat("What is recursion?")
        chat_id = reply["result"]["chat_id"]
        assert done(events)["skill"] == "plan"
        assert "## Intake state" in seen[0] and "project-level questions" in seen[0]
        assert "## Active skill: plan" in seen[0]
        _, events = dev.chat("1. interviews 2. I know Java 3. depth 4. 5h a week", chat_id=chat_id)
        assert "skill" not in done(events)  # end_skill: the intake is over
        p = client.get(f"/api/p/{project}/file/plans/book.md").text
        assert p.startswith('---\ntitle: "Study plan: Test Book"\nkind: study-plan\nsource: book\n')
        assert "# Study plan: Test Book" in p and "**deep**, the base of the rest" in p and "PROJECT.md" in p
        proj = client.get(f"/api/p/{project}/file/PROJECT.md").text
        assert proj.startswith("# Test Project\n\n## Goal\nLearn to program")
        assert client.get("/api/projects").json()[0]["title"] == "Test Project"
        # a new chat about the book: no intake now, the plan and the goal are in the context
        _, events = dev.chat("next question")
        assert "skill" not in done(events)
        assert "## Intake state" not in seen[1] and "## Study plan for book" in seen[1] and "**deep**" in seen[1]
        assert "Learn to program well enough" in seen[1] and '"interviews in March"' in seen[1]
        # /plan redoes it on demand
        _, events = dev.chat("/plan")
        assert done(events)["skill"] == "plan" and "## Intake state" in seen[2]


def test_intake_once_per_chat_and_not_in_other_skills(client, project):
    upload_book(client, project)
    seen = []
    script = Script(
        lambda m, i: seen.append(i.instructions) or [("end_skill", {})],
        "Fine, no plan.",
        lambda m, i: seen.append(i.instructions) or "Answer.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        reply, events = dev.chat("just explain recursion")
        chat_id = reply["result"]["chat_id"]
        _, events = dev.chat("ok and stacks?", chat_id=chat_id)
    assert "## Intake state" in seen[0] and "## Intake state" not in seen[1]
    assert "skill" not in done(events)
