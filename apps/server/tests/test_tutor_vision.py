"""view_page (render, crop, cache, history stub, the describer for models without image input), figure hints, the
answer's link check and the built-in skills."""

import asyncio
import io
import json

from PIL import Image
from pydantic_ai.messages import BinaryContent, ModelRequest, ModelResponse, TextPart, ToolReturnPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel
from tutor_util import Device, Script, done, tool_events, tool_returns, upload_book, use_model, user_texts

from learnhub.tutor.links import check_link_quotes
from learnhub.tutor.pdf import norm_region
from learnhub.tutor.skills import load_skills

FIG_BOOK = [
    ["Chapter 1 Frames", "Each call of a function creates a frame with its own variables."],
    ["A recursive function needs a base case.", "Every call must move towards the base case."],
    [
        "Stack diagrams",
        "The stack diagram shows every frame that is still waiting.",
        "Figure 1. A stack diagram for three calls.",
    ],
    ["Glossary", "frame: the variables of one call."],
    ["The end."],
]
# 20 boxes in the lower half of page 3 (PDF user space: y up from the bottom)
DRAWINGS = {3: (100, 120, 400, 300)}


def images_in(messages) -> list[BinaryContent]:
    out = []
    for m in messages:
        if isinstance(m, ModelRequest):
            for p in m.parts:
                if isinstance(p, UserPromptPart) and isinstance(p.content, list):
                    out += [c for c in p.content if isinstance(c, BinaryContent)]
    return out


def ledger(client) -> list[dict]:
    f = client.app.state.lh.s.data_dir / "costs.jsonl"
    return [json.loads(x) for x in f.read_text().splitlines()] if f.is_file() else []


def test_norm_region():
    assert norm_region(None) == [0, 0, 1, 1]
    assert norm_region([0.1, 0.2, 0.5, 0.5]) == [0.1, 0.2, 0.5, 0.5]
    assert [round(v, 6) for v in norm_region([0.8, 0.9, 0.5, 0.5])] == [0.8, 0.9, 0.2, 0.1]  # clamped to the page
    assert norm_region([0.1, 0.1, 0.01, 0.5]) == [0, 0, 1, 1]  # too small: the whole page
    assert norm_region(["x"]) == [0, 0, 1, 1]


def test_view_page_visible_band_cache_and_ledger(client, project):
    upload_book(client, project, pages=FIG_BOOK, drawings=DRAWINGS)
    view = {"source": "book", "page": 3, "visible_pages": [3], "visible": [{"page": 3, "top": 0.5, "bottom": 0.75}]}
    script = Script(
        [("view_page", {"source": "book", "page": 3, "visible": True})],
        [("view_page", {"source": "book", "page": 3, "visible": True})],
        "A grid of boxes.",
    )
    use_model(client, script)
    with Device(client, project, view=view) as dev:
        _, events = dev.chat("what is this?")
    meta = tool_returns(script.seen[1][0])["view_page"][0]
    assert meta["region"] == [0.0, 0.49, 1.0, 0.27]  # the band on screen, with a small margin
    img = Image.open(io.BytesIO(images_in(script.seen[1][0])[-1].data))
    assert max(img.size) == 1400 and abs(img.size[0] / img.size[1] - 612 / (792 * 0.27)) < 0.05
    assert meta["captions"] == ["Figure 1. A stack diagram for three calls."]
    # the second call is served from the cache (one render kept)
    assert len(client.app.state.lh.tutor.pdfs.render_cache) == 1
    assert [e["summary"] for e in tool_events(events, "view_page") if e["status"] == "done"] == [
        "looked at p.3 image, part"
    ] * 2
    turn = [x for x in ledger(client) if x["kind"] == "turn"][-1]
    assert turn["images"] == 2


def test_view_page_history_keeps_a_stub_not_the_image(client, project):
    upload_book(client, project, pages=FIG_BOOK, drawings=DRAWINGS)
    script = Script([("view_page", {"source": "book", "page": 3})], "It is a stack diagram.", "Yes.")
    use_model(client, script)
    with Device(client, project) as dev:
        reply, _ = dev.chat("what is on page 3?")
        dev.chat("and?", chat_id=reply["result"]["chat_id"])
    assert images_in(script.seen[1][0])  # in the turn: the image
    later = script.seen[2][0]  # the next turn: no image, a stub
    assert not images_in(later)
    stubs = [p.content for m in later if isinstance(m, ModelRequest) for p in m.parts if isinstance(p, ToolReturnPart)]
    assert stubs == ["[looked at p. 3 image]"]


def test_view_page_describer_for_a_model_without_image_input(client, project):
    upload_book(client, project, pages=FIG_BOOK, drawings=DRAWINGS)
    st = client.app.state.lh
    seen = []

    def describe(messages, info):
        seen.append(messages)
        return ModelResponse(parts=[TextPart(content="A grid of 20 boxes under the caption Figure 1.")])

    st.tutor.model_overrides[st.s.tutor_vision_model] = FunctionModel(describe)
    st.tutor.sees_images = lambda model_id: False
    script = Script([("view_page", {"source": "book", "page": 3})], "It shows 20 boxes.")
    use_model(client, script)
    with Device(client, project) as dev:
        _, events = dev.chat("what does the figure show?")
    res = tool_returns(script.seen[1][0])["view_page"][0]
    assert res["description"] == "A grid of 20 boxes under the caption Figure 1."
    assert res["described_by"] == st.s.tutor_vision_model
    assert not images_in(script.seen[1][0])  # the tutor model gets text only
    prompt = " ".join(c for p in seen[0][0].parts if isinstance(p, UserPromptPart) for c in p.content
                      if isinstance(c, str))  # fmt: skip
    assert images_in(seen[0]) and "what does the figure show?" in prompt and "this page has a figure" in prompt
    kinds = [x["kind"] for x in ledger(client)]
    assert "vision" in kinds and done(events)["text"] == "It shows 20 boxes."


def test_figure_hints_in_view_context_and_read_pages(client, project):
    upload_book(client, project, pages=FIG_BOOK, drawings=DRAWINGS)
    view = {"source": "book", "page": 3, "visible_pages": [3], "visible": [{"page": 3, "top": 0.4, "bottom": 1.0}]}
    script = Script([("read_pages", {"source": "book", "start": 2, "end": 3})], "ok")
    use_model(client, script)
    with Device(client, project, view=view) as dev:
        dev.chat("what is this?")
    prompt = user_texts(script.seen[0][0])[-1]
    assert "Figures on the visible pages" in prompt
    assert "Page 3: this page has a figure (a drawing)" in prompt and "Figure 1. A stack diagram" in prompt
    assert "The figure is in view now." in prompt
    text = tool_returns(script.seen[1][0])["read_pages"][0]
    p2, p3 = text.split("--- page 3 ---")
    assert "has a figure" not in p2 and "has a figure" in p3 and "call view_page" in p3


def test_text_page_has_no_figure_hint(client, project):
    upload_book(client, project, pages=FIG_BOOK)
    view = {"source": "book", "page": 3, "visible_pages": [3], "visible": [{"page": 3, "top": 0, "bottom": 1}]}
    script = Script("ok")
    use_model(client, script)
    with Device(client, project, view=view) as dev:
        dev.chat("hi")
    assert "Figures on the visible pages" not in user_texts(script.seen[0][0])[-1]


def test_answer_links_are_checked_against_the_book(client, project):
    upload_book(client, project)
    answer = (
        "A base case stops it [p.2](lh://source/book?page=1&q=A%20recursive%20function%20needs%20a%20base%20case) "
        "and [this](lh://source/book?page=2&q=an%20invented%20sentence%20that%20is%20nowhere) is made up; "
        "[fine](lh://source/book?page=2&q=Every%20call%20must%20move%20towards%20the%20base%20case)."
    )
    use_model(client, Script(answer))
    with Device(client, project) as dev:
        _, events = dev.chat("explain")
    text = done(events)["text"]
    assert "(lh://source/book?page=2&q=A%20recursive%20function%20needs%20a%20base%20case)" in text  # moved
    assert "[this](lh://source/book?page=2)" in text  # the invented phrase is dropped, the page stays
    assert "q=Every%20call%20must%20move%20towards%20the%20base%20case" in text  # untouched


def test_check_link_quotes_moves_offsets():
    async def verify(source, phrase, page):
        return {"status": "not_found", "page": None}

    text = "See [x](lh://source/b?page=3&q=nothing%20here) then a tool."
    new, offs, stats = asyncio.run(check_link_quotes(text, verify, [len(text) - 7]))
    assert new == "See [x](lh://source/b?page=3) then a tool."
    assert new[offs[0] :] == "a tool." and stats["dropped"] == 1


def test_builtin_skills_load():
    skills = load_skills()
    for name in ("tour", "explain-section", "walkthrough"):
        assert name in skills and skills[name].description and skills[name].origin == "app"
    s = skills["tour"]
    assert s.once is True
    body = s.body.lower()
    assert "highlight" in body and "read_pages" in body and "introduces" in body  # the banned-phrase rule
    assert "first and last" in body  # never only the first and last pages
    assert "key terms" in body and "dig deeper" in body and "no quiz" in body
    assert "summarize-chapter" not in skills  # the tour replaced it
    assert all(sk.description and sk.body for sk in skills.values())


def test_route_skill():
    from learnhub.tutor.skills import route_skill

    skills = load_skills()
    for t in ("Explain me chapter 1", "Can you make me a tour?", "give me an overview first",
              "what's in this chapter?", "summarize the chapter please"):  # fmt: skip
        assert route_skill(t, skills) == "tour", t
    for t in ("walk me through this chapter step by step", "explain this section", "what does this mean?"):
        assert route_skill(t, skills) is None, t


def test_tour_request_activates_the_tour_skill(client, project):
    client.app.state.lh.s.tutor_intake = False  # the intake (test_study.py) would start on the second message
    upload_book(client, project)
    script = Script("ok")
    use_model(client, script)
    with Device(client, project) as dev:
        _, events = dev.chat("Explain me chapter 1")
        _, events2 = dev.chat("what does this mean?")
    assert done(events)["skill"] == "tour" and done(events)["skill_once"] is True  # no use_skill round needed
    assert "skill" not in done(events2)


def test_venice_system_prompt_gets_a_one_hour_cache_mark():
    from learnhub.tutor.venice import mark_system_1h

    msgs = [{"role": "system", "content": "rules"}, {"role": "user", "content": "hi"}]
    out = mark_system_1h(msgs)
    assert out[0]["content"] == [{"type": "text", "text": "rules", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]
    assert out[1]["content"] == "hi"
