"""Score eval runs and print the tables.

    uv run --frozen python -m evals.report baseline [round1 …] [--md out.md]

For every <label>/<model> under $LH_EVAL_HOME/runs: runs checks.py on each scenario, writes scores.json and
digest.md (a compact transcript per scenario for reading and judging: the answer, the tool calls with short args
and results, the failed checks, the screenshots). Judged scores (1-5, my own reading of the traces and
screenshots) are read from runs/<label>/judged.json: {"<model>": {"<scenario>": score}}.
"""

from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path

from .checks import evaluate, tool_calls
from .run import FIXTURE, HOME, PROJECT_SRC
from .scenarios import BY_ID, SCENARIOS, SRC

PAGES = str(FIXTURE / "repos" / PROJECT_SRC / "sources" / SRC / "pages")


def _short(v, n=160) -> str:
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= n else s[:n] + "…"


def score_run(root: Path) -> dict:
    out = {}
    for sc in SCENARIOS:
        f = root / sc["id"] / "result.json"
        if not f.is_file():
            continue
        res = json.loads(f.read_text())
        turns = evaluate(res, root / "traces", PAGES, sc, root / "data" / "repos" / sc["id"])
        out[sc["id"]] = {
            "turns": turns,
            "runner_error": res.get("runner_error"),
            "artifacts": res.get("artifacts"),
            "screenshots": res.get("screenshots"),
            "result": res,
        }
    return out


def digest(root: Path, scores: dict) -> str:
    lines = [f"# {root.parent.name} / {root.name}\n"]
    for sid, s in scores.items():
        sc = BY_ID[sid]
        lines.append(f"\n## {sid}: {sc['title']}\n")
        if s.get("runner_error"):
            lines.append(f"RUNNER ERROR: {s['runner_error']}\n")
        res = s["result"]
        for t, m in zip(res["turns"], s["turns"], strict=False):
            failed = [k for k, v in m["checks"].items() if not v]
            lines.append(f"### turn {t['index']}: {t.get('say') or '[Next]'}\n")
            lines.append(
                f"- {m['words']} words, first text {m['t_first_text']} s, total {m['t_total']} s, "
                f"${m['cost']:.4f}, {m['requests']} requests, pages read {m['pages_read']}, skill {m['skill']}"
            )
            lines.append(f"- ending {m['ending']}, suggestions {m['suggestions']}")
            lines.append(f"- FAILED: {failed}" if failed else "- all checks pass")
            if m["bare_pages"]:
                lines.append(f"- bare page refs: {m['bare_pages']}")
            if m["links_invalid"]:
                lines.append(f"- invalid links: {m['links_invalid']}")
            trace = None
            tf = root / "traces" / f"{t.get('chat_id')}__{t.get('turn_id')}.json"
            if tf.is_file():
                trace = json.loads(tf.read_text())
            lines.append("\nTools:")
            for c in tool_calls(trace, t.get("message")):
                a = dict(c.get("args") or {})
                a.pop("source", None)
                lines.append(f"- `{c.get('name')}` {_short(a, 220)} -> {_short(c.get('result') or '', 160)}")
            lines.append("\nAnswer:\n")
            lines.append("> " + (m["text"] or "(empty)").replace("\n", "\n> "))
            lines.append("")
        if s.get("artifacts"):
            lines.append(
                "Commits: "
                + "; ".join(f"{a['subject']} [{', '.join(p for p, _ in a['files'])}]" for a in s["artifacts"])
            )
        lines.append(f"Screenshots: {', '.join(s.get('screenshots') or [])}\n")
    return "\n".join(lines)


def summarize(scores: dict, judged: dict | None) -> dict:
    turns = [m for s in scores.values() for m in s["turns"]]
    if not turns:
        return {}
    texted = [m for m in turns if m["text"]]
    hls = [h for m in turns for h in m["highlights"]]
    ft = [m["t_first_text"] for m in turns if m["t_first_text"] is not None]
    tt = [m["t_total"] for m in turns if m["t_total"] is not None]
    sc_pass = [statistics.mean(m["pass"] for m in s["turns"]) for s in scores.values() if s["turns"]]
    return {
        "scenarios": len(scores),
        "turns": len(turns),
        "objective": round(100 * statistics.mean(sc_pass), 1),
        "all_pass_turns": round(100 * sum(all(m["checks"].values()) for m in turns) / len(turns), 1),
        "words_median": statistics.median(m["words"] for m in texted) if texted else 0,
        "words_max": max((m["words"] for m in texted), default=0),
        "walls": sum(not m["checks"].get("no_wall", True) for m in turns),
        "bare_pages": sum(bool(m["bare_pages"]) for m in turns),
        "invalid_links": sum(len(m["links_invalid"]) for m in turns),
        "links": sum(m["links"] for m in turns),
        "multi_endings": sum(not m["ending"]["ok"] for m in texted),
        "pages_read_mean": round(statistics.mean(m["pages_read"] for m in turns), 1),
        "pages_read_max": max(m["pages_read"] for m in turns),
        "searches": sum(m["searches"] for m in turns),
        "navigates": sum(m["navigates"] for m in turns),
        "highlights": len(hls),
        "hl_exact": sum(h["status"] == "ok" for h in hls),
        "hl_failed": sum(not h["ok"] for h in hls),
        "hl_words_median": statistics.median(h["words"] for h in hls) if hls else 0,
        "first_text_median": round(statistics.median(ft), 1) if ft else None,
        "total_median": round(statistics.median(tt), 1) if tt else None,
        "total_max": round(max(tt), 1) if tt else None,
        "cost": round(sum(m["cost"] for m in turns), 4),
        "cost_per_turn": round(sum(m["cost"] for m in turns) / len(turns), 4),
        "errors": sum(bool(m["error"]) for m in turns),
        "judged": round(statistics.mean(judged.values()), 2) if judged else None,
    }


ROWS = [
    ("objective", "objective checks passed, % (mean per scenario)"),
    ("judged", "judged score, 1-5 (mean)"),
    ("all_pass_turns", "turns passing every check, %"),
    ("words_median", "words per answer, median"),
    ("words_max", "words per answer, max"),
    ("walls", "turns with a wall of text"),
    ("multi_endings", "turns with two endings (question + offer)"),
    ("bare_pages", "turns with bare page numbers"),
    ("links", "lh:// source links"),
    ("invalid_links", "links whose quote isn't on the page"),
    ("pages_read_mean", "pages read per turn, mean"),
    ("pages_read_max", "pages read in one turn, max"),
    ("searches", "search calls"),
    ("navigates", "navigate calls"),
    ("highlights", "highlights"),
    ("hl_exact", "highlights matched exactly"),
    ("hl_failed", "highlights refused"),
    ("hl_words_median", "highlight length, words, median"),
    ("first_text_median", "time to first text, s, median"),
    ("total_median", "turn time, s, median"),
    ("total_max", "turn time, s, max"),
    ("cost_per_turn", "cost per turn, $"),
    ("cost", "cost, all turns, $"),
    ("errors", "turns with errors"),
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("labels", nargs="+")
    ap.add_argument("--md", type=Path)
    a = ap.parse_args()
    cols, per_sc = [], {}
    for label in a.labels:
        judged_all = {}
        jf = HOME / "runs" / label / "judged.json"
        if jf.is_file():
            judged_all = json.loads(jf.read_text())
        for root in sorted(p for p in (HOME / "runs" / label).iterdir() if p.is_dir()):
            scores = score_run(root)
            if not scores:
                continue
            model = root.name.replace("__", "/")
            (root / "scores.json").write_text(
                json.dumps({k: v["turns"] for k, v in scores.items()}, indent=1, ensure_ascii=False)
            )
            (root / "digest.md").write_text(digest(root, scores))
            judged = judged_all.get(model) or {}
            cols.append(
                (f"{label} {model.split('/')[-1]}", summarize(scores, {k: v for k, v in judged.items() if k in scores}))
            )
            for sid, s in scores.items():
                pct = round(100 * statistics.mean(m["pass"] for m in s["turns"])) if s["turns"] else 0
                j = judged.get(sid)
                per_sc.setdefault(sid, {})[cols[-1][0]] = f"{pct}" + (f" / {j}" if j is not None else "")
    out = ["| metric | " + " | ".join(c for c, _ in cols) + " |", "|---|" + "---|" * len(cols)]
    for key, name in ROWS:
        out.append(f"| {name} | " + " | ".join(str(s.get(key, "")) for _, s in cols) + " |")
    out += [
        "",
        "Per scenario: objective % / judged",
        "",
        "| scenario | " + " | ".join(c for c, _ in cols) + " |",
        "|---|" + "---|" * len(cols),
    ]
    for sid in [s["id"] for s in SCENARIOS if s["id"] in per_sc]:
        out.append(f"| {sid} | " + " | ".join(per_sc[sid].get(c, "") for c, _ in cols) + " |")
    txt = "\n".join(out)
    print(txt)
    if a.md:
        a.md.write_text(txt + "\n")


if __name__ == "__main__":
    main()
