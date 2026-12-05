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
