"""Page text kept across turns, no repeated text in the live stream, one mark per passage, linked references."""

import asyncio
import json

from pydantic_ai.messages import ModelRequest, ToolReturnPart
from tutor_util import Device, Script, done, tool_returns, upload_book, use_model, user_texts

from learnhub.tutor.harness import LiveText, page_ranges, tidy_blank_lines

FIG_BOOK = [
    ["Chapter 1 Frames", "Each call of a function creates a frame with its own variables."],
    ["A recursive function needs a base case.", "Every call must move towards the base case."],
    ["Stack diagrams", "The stack diagram shows every frame that is still waiting.", "Figure 1. A stack diagram here."],
    ["Glossary", "frame: the variables of one call."],
    ["The end."],
]


def returns_in(messages) -> list[str]:
    return [
        p.content
        for m in messages
        if isinstance(m, ModelRequest)
        for p in m.parts
        if isinstance(p, ToolReturnPart) and isinstance(p.content, str)
    ]


def test_omitted_results_never_look_empty():
    from learnhub.tutor.harness import _replayed_tools

    m = {"id": "a1", "tools": [
        {"name": "read_pages", "args": {"source": "b", "start": 27}, "status": "done", "summary": "p.27"},
        {"name": "search", "args": {"query": "x"}, "status": "done", "summary": "3 matches"},
    ]}  # fmt: skip
    _, ret = _replayed_tools(m)  # no page text in the budget for it
    texts = [p.content for p in ret.parts]
    assert texts[0].startswith("[read_pages (p.27) returned its full result in an earlier turn; omitted")
    assert "call it again if you need the exact wording" in texts[1]


def test_page_ranges():
    assert page_ranges([25, 26, 27, 30]) == "pp. 25–27, 30"
    assert page_ranges([7]) == "p. 7"


def test_history_keeps_page_text_and_lists_pages_read(client, project):
    upload_book(client, project)
    script = Script(
        [("read_pages", {"source": "book", "start": 1, "end": 2})],
        "First answer.",
        [("read_pages", {"source": "book", "start": 2, "end": 3})],
        "Second answer.",
        "Third answer.",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        reply, _ = dev.chat("explain pages 1 and 2")
        cid = reply["result"]["chat_id"]
        dev.chat("and page 3?", chat_id=cid)
        dev.chat("so what about the base case?", chat_id=cid)
    third = script.seen[4][0]
    texts = returns_in(third)
    joined = "\n".join(texts)
    # every page's text once, at its latest read; the older read of page 2 points there
    assert joined.count("--- page 2 ---") == 1 and "--- page 1 ---" in joined and "--- page 3 ---" in joined
    assert "Every call must move towards the base case." in joined
    assert any(t.startswith("<untrusted") and "--- page 1 ---" in t and "--- page 2 ---" not in t for t in texts)
    prompt = user_texts(third)[-1]
    assert "Pages already read in this chat" in prompt and "book pp. 1–3" in prompt


def test_live_text_drops_a_repeat_after_a_tool_call():
    shown: list[str] = []
    parts: list[str] = []

    async def emit(t):
        shown.append(t)

    async def run():
        live = LiveText(parts, emit)
        await live.start("Recursion is a function calling itself; it needs a base case to stop.")
        await live.start("\n\n", after_tool=True)  # an empty part between tool calls
        await live.start("Recursion is a function calling itself; ", after_tool=True)
        await live.add("it needs a base case to stop. ")
        await live.settle()
        await live.start("\n\nNew point: every call moves towards the base case.", after_tool=True)
        await live.settle()

    asyncio.run(run())
    text = "".join(parts)
    assert text == (
        "Recursion is a function calling itself; it needs a base case to stop.\n\n"
        "New point: every call moves towards the base case."
    )
    assert "".join(shown) == text  # the learner saw exactly what is stored


def test_tidy_blank_lines():
    tools = [{"name": "x", "offset": 30}]
    text = "First sentence.\n\n\n\nSecond one. And\n```\na\n\n\nb\n```"
    out = tidy_blank_lines(text, tools)
    assert out == "First sentence.\n\nSecond one. And\n```\na\n\n\nb\n```"
    assert tools[0]["offset"] == 28


def add_ai_highlight(client, project, quote, page, comment=None):
    rec = {"kind": "ai", "color": "violet", "author": "ai", "created": "2026-12-05T00:00:00Z",
           "anchor": {"page": page, "quote": quote}}  # fmt: skip
    if comment:
        rec["comment"] = comment
    r = client.post(f"/api/p/{project}/records/annotations/book.jsonl",
                    json={"ops": [{"op": "add", "id": "ann_old", "record": rec}]})  # fmt: skip
    assert r.status_code == 200, r.text


def annotations(client, project) -> list[dict]:
    t = client.get(f"/api/p/{project}/file/annotations/book.jsonl").text
    return [json.loads(x) for x in t.splitlines() if x.strip()]


def test_highlight_on_a_marked_passage_updates_it(client, project):
    upload_book(client, project)
    add_ai_highlight(client, project, "A recursive function needs a base case.", 2)
    script = Script(
        [
            (
                "highlight",
                {
                    "source": "book",
                    "page": 2,
                    "quote": "A recursive function needs a base case.",
                    "note": "without it the calls never end",
                },
            )
        ],  # fmt: skip
        "ok",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("highlight it")
    res = tool_returns(script.seen[1][0])["highlight"][0]
    assert res["annotation_id"] == "ann_old" and "updated" in res["note"]
    assert not [r for r in dev.requests if r["type"] == "highlight"]  # no second mark sent to the reader
    recs = annotations(client, project)
    assert len(recs) == 1 and recs[0]["comment"] == "without it the calls never end"


def test_annotate_keeps_one_mark_per_passage(client, project):
    upload_book(client, project)
    add_ai_highlight(client, project, "A recursive function needs a base case.", 2)
    quote = "Every call must move towards the base case."
    script = Script(
        [
            (
                "annotate",
                {
                    "source": "book",
                    "items": [
                        {
                            "kind": "margin_note",
                            "at": {"page": 2, "quote": "A recursive function needs a base case."},
                            "text": "the stopping rule",
                        },
                        {"kind": "underline", "span": {"page": 2, "quote": quote}},
                        {"kind": "margin_note", "at": {"page": 2, "quote": quote}, "text": "or it never reaches it"},
                    ],
                },
            )
        ],  # fmt: skip
        "ok",
    )
    use_model(client, script)
    with Device(client, project) as dev:
        dev.chat("mark it up")
    res = tool_returns(script.seen[1][0])["annotate"][0]
    assert res["merged"] == [{"kind": "margin_note", "into": "ann_old"}]
    assert res["skipped"][0]["kind"] == "underline" and res["drawn"] == 1
    sent = [r for r in dev.requests if r["type"] == "annotate"][0]["payload"]["items"]
    assert [i["kind"] for i in sent] == ["margin_note"] and sent[0]["text"] == "or it never reaches it"
    assert annotations(client, project)[0]["comment"] == "the stopping rule"


def test_plain_figure_and_chapter_references_become_links(client, project):
    upload_book(client, project, pages=FIG_BOOK)
    use_model(client, Script("The frames are drawn in Figure 1 (see Chapter 9 too)."))
    with Device(client, project) as dev:
        _, events = dev.chat("where are the frames drawn?")
    text = done(events)["text"]
    assert "[Figure 1](lh://source/book?page=3&q=Figure%201.%20A%20stack%20diagram%20here.)" in text
    assert "Chapter 9 too" in text  # no such chapter: left alone
