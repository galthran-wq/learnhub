"""The tutor evals' objective checks (evals/checks.py) that guard the 2026-12-05 UI audit fixes."""

from evals.checks import repeats, score

STEP = (
    "**Describing load.** Before you can talk about growth, you need a few numbers that describe the load on the "
    "system: requests per second, the ratio of reads to writes, or active users."
)


def base_metrics(text: str, **kw) -> dict:
    m = {"error": None, "text": text, "links_invalid": [], "bare_pages": [], "ending": {"ok": True},
         "max_para_words": 40, "headings": 0, "repeats": repeats(text)}  # fmt: skip
    return {**m, **kw}


def test_no_repeat_check():
    assert repeats(STEP + "\n\nWhich of these matters most for a timeline?") == []
    twice = STEP + "\n\n" + STEP.replace("**", "")
    assert repeats(twice)
    assert score(base_metrics(twice), {})["no_repeat"] is False
    assert score(base_metrics(STEP), {})["no_repeat"] is True
    # nearly the same, not split at a paragraph
    again = STEP + " " + STEP.replace("system:", "system -").replace("**", "")
    assert repeats(again)


def test_step_advances_check():
    def m(wt):
        return base_metrics(STEP, wt_state=wt)

    first = m({"active": True, "step": 1, "total": 3})
    assert score(first, {"step_advances": True})["step_advances"] is True
    stale = m({"active": True, "step": 1, "total": 3})
    assert score(stale, {"step_advances": True}, prev=first)["step_advances"] is False
    second = m({"active": True, "step": 2, "total": 3})
    assert score(second, {"step_advances": True}, prev=first)["step_advances"] is True
    last = m({"active": True, "step": 3, "total": 3})
    ended = m({"active": False, "step": 3, "total": 3})
    assert score(ended, {"step_advances": True}, prev=last)["step_advances"] is True


def test_reference_checks(tmp_path):
    from evals.checks import BANNED, references

    (tmp_path / "0001.txt").write_text("It is legal for a function to call itself. That is called recursion.\n")
    pages = str(tmp_path)
    link = "[recursion](lh://source/designing-data-intensive-applications-by-martin?page=1&q=That%20is%20called%20recursion)"
    linked = f"A function that calls itself is using {link}, and every such function needs a way to stop."
    bare = "A function that calls itself is using recursion, and every such function needs a way to stop."
    r = references(f"{linked}\n\n- {bare}\n- short bullet\n\nWhat stops it?", pages)
    assert r["substantive"] == 2 and len(r["unanchored"]) == 1 and r["ref_share"] == 0.5
    # a quotation of the book needs a link; the answer's own words in quotes don't
    q = references('The book says "it is legal for a function to call itself" here, "not my words at all".', pages)
    assert q["quotes_unlinked"] == ["it is legal for a function to call itself"]
    linked_q = references(f'The book says "it is legal for a function to call itself" {link}.', pages)
    assert not linked_q["quotes_unlinked"]
    assert BANNED.search("This chapter introduces a framework for reliability")
    assert not BANNED.search("Twitter fans each tweet out to the followers' timelines")


def test_overview_and_figure_checks():
    judge = {"overview": {"n_specifics": 9}, "figure": {"describes_figure": True, "correct": False}}
    m = base_metrics(STEP, pages_read_list=list(range(25, 40)), highlights=[{"ok": True}] * 3, banned=[], judge=judge)
    rub = {"chapter_read": [25, 45, 0.6], "min_highlights": 3, "no_banned": True,
           "judge_overview": {"min_specifics": 8}, "judge_figure": {"page": 48}}  # fmt: skip
    c = score(m, rub)
    assert c["chapter_read"] is True and c["min_highlights"] is True and c["no_banned"] is True
    assert c["specifics"] is True and c["figure_correct"] is False
    assert score({**m, "pages_read_list": [25, 26, 44, 45]}, {"chapter_read": [25, 45, 0.6]})["chapter_read"] is False
