"""LLM judges for the checks a regex can't do (scored by report.py, cached next to each scenario's result).

- `overview`: the chapter's text and the answer go to the judge, which lists the answer's concrete specifics
  (claims, named examples, numbers, definitions, mechanisms) and says for each whether the source states it, plus
  the generic sentences (topic descriptions with no claim). The check counts the specifics found in the source.
- `figure`: the page, rendered with PDFium, and the answer go to the judge, which says whether the answer
  describes what the page shows and whether it is correct.

The judge is `deepseek/deepseek-v4.1-flash` (text and image input), via OpenRouter, never a 403 provider. Its
cost goes to `runs/<label>/judge-costs.jsonl`, which `run.total_spend` counts. Judge results are cached in
`<scenario>/judge-<turn>.json`, so re-scoring is free.
"""

from __future__ import annotations

import base64
import io
import json
import re
import time
from pathlib import Path

import httpx

JUDGE_MODEL = "deepseek/deepseek-v4.1-flash"
URL = "https://openrouter.ai/api/v1/chat/completions"

OVERVIEW = """\
You check a tutor's overview of a book chapter against the chapter's text. The learner asked for an overview "to \
understand what the author is getting at, without reading all of it, but not watered down".

Return only JSON:
{"specifics": [{"claim": "<one concrete specific the answer states, in a few words>", "in_source": true|false,
                "page": <page number where the source states it, or null>}],
 "generic": ["<a sentence of the answer that describes a topic without making a claim, e.g. 'introduces a \
framework for…', 'explores the trade-offs'>"],
 "thesis_is_argument": true|false,
 "missed": ["<a main point of the chapter the answer leaves out>"],
 "score": <1-5: 5 = dense, specific, the author's argument and main points; 1 = abstract topic list>}

List every specific the answer states (all of them, up to 40), not a sample. \
A specific is a concrete claim, definition, named example or case study, number, mechanism or trade-off, as the \
author states it. Topic names alone ("Reliability", "Scalability") are not specifics. in_source is true only when \
the chapter text states it (paraphrase is fine). "thesis_is_argument": the opening states what the author argues, \
not just what the chapter is about. List at most 5 missed points."""

FIGURE = """\
You check a tutor's answer about a page of a book. The image is that page as the learner sees it. The learner \
asked about what is on screen (a figure). Return only JSON:
{"describes_figure": true|false, "correct": true|false, "errors": ["<a wrong statement about the page>"],
 "score": <1-5: 5 = says concretely what the figure shows and the point it makes, nothing wrong>}

"describes_figure": the answer talks about the figure or picture itself (what it depicts, its parts, labels, axes), \
not only about the surrounding text. "correct": nothing it says about the page contradicts the image."""


NOTES = """\
You check the notes a tutor wrote next to passages of a book. For each note, say whether it is just a paraphrase \
or summary of its passage (it restates what the passage says), or whether it adds something the passage doesn't \
say (why it matters, a consequence, a connection, a question). Return only JSON:
{"notes": [{"paraphrase": true|false, "why": "<a few words>"}]}, one entry per note, in order."""


REGISTER = """\
You rate a tutor's answer to a learner reading a technical book. The learner wants the level of a strong peer or a \
good lecturer: precise, information-dense, in the book's terminology; not simplified, not hand-holding, no chatty \
filler ("That's right!", "Your turn:", "Great question"), no comprehension checks after every point. Return only \
JSON: {"register": <1-5: 5 = dense and precise like a good lecturer; 1 = simplified, chatty, hand-holding>,
"issues": ["<a short example of filler, simplification or hand-holding>"]}"""


def _key() -> str:
    from .run import read_key

    return read_key()


def _call(messages: list[dict], cost_log: Path, tag: str) -> dict:
    body = {
        "model": JUDGE_MODEL,
        "messages": messages,
        "max_tokens": 6000,
        "temperature": 0,
        "usage": {"include": True},
        "reasoning": {"enabled": False},
        "response_format": {"type": "json_object"},
    }
    last = None
    for attempt in range(3):
        try:
            r = httpx.post(URL, json=body, headers={"Authorization": f"Bearer {_key()}"}, timeout=180)
            r.raise_for_status()
            data = r.json()
            usage = data.get("usage") or {}
            with cost_log.open("a") as f:
                f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "kind": "judge",
                                    "tag": tag, "model": JUDGE_MODEL, "input_tokens": usage.get("prompt_tokens"),
                                    "output_tokens": usage.get("completion_tokens"),
                                    "cost": usage.get("cost") or 0}) + "\n")  # fmt: skip
            text = data["choices"][0]["message"]["content"] or ""
            m = re.search(r"\{.*\}", text, re.S)
            return json.loads(m.group(0) if m else text)
        except (httpx.HTTPError, ValueError, KeyError, IndexError) as e:
            last = e
            time.sleep(2 + 3 * attempt)
    return {"error": f"{type(last).__name__}: {last}"}


def chapter_text(pages_dir: str, first: int, last: int) -> str:
    parts = []
    for p in range(first, last + 1):
        f = Path(pages_dir) / f"{p:04d}.txt"
        if f.is_file():
            parts.append(f"--- page {p} ---\n{f.read_text(encoding='utf-8', errors='replace')}")
    return "\n".join(parts)


def judge_overview(answer: str, pages_dir: str, first: int, last: int, cost_log: Path, tag: str) -> dict:
    src = chapter_text(pages_dir, first, last)
    msgs = [
        {"role": "system", "content": OVERVIEW},
        {"role": "user", "content": f"CHAPTER TEXT (pages {first}-{last}):\n{src}\n\nTUTOR ANSWER:\n{answer}"},
    ]
    out = _call(msgs, cost_log, tag)
    sp = out.get("specifics") if isinstance(out.get("specifics"), list) else []
    out["n_specifics"] = sum(1 for s in sp if isinstance(s, dict) and s.get("in_source") is True)
    out["n_not_in_source"] = sum(1 for s in sp if isinstance(s, dict) and s.get("in_source") is False)
    return out


def render_page(pdf: Path, page: int, px: int = 1400) -> bytes:
    import pypdfium2 as pdfium

    d = pdfium.PdfDocument(str(pdf))
    try:
        pg = d[page - 1]
        w, h = pg.get_size()
        img = pg.render(scale=px / max(w, h)).to_pil().convert("RGB")
        buf = io.BytesIO()
        img.save(buf, "PNG")
        return buf.getvalue()
    finally:
        d.close()


def judge_figure(answer: str, question: str, pdf: Path, page: int, cost_log: Path, tag: str) -> dict:
    png = base64.b64encode(render_page(pdf, page)).decode()
    msgs = [
        {"role": "system", "content": FIGURE},
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{png}"}},
                {"type": "text", "text": f"PAGE {page}. LEARNER: {question}\n\nTUTOR ANSWER:\n{answer}"},
            ],
        },
    ]
    return _call(msgs, cost_log, tag)


def judge_notes(notes: list[dict], cost_log: Path, tag: str) -> dict:
    body = "\n\n".join(f"{i + 1}. PASSAGE: {n['passage']}\n   NOTE: {n['note']}" for i, n in enumerate(notes))
    return _call([{"role": "system", "content": NOTES}, {"role": "user", "content": body}], cost_log, tag)


def run_judges(spec: dict, turn_text: str, question: str, out_file: Path, pages_dir: str, pdf: Path | None,
               cost_log: Path, tag: str, notes: list[dict] | None = None) -> dict:  # fmt: skip
    """The judges a rubric asks for (`judge_overview: {pages: [a, b], ...}`, `judge_figure: {page: n}`), cached."""
    if out_file.is_file():
        cached = json.loads(out_file.read_text())
        errors = any("error" in v for v in cached.values() if isinstance(v, dict))
        want_reg = len(turn_text.split()) >= 40
        fresh = ("notes" in cached or not notes) and ("register" in cached or not want_reg)
        if cached.get("_text") == turn_text and fresh and not errors:
            return cached
    res: dict = {"_text": turn_text}
    if notes:
        res["notes"] = judge_notes(notes, cost_log, tag)
    if not turn_text.strip():
        return res
    if len(turn_text.split()) >= 40:
        res["register"] = _call(
            [
                {"role": "system", "content": REGISTER},
                {"role": "user", "content": f"LEARNER: {question}\n\nTUTOR:\n{turn_text}"},
            ],
            cost_log,
            tag,
        )
    if spec.get("judge_overview"):
        a, b = spec["judge_overview"]["pages"]
        res["overview"] = judge_overview(turn_text, pages_dir, a, b, cost_log, tag)
    if spec.get("judge_figure") and pdf is not None:
        res["figure"] = judge_figure(turn_text, question, pdf, spec["judge_figure"]["page"], cost_log, tag)
    out_file.write_text(json.dumps(res, ensure_ascii=False, indent=1))
    return res
