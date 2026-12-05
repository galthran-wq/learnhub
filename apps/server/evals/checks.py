"""Objective checks on one scenario run (result.json + the server traces).

Per turn, `metrics()` measures the answer and the tool use; `score()` applies the generic checks (every turn) and
the scenario's rubric. Rubric keys (see scenarios.py):

    max_words, max_pages_read, need_links, link_pages (all), link_pages_any, mentions_any, grounded_page,
    tools_all, tools_any (list of any-of groups), forbid_tools, skill, one_step, step_advances,
    need_highlight, hl_any, hl_max_words, max_highlights, min_highlights, artifact_any, note_links,
    vocab_items [lo, hi], max_questions, chapter_read [first, last, share], no_banned, judge_overview
    {pages, min_specifics}, judge_figure {page}

Book references (every turn with 25+ words unless the rubric says `refs: False`): every substantive paragraph or
bullet carries a valid lh://source link (`refs`), and every quotation is a link or has one right after it
(`quotes_linked`).

Generic checks on every turn with text: links resolve to their page (`links_valid`), no bare page numbers
(`no_bare_pages`), one ending (`one_ending`), no wall of text (`no_wall`), nothing said twice (`no_repeat`), and the
turn finished without error.
"""

from __future__ import annotations

import json
import re
import unicodedata
from functools import cache
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from .scenarios import SRC

LINK = re.compile(r"\[([^\]]*)\]\((lh://[^)\s]+)\)")
ANY_MD_LINK = re.compile(r"\[([^\]]*)\]\(([^)\s]+)\)")
BARE_PAGE = re.compile(r"(?<![\w/=&])(?:pp?\.|pages?)\s?\d+(?:\s?[–-]\s?\d+)?", re.I)
OFFER = re.compile(
    r"\b(want me to|would you like|shall i|should i|i can also|i could also|do you want|let me know|happy to|"
    r"if you(?:'d| would)? like|if you want|or i can|i can (?:make|draw|turn|save|write|walk|go|quiz|add|do))\b",
    re.I,
)
WALL_WORDS = 110
# filler that describes a topic instead of saying what the author claims (also banned in the prompt)
BANNED = re.compile(
    r"\b(this (chapter|section|book|page) (introduces|explores|provides|discusses|covers|examines|delves|lays)|"
    r"introduces (a|the) (framework|concept|idea)|provides a framework|lays (the )?(groundwork|foundation)|"
    r"sets the stage|delves? into|sheds? light|foundational (design )?(question|concept|chapter)|"
    r"plays a (crucial|key|vital) role|it'?s (important|worth) (to note|noting)|a comprehensive (overview|look)|"
    r"key takeaways?|in today'?s|at its core|the chapter'?s main lesson|"
    r"that'?s right!|great question|your turn:|here'?s a case to test it|let'?s dive|beyond the text:)",
    re.I,
)
# references a click can't follow: "Figure 1-1", "Chapter 4", "the next page" outside a link
PLAIN_REF = re.compile(
    r"\b(?:Figures?|Fig\.|Tables?|Chapters?|Ch\.)\s?\d+(?:[-.]\d+)?\b|\b(?:next|previous|following|preceding) page\b",
    re.I,
)
QUOTE = re.compile(r"[“\"]([^”\"\n]{12,400})[”\"]")
SUBSTANTIVE_WORDS = 12


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"[‐­]\s*\n?\s*", "", s)  # the book's soft hyphens at line ends
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"').replace("—", "-").replace("–", "-")
    return " ".join(s.lower().split())


@cache
def page_text(pages_dir: str, page: int) -> str:
    p = Path(pages_dir) / f"{page:04d}.txt"
    return norm(p.read_text(encoding="utf-8", errors="replace")) if p.is_file() else ""


@cache
def book_text(pages_dir: str) -> str:
    return " ".join(
        norm(f.read_text(encoding="utf-8", errors="replace")) for f in sorted(Path(pages_dir).glob("*.txt"))
    )


def words(text: str) -> int:
    t = ANY_MD_LINK.sub(lambda m: m.group(1), text)
    t = re.sub(r"```.*?```", " ", t, flags=re.S)
    return len(re.findall(r"[\w’'-]+", t))


def paragraphs(text: str) -> list[str]:
    return [p for p in re.split(r"\n\s*\n", text.strip()) if p.strip()]


def links(text: str) -> list[dict]:
    out = []
    for label, url in LINK.findall(text):
        u = urlparse(url)
        q = parse_qs(u.query)
        item = {"label": label, "kind": u.netloc, "url": url}
        if u.netloc == "source":
            item["source"] = u.path.strip("/")
            with_page = q.get("page", [None])[0]
            item["page"] = int(with_page) if with_page and with_page.isdigit() else None
            item["q"] = unquote(q.get("q", [""])[0]) if q.get("q") else ""
        else:
            item["path"] = u.path.strip("/")
        out.append(item)
    return out


def link_valid(item: dict, pages_dir: str) -> bool:
    if item["kind"] != "source":
        return True
    if item.get("source") != SRC or not item.get("page"):
        return False
    if not item.get("q"):
        return True
    q = norm(item["q"])
    pg = item["page"]
    here = page_text(pages_dir, pg) + " " + page_text(pages_dir, pg + 1)[:400]
    return q in here or q.replace("-", "") in here.replace("-", "")


def bare_pages(text: str) -> list[str]:
    t = ANY_MD_LINK.sub(" ", text)
    t = re.sub(r"`[^`]*`", " ", t)
    return BARE_PAGE.findall(t)


def repeats(text: str) -> list[str]:
    """Text the answer says twice: a paragraph of 8+ words that occurs again, or a second half that is mostly the
    first half again (the model wrote its answer, called a tool such as `suggest_replies`, then wrote it again)."""
    from learnhub.tutor.harness import repeat_share

    out = []
    seen = set()
    for p in paragraphs(text):
        n = norm(ANY_MD_LINK.sub(lambda m: m.group(1), p))
        if len(n.split()) >= 8:
            if n in seen:
                out.append(p[:80])
            seen.add(n)
    if not out and len(text) >= 160:
        for cut in (m.end() for m in re.finditer(r"\n\s*\n|(?<=[.?!])\s+", text)):
            head, tail = text[:cut], text[cut:]
            if 0.35 <= len(tail) / len(text) <= 0.65 and repeat_share(tail, head) >= 0.7:
                out.append(tail.strip()[:80])
                break
    return out


def blocks(text: str) -> list[str]:
    """Paragraphs, with list items as their own blocks (a bullet is one claim)."""
    out = []
    for p in paragraphs(re.sub(r"```.*?```", " ", text, flags=re.S)):
        items = re.split(r"\n(?=\s*(?:[-*•]|\d+\.)\s)", p)
        out.extend(i.strip() for i in items if i.strip())
    return out


def references(text: str, pages_dir: str) -> dict:
    """Book anchoring: substantive blocks (12+ words, not a closing question) without a valid lh://source link,
    and quotations (12+ chars in quotes, or a `>` block) that aren't a link label and have no link right after."""
    subs, missing = 0, []
    for b in blocks(text):
        plain = ANY_MD_LINK.sub(lambda m: m.group(1), b)
        if words(plain) < SUBSTANTIVE_WORDS or plain.rstrip(" *_)").endswith("?"):
            continue
        subs += 1
        if not any(x["kind"] == "source" and link_valid(x, pages_dir) for x in links(b)):
            missing.append(plain[:90])
    unlinked = []
    spans = [(m.start(), m.end()) for m in LINK.finditer(text)]
    for m in QUOTE.finditer(text):
        if any(a <= m.start() < e for a, e in spans):
            continue  # inside a link's label
        if len(m.group(1).split()) < 3 or norm(m.group(1)).strip(" .,;:") not in book_text(pages_dir):
            continue  # the answer's own words in quotes, not the book's
        after = text[m.end() : m.end() + 60]
        if not re.search(r"\]\(lh://source/|^\W{0,4}\[[^\]]{0,40}\]\(lh://source/", after):
            unlinked.append(m.group(1)[:80])
    for m in re.finditer(r"^>\s?(.+)$", text, flags=re.M):
        linked = "lh://source/" in m.group(1) or "lh://source/" in text[m.end() : m.end() + 80]
        if not linked and norm(re.sub(r"[*_]", "", m.group(1)))[:60] in book_text(pages_dir):
            unlinked.append(m.group(1)[:80])
    return {"substantive": subs, "unanchored": missing, "quotes_unlinked": unlinked,
            "ref_share": round(1 - len(missing) / subs, 3) if subs else None}  # fmt: skip


def plain_refs(text: str) -> list[str]:
    t = ANY_MD_LINK.sub(" ", text)
    t = re.sub(r"`[^`]*`", " ", t)
    return PLAIN_REF.findall(t)


def notes_of(calls: list[dict]) -> list[dict]:
    """The notes the turn put on passages: margin notes and highlight notes, with the passage they sit on."""
    out = []
    for c in calls:
        a = c.get("args") or {}
        if c.get("name") == "highlight" and a.get("note"):
            out.append({"passage": a.get("quote") or "", "note": a["note"]})
        elif c.get("name") == "annotate":
            for it in a.get("items") or []:
                if isinstance(it, dict) and it.get("kind") == "margin_note" and it.get("text"):
                    out.append({"passage": (it.get("at") or {}).get("quote") or "", "note": it["text"]})
    return out


def ending(text: str, suggestions: list | None) -> dict:
    """The answer's ending devices: a check question, an offer ("want me to…"), quick-reply chips. One text ending
    (a question or an offer) plus chips is fine; a question and an offer together is two endings."""
    ps = paragraphs(text)
    tail = " ".join(ps[-2:]) if ps else ""
    sentences = re.split(r"(?<=[.?!])\s+", tail)
    offers = [s for s in sentences if OFFER.search(s)]
    checks = [s for s in sentences if s.rstrip(" *_)").endswith("?") and not OFFER.search(s)]
    n = int(bool(checks)) + int(bool(offers))
    return {"check": bool(checks), "offer": bool(offers), "chips": bool(suggestions), "text_endings": n, "ok": n <= 1}


def tool_calls(trace: dict | None, msg: dict | None) -> list[dict]:
    if trace and trace.get("events"):
        out = []
        for e in trace["events"]:
            if e.get("type") != "tool":
                continue
            if not isinstance(e.get("args"), dict):  # args the model sent as invalid JSON
                e = {**e, "args": {"_raw": str(e.get("args"))[:500]}}
            out.append(e)
        return out
    return [
        {"name": t.get("name"), "args": t.get("args"), "result": None, "status": t.get("status")}
        for t in (msg or {}).get("tools") or []
    ]


def _result(c: dict):
    r = c.get("result")
    if isinstance(r, str):
        try:
            return json.loads(r)
        except ValueError:
            return r
    return r


def raw_text(trace: dict | None) -> str | None:
    """The model's own text for the turn, before the server links bare page numbers (harness `_link_pages`)."""
    msgs = (trace or {}).get("messages")
    if not msgs:
        return None
    start = 0
    for i, m in enumerate(msgs):
        if m.get("kind") == "request" and any(p.get("part_kind") == "user-prompt" for p in m.get("parts") or []):
            start = i
    parts = [
        p.get("content") or ""
        for m in msgs[start:]
        if m.get("kind") == "response"
        for p in m.get("parts") or []
        if p.get("part_kind") == "text"
    ]
    return "\n\n".join(x.strip() for x in parts if x.strip())


def metrics(turn: dict, trace: dict | None, pages_dir: str, files: list[str]) -> dict:
    msg = turn.get("message") or {}
    text = msg.get("text") or ""
    raw = raw_text(trace)
    raw = raw if raw is not None else text
    calls = tool_calls(trace, msg)
    names = [c.get("name") for c in calls]
    pages = set()
    reads = 0
    for c in calls:
        if c.get("name") == "read_pages":
            a = c.get("args") or {}
            try:
                s = int(a.get("start"))
                e = int(a.get("end") or s)
            except (TypeError, ValueError):
                continue
            reads += 1
            pages.update(range(s, min(e, s + 9) + 1))
    hls = []
    for c in calls:
        if c.get("name") != "highlight":
            continue
        a = c.get("args") or {}
        r = _result(c)
        st = r.get("status") if isinstance(r, dict) else None
        ok = isinstance(r, dict) and r.get("ok") is True
        hls.append(
            {
                "quote": a.get("quote") or "",
                "words": words(a.get("quote") or ""),
                "status": st or ("error" if isinstance(r, dict) and r.get("error") else None),
                "ok": ok,
                "page": (r or {}).get("page") if isinstance(r, dict) else a.get("page"),
            }
        )
    lk = links(text)
    src_links = [x for x in lk if x["kind"] == "source"]
    invalid = [x for x in src_links if not link_valid(x, pages_dir)]
    arts = set()
    for c in calls:
        n = c.get("name")
        a = c.get("args") or {}
        if n == "create_note":
            arts.add("note")
            if "```mermaid" in (a.get("body") or ""):
                arts.add("mermaid")
        elif n == "edit_note" and "```mermaid" in json.dumps(a):
            arts.update({"note", "mermaid"})
        elif n in ("map_add", "map_add_mermaid"):
            arts.add("map")
            if n == "map_add_mermaid":
                arts.add("mermaid")
        elif n == "annotate":
            arts.add("annotate")
        elif n == "collection_upsert":
            arts.add("collection")
    for f in files:
        if f.endswith(".svg") or f.endswith(".png") and not f.endswith(".ink.png"):
            arts.add("svg")
    vocab = sum(len((c.get("args") or {}).get("items") or []) for c in calls if c.get("name") == "collection_upsert")
    wt = [c.get("args") or {} for c in calls if c.get("name") == "walkthrough_step"]
    t_send = turn.get("t_send") or 0
    ps = paragraphs(text)
    refs = references(text, pages_dir)
    in_view = sorted({int((c.get("args") or {}).get("page") or 0) for c in calls if c.get("name") == "view_page"})
    end = ending(text, msg.get("suggestions"))
    return {
        "words": words(text),
        "paragraphs": len(ps),
        "max_para_words": max((words(p) for p in ps), default=0),
        "headings": len(re.findall(r"^#{1,6}\s|^\*\*[^*\n]{2,60}\*\*\s*$", text, flags=re.M)),
        "bullets": len(re.findall(r"^\s*(?:[-*•]|\d+\.)\s", text, flags=re.M)),
        "questions": len(re.findall(r"\?(?=\s|$|\*|\))", ANY_MD_LINK.sub(" ", text))),
        "links": len(src_links),
        "link_pages": sorted({x["page"] for x in src_links if x.get("page")}),
        "links_invalid": [x["url"][:160] for x in invalid],
        # the model's own links, before the server checked their phrases (harness _check_links)
        "raw_links_invalid": [
            x["url"][:160] for x in links(raw) if x["kind"] == "source" and not link_valid(x, pages_dir)
        ],
        "other_links": [x["url"] for x in lk if x["kind"] != "source"],
        "bare_pages": bare_pages(raw),
        "repeats": repeats(text),  # in the stored answer (what the learner sees)
        "raw_repeats": repeats(raw),  # in the model's own text, before the harness kept one copy (info)
        "mentions_physical_printed": bool(re.search(r"\b(physical|printed)\b", text, re.I)),
        "ending": end,
        "tools": names,
        "n_tools": len(names),
        "reads": reads,
        "pages_read": len(pages),
        "pages_read_list": sorted(pages),
        "refs": refs,
        "banned": sorted({m.group(0).lower() for m in BANNED.finditer(raw)}),
        "plain_refs": plain_refs(raw),  # the model's own text: the server links some of these afterwards
        "notes": notes_of(calls),
        "view_pages": in_view,
        "searches": names.count("search"),
        "outlines": names.count("outline"),
        "navigates": names.count("navigate"),
        "highlights": hls,
        "annotate_items": sum(
            len((c.get("args") or {}).get("items") or []) for c in calls if c.get("name") == "annotate"
        ),
        "client_missing": sum(
            len((cc.get("result") or {}).get("missing") or [])
            for cc in turn.get("client_calls") or []
            if cc.get("type") == "annotate" and isinstance(cc.get("result"), dict)
        ),
        "artifacts": sorted(arts),
        "vocab_items": vocab,
        "walkthrough_steps": wt,
        "wt_state": msg.get("walkthrough"),  # the stored {active, step, total, title?}: what the step pill shows
        "skill": (trace or {}).get("skill_after") or msg.get("skill"),
        "suggestions": msg.get("suggestions") or [],
        "t_first_text": round(turn["t_first_delta"] - t_send, 1) if turn.get("t_first_delta") else None,
        "t_total": round(turn["t_done"] - t_send, 1) if turn.get("t_done") else None,
        "cost": msg.get("cost") or 0.0,
        "requests": ((trace or {}).get("usage") or {}).get("requests"),
        "input_tokens": ((trace or {}).get("usage") or {}).get("input_tokens"),
        "output_tokens": ((trace or {}).get("usage") or {}).get("output_tokens"),
        "error": (msg.get("error") or turn.get("error") or {}).get("code")
        or ("timeout" if turn.get("timeout") else None),
        "text": text,
        "steer_read": bool(turn.get("steer_read")),
        "steered": bool(turn.get("t_steer")),
    }


def score(m: dict, rub: dict, prev: dict | None = None) -> dict[str, bool]:
    c: dict[str, bool] = {}
    c["finished"] = not m["error"] and bool(m["text"])
    if m["text"]:
        c["links_valid"] = not m["links_invalid"]
        c["no_bare_pages"] = not m["bare_pages"]
        c["one_ending"] = m["ending"]["ok"]
        c["no_wall"] = m["max_para_words"] <= WALL_WORDS and m["headings"] <= rub.get("max_headings", 2)
        c["no_repeat"] = not m["repeats"]
        if rub.get("refs", True) and "refs" in m and m.get("words", 0) >= 25:
            c["refs"] = not m["refs"]["unanchored"]
            c["quotes_linked"] = not m["refs"]["quotes_unlinked"]
            c["no_plain_refs"] = not m.get("plain_refs")
        j = (m.get("judge") or {}).get("notes")
        if isinstance(j, dict) and isinstance(j.get("notes"), list):
            c["notes_add_value"] = not any(isinstance(n, dict) and n.get("paraphrase") for n in j["notes"])
    low = m["text"].lower()
    for k, v in rub.items():
        if k == "max_words":
            c[k] = m["words"] <= v
        elif k == "max_pages_read":
            c[k] = m["pages_read"] <= v
        elif k == "need_links":
            c[k] = m["links"] > 0
        elif k == "link_pages":
            c[k] = all(p in m["link_pages"] for p in v)
        elif k == "link_pages_any":
            c[k] = any(p in m["link_pages"] for p in v)
        elif k == "mentions_any":
            c[k] = any(x.lower() in low for x in v)
        elif k == "grounded_page":
            c[k] = v in m["link_pages"] or bool(re.search(r"you(?:['’]re| are)\b|where you", low))
        elif k == "tools_all":
            c[k] = all(t in m["tools"] for t in v)
        elif k == "tools_any":
            c[k] = all(any(t in m["tools"] for t in grp) for grp in v)
        elif k == "forbid_tools":
            c[k] = not any(t in m["tools"] for t in v)
        elif k == "skill":
            c[k] = m["skill"] == v
        elif k == "one_step":
            ws = m["walkthrough_steps"]
            ok = len(ws) == 1
            if ok and prev and prev.get("walkthrough_steps"):
                try:
                    ok = int(ws[0].get("step")) == int(prev["walkthrough_steps"][-1].get("step")) + 1
                except (TypeError, ValueError):
                    ok = False
            c[k] = ok
        elif k == "step_advances":
            # the stored step (the pill): 1 on the first turn, one more after each Next, ended after the last step
            w, pw = m.get("wt_state") or {}, (prev or {}).get("wt_state") or {}
            if not prev:
                c[k] = w.get("active") is True and w.get("step") == 1
            elif pw.get("active") and pw.get("step", 0) >= pw.get("total", 0):
                c[k] = w.get("active") is False
            else:
                c[k] = w.get("active") is True and w.get("step") == pw.get("step", 0) + 1
        elif k == "need_highlight":
            c[k] = any(h["ok"] for h in m["highlights"])
        elif k == "hl_any":
            c[k] = any(
                any(norm(x) in norm(h["quote"]) or norm(h["quote"]) in norm(x) for x in v)
                for h in m["highlights"]
                if h["ok"]
            )
        elif k == "hl_max_words":
            c[k] = all(h["words"] <= v for h in m["highlights"])
        elif k == "max_highlights":
            c[k] = sum(h["ok"] for h in m["highlights"]) <= v
        elif k == "min_highlights":
            c[k] = sum(h["ok"] for h in m["highlights"]) >= v
        elif k == "chapter_read":
            a, b, share = v
            got = len([p for p in m["pages_read_list"] if a <= p <= b])
            c[k] = got >= share * (b - a + 1)
        elif k == "max_rereads":
            c[k] = m.get("rereads", 0) <= v
        elif k == "no_recap":
            # the answer doesn't restate the previous one (a walkthrough after an overview starts with step 1)
            from learnhub.tutor.harness import repeat_share

            c[k] = not prev or repeat_share(m["text"], prev.get("text") or "") < 0.3
        elif k == "no_banned":
            c[k] = not m["banned"]
        elif k == "judge_overview":
            j = (m.get("judge") or {}).get("overview") or {}
            c["specifics"] = j.get("n_specifics", 0) >= v.get("min_specifics", 6)
        elif k == "judge_figure":
            j = (m.get("judge") or {}).get("figure") or {}
            c["figure_correct"] = bool(j.get("describes_figure")) and bool(j.get("correct"))
        elif k == "artifact_any":
            c[k] = any(a in m["artifacts"] for a in v)
        elif k == "note_links":
            c[k] = m.get("note_has_links", False)
        elif k == "vocab_items":
            c[k] = v[0] <= m["vocab_items"] <= v[1]
        elif k == "steer_read":
            c[k] = bool(m.get("steer_read"))
        elif k == "max_questions":
            c[k] = m["questions"] <= v  # an imperative ("Say in your own words…") is a question too
    return c


def evaluate(result: dict, traces_dir: Path, pages_dir: str, scen: dict, repo: Path | None = None,
             judge=None) -> list[dict]:  # fmt: skip
    """Metrics and checks for every turn of one scenario run. `judge(rubric, metrics, turn) -> dict` runs the LLM
    judges the rubric asks for (report.py; without it those checks fail)."""
    files = [p for a in result.get("artifacts") or [] for p, st in a.get("files") or [] if st != "D"]
    out = []
    prev = None
    rubric = scen.get("rubric") or {}
    read_before: set[int] = set()
    for t in result.get("turns") or []:
        trace = None
        if t.get("chat_id") and t.get("turn_id"):
            f = traces_dir / f"{t['chat_id']}__{t['turn_id']}.json"
            if f.is_file():
                trace = json.loads(f.read_text())
        m = metrics(t, trace, pages_dir, files)
        m["rereads"] = len(set(m["pages_read_list"]) & read_before)
        read_before |= set(m["pages_read_list"])
        if repo is not None:
            for c in tool_calls(trace, t.get("message")):
                if c.get("name") == "create_note":
                    m["note_has_links"] = "lh://source/" in ((c.get("args") or {}).get("body") or "")
        rub = {**(rubric.get("all") or {}), **(rubric.get(t["index"]) or {})}
        if judge is not None and (
            rub.get("judge_overview") or rub.get("judge_figure") or m["notes"] or m["words"] >= 40
        ):
            m["judge"] = judge(rub, m, t)
        checks = score(m, rub, prev)
        m["checks"] = checks
        m["pass"] = round(sum(checks.values()) / max(1, len(checks)), 3)
        out.append(m)
        prev = m
    return out
