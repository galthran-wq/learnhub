"""S9 measurements from a simulated-learner run: the sim's log, the worker's call log and the script.

    python -m sim.analyze --script sim/scripts/s9-main.yaml --sim run.jsonl --worker /data/voice-logs/<call>.jsonl

Prints one JSON object per test with the numbers RESULTS.md uses:
- test 1: end of the learner's speech -> first agent audio, per replied utterance (p50/p95), plus the worker-side
  breakdown (transcript final, chat_send, first tutor text) when the worker log is given;
- test 2: barge-in: learner speech start -> agent audio off; the cut turn stored stopped with `spoken`; the next
  answer mentions one of `expect_any`;
- test 3: false cut-offs: a learner turn the worker closed while the utterance was still going (pause steps);
- test 4: client tools per named-passage prompt: correct page, wrong highlights, highlight skew vs first audio;
- screen vs voice (voice rework): for every sentence-gated tool, the time it was applied minus the time the sentence
  leading to it started playing (worker log: `voice_gate`, `sentence_start`), and the sentences dropped as stale.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import yaml


def load(path: str | None) -> list[dict]:
    if not path or not Path(path).is_file():
        return []
    return [json.loads(x) for x in Path(path).read_text().splitlines() if x.strip()]


def pct(xs: list[float], q: float) -> float | None:
    if not xs:
        return None
    xs = sorted(xs)
    k = (len(xs) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(xs) - 1)
    return round(xs[lo] + (xs[hi] - xs[lo]) * (k - lo), 3)


def windows(sim: list[dict]) -> list[dict]:
    """Per script step: its events, from its `step` line to the next one."""
    out, cur = [], None
    for e in sim:
        if e["ev"] == "step":
            cur = {"i": e["i"], "id": e.get("id"), "t0": e["t"], "events": []}
            out.append(cur)
        elif cur is not None:
            cur["events"].append(e)
    for a, b in zip(out, out[1:] + [None], strict=False):
        a["t1"] = b["t0"] if b else (a["events"][-1]["t"] if a["events"] else a["t0"]) + 60
    return out


def analyze(script: dict, sim: list[dict], worker: list[dict]) -> dict:
    steps = {s.get("id"): s for s in script["steps"]}
    ws = windows(sim)
    res: dict = {}
    # ---- test 1
    lat, rows = [], []
    for w in ws:
        st = steps.get(w["id"]) or {}
        said = next((e for e in w["events"] if e["ev"] == "said"), None)
        if not said or st.get("wait") == "none" or 1 not in (st.get("test") or []):
            continue
        end = said["end"]
        # agent audio already on when the learner stopped (talked over it): not a latency sample
        ons = [e["t"] for e in w["events"] if e["ev"] == "agent_audio_on" and e["t"] > end]
        if not ons:
            rows.append({"id": w["id"], "latency": None})
            continue
        lt = round(ons[0] - end, 3)
        lat.append(lt)
        row = {"id": w["id"], "latency": lt}
        if worker:
            wk = [e for e in worker if end - 30 < e["t"] < ons[0] + 0.5]
            ut = next((e for e in wk if e["ev"] == "user_turn" and e["t"] >= end - 1), None)
            ft = next((e for e in wk if e["ev"] == "first_text" and ut and e["t"] >= ut["t"]), None)
            na = next((e for e in wk if e["ev"] == "narration" and ut and e["t"] >= ut["t"]), None)
            if ut:
                row["eou"] = round(ut["t"] - end, 3)  # end of speech -> turn closed (VAD + ASR + detector)
            # the tutor's own words, not a progress line or filler (old worker logs label a filler first_text too):
            # its first streamed text after the turn closed, and the first audio start after that
            fd = next((e for e in worker if e["ev"] == "chat_delta" and ut and ut["t"] <= e["t"] <= w["t1"]), None)
            if ut and fd:
                row["tutor_first_text"] = round(fd["t"] - ut["t"], 3)
                fw = next((e["t"] for e in w["events"] if e["ev"] == "agent_audio_on" and e["t"] >= fd["t"]), None)
                if fw:
                    row["first_words"] = round(fw - end, 3)
            row["narrated_first"] = bool(na and ft and na["t"] <= ft["t"])
            # realtime: the delegated answer (spoken after the tutor's turn), learner's speech end -> its audio
            rs = next((e for e in worker if e["ev"] == "tutor_result_spoken" and end < e["t"] < w["t1"]), None)
            if rs:
                on2 = next((e["t"] for e in w["events"] if e["ev"] == "agent_audio_on" and e["t"] > rs["t"]), None)
                if on2:
                    row["answer"] = round(on2 - end, 3)
                    row["delegated"] = True
        rows.append(row)
    res["test1"] = {"n": len(lat), "p50": pct(lat, 0.5), "p95": pct(lat, 0.95), "max": max(lat) if lat else None,
                    "no_reply": sum(1 for r in rows if r["latency"] is None), "rows": rows}  # fmt: skip
    ans = [r["answer"] for r in rows if r.get("answer") is not None]
    if ans:
        res["test1"].update(answer_n=len(ans), answer_p50=pct(ans, 0.5), answer_p95=pct(ans, 0.95))
    fws = [r["first_words"] for r in rows if r.get("first_words") is not None]
    if fws:
        res["test1"].update(first_words_p50=pct(fws, 0.5), first_words_p95=pct(fws, 0.95))
    if worker:
        for k in ("eou", "tutor_first_text"):
            xs = [r[k] for r in rows if r.get(k) is not None]
            res["test1"][f"{k}_p50"] = pct(xs, 0.5)
    # ---- test 2
    b_rows = []
    for idx, w in enumerate(ws):
        st = steps.get(w["id"]) or {}
        if 2 not in (st.get("test") or []) or "barge_after" not in st:
            continue
        start = next((e["t"] for e in w["events"] if e["ev"] == "user_speech_start"), None)
        barge = next((e for e in w["events"] if e["ev"] == "barge"), {})
        if not barge.get("agent_on"):  # the agent wasn't talking: not a barge-in sample
            start = None
        offs = [e.get("at", e["t"]) for e in w["events"] if e["ev"] == "agent_audio_off" and start and e["t"] > start]
        stop_ms = round((offs[0] - start) * 1000) if offs and start else None
        dones = [e for e in w["events"] if e["ev"] == "chat_done"]
        prev = ws[idx - 1]["events"] if idx else []
        cut = [e for e in prev + w["events"] if e["ev"] == "chat_done" and e.get("stopped")]
        answer = next((e for e in dones if not e.get("stopped")), None)
        text = (answer or {}).get("text") or ""
        ok_answer = any(k.lower() in text.lower() for k in st.get("expect_any") or [])
        b_rows.append({"id": w["id"], "stop_ms": stop_ms, "stored_stopped": bool(cut),
                       "spoken": (cut[-1].get("spoken") if cut else None), "answer_ok": ok_answer,
                       "answer": text[:160]})  # fmt: skip
    st_ms = [r["stop_ms"] for r in b_rows if r["stop_ms"] is not None]
    res["test2"] = {"n": len(b_rows), "stop_ms_p50": pct(st_ms, 0.5), "stop_ms_max": max(st_ms) if st_ms else None,
                    "within_300ms": sum(1 for x in st_ms if x <= 300),
                    "stored_stopped": sum(r["stored_stopped"] for r in b_rows),
                    "with_spoken": sum(1 for r in b_rows if r["spoken"] is not None),
                    "answer_ok": sum(r["answer_ok"] for r in b_rows), "rows": b_rows}  # fmt: skip
    # ---- test 3
    p_rows = []
    for w in ws:
        st = steps.get(w["id"]) or {}
        if 3 not in (st.get("test") or []):
            continue
        s0 = next((e["t"] for e in w["events"] if e["ev"] == "user_speech_start"), None)
        said = next((e for e in w["events"] if e["ev"] == "said"), None)
        if not s0 or not said:
            continue
        cut_audio = any(e["ev"] == "agent_audio_on" and s0 < e["t"] < said["end"] - 0.2 for e in w["events"])
        cut_turn = [e for e in worker if e["ev"] == "user_turn" and s0 < e["t"] < said["end"] - 0.2]
        p_rows.append({"id": w["id"], "false_cutoff": bool(cut_audio or cut_turn),
                       "turn_texts": [e.get("text") for e in worker if e["ev"] == "user_turn"
                                      and s0 < e["t"] < said["end"] + 6]})  # fmt: skip
    res["test3"] = {"n": len(p_rows), "false_cutoffs": sum(r["false_cutoff"] for r in p_rows), "rows": p_rows}
    # ---- test 4
    t_rows = []
    skews = []
    for w in ws:
        st = steps.get(w["id"]) or {}
        if 4 not in (st.get("test") or []):
            continue
        want = set(st.get("expect_pages") or [])
        tools = [e for e in w["events"] if e["ev"] in ("tool_navigate", "tool_highlight", "tool_annotate")]
        hl = [e for e in tools if e["ev"] == "tool_highlight"]
        pages = [e.get("page") for e in tools if e.get("page")]
        correct = any(p in want for p in pages)
        wrong = [e.get("page") for e in hl if e.get("page") not in want]
        said = next((e for e in w["events"] if e["ev"] == "said"), None)
        on = next((e["t"] for e in w["events"] if e["ev"] == "agent_audio_on" and said and e["t"] > said["end"]), None)
        skew = round(tools[0]["t"] - on, 3) if tools and on else None
        if skew is not None:
            skews.append(skew)
        t_rows.append({"id": w["id"], "want": sorted(want), "got": pages, "correct": correct, "wrong_highlights": wrong,
                       "tools": [e["ev"][5:] for e in tools], "skew_vs_first_audio": skew,
                       "quotes": [e.get("quote") for e in hl]})  # fmt: skip
    res["test4"] = {"n": len(t_rows), "correct": sum(r["correct"] for r in t_rows),
                    "wrong_highlights": sum(len(r["wrong_highlights"]) for r in t_rows),
                    "skew_p50": pct(skews, 0.5), "skew_min": min(skews) if skews else None,
                    "skew_max": max(skews) if skews else None,
                    "within_1s": sum(1 for s in skews if abs(s) <= 1.0), "rows": t_rows}  # fmt: skip
    if any(e["ev"] == "voice_gate" for e in worker):
        res["skew"] = screen_vs_voice(worker)
    return res


def screen_vs_voice(worker: list[dict]) -> dict:
    """Sentence-gated tools: applied time minus the start of the sentence leading to them (positive: the screen
    moved after the voice got there). A tool called before any text is measured against the first sentence after it
    (the one that refers to it)."""
    rows, lead, first = [], [], []
    for g in (e for e in worker if e["ev"] == "voice_gate" and e.get("name") in ("navigate", "highlight", "annotate")):
        starts = [e for e in worker if e["ev"] == "sentence_start" and e.get("turn") == g.get("turn")
                  and not e.get("progress") and not e.get("dropped")]  # fmt: skip
        need = int(g.get("need") or 0)
        if need:
            st = next((e for e in sorted(starts, key=lambda e: e["end"]) if e["end"] >= need), None)
        else:
            st = next((e for e in starts if e["t"] >= g["t"] - 30), None)
        row = {"turn": g.get("turn"), "name": g.get("name"), "need": need, "waited": g.get("waited"),
               "forced": g.get("forced")}  # fmt: skip
        if st:
            row["skew"] = round(g["t"] - st["t"], 3)
            (lead if need else first).append(row["skew"])
        rows.append(row)
    allx = lead + first
    dropped = [e for e in worker if e["ev"] == "sentence_dropped" and e.get("why") == "screen moved"]
    return {"n": len(rows), "measured": len(allx), "abs_p50": pct([abs(x) for x in allx], 0.5),
            "abs_p95": pct([abs(x) for x in allx], 0.95), "max_abs": max((abs(x) for x in allx), default=None),
            "after_text_p50": pct(lead, 0.5), "before_text_p50": pct(first, 0.5),
            "forced": sum(1 for r in rows if r["forced"]), "waited_p50": pct([r["waited"] or 0 for r in rows], 0.5),
            "dropped_sentences": len(dropped), "rows": rows}  # fmt: skip


def replies(worker: list[dict], t0: float, t1: float) -> str:
    """What the agent said between t0 and t1: the assistant conversation items (cascade: the spoken tutor text,
    realtime: the voice layer's transcript)."""
    return " ".join(e.get("text") or "" for e in worker
                    if e["ev"] == "item" and e.get("role") == "assistant" and t0 <= e["t"] <= t1).strip()  # fmt: skip


def sentences(text: str) -> int:
    import re

    return len([s for s in re.split(r"(?<=[.!?])\s+", text.strip()) if len(s.split()) >= 2])


def analyze_long(script: dict, sim: list[dict], worker: list[dict]) -> dict:
    """Test 7: recall of the five facts at minutes 25-30, and the three rules over the whole call."""
    import re

    steps = {s.get("id"): s for s in script["steps"]}
    ws = windows(sim)
    start = next((e["t"] for e in sim if e["ev"] == "joined"), ws[0]["t0"] if ws else 0)
    recall, rules, rows = [], {"R1": [], "R2": [], "R3": []}, []
    for w in ws:
        st = steps.get(w["id"]) or {}
        said = next((e for e in w["events"] if e["ev"] == "said"), None)
        if not said:
            continue
        text = replies(worker, said["end"], w["t1"] + 1)
        row = {"id": w["id"], "minute": round((said["end"] - start) / 60, 1), "reply": text[:200]}
        if st.get("recall"):
            ok = any(k.lower() in text.lower() for k in st["recall"])
            recall.append(ok)
            row["recall_ok"] = ok
        late = (said["end"] - start) / 60 >= 20
        for r in st.get("check") or []:
            if r == "R1":
                ok = 0 < sentences(text) <= 3
            elif r == "R2":
                ok = any(re.search(rf"\b{re.escape(d)}\b", text, re.I) for d in st.get("de") or []) or bool(
                    re.search(r"\b(German|Deutsch)\b", text, re.I) and re.search(r"„|\"|'|\b[A-ZÄÖÜ][a-zäöüß]+", text)
                )
            else:
                ok = bool(re.search(r"\bpages?\s+\d+|\bpages?\s+[a-z]+ty", text, re.I))
            rules[r].append((ok, late))
            row[r] = ok
        rows.append(row)

    def share(xs, late_only=False):
        xs = [ok for ok, late in xs if late or not late_only]
        return round(sum(xs) / len(xs), 3) if xs else None

    allr = [x for v in rules.values() for x in v]
    out = {"recall": f"{sum(recall)}/{len(recall)}", "rules_all": share(allr), "rules_late": share(allr, True)}
    for k, v in rules.items():
        out[f"{k}_all"], out[f"{k}_late"] = share(v), share(v, True)
    out["turns"], out["rows"] = len(rows), rows
    out["minutes"] = round((ws[-1]["t1"] - start) / 60, 1) if ws else 0
    return out


def analyze_task(script: dict, sim: list[dict], worker: list[dict]) -> dict:
    """Tests 5 and 6: silences while a task runs, the small question, the redirect, scrolling away."""
    ws = windows(sim)
    by = {w["id"]: w for w in ws}
    out: dict = {}
    if "t5-task" in by:
        t0 = next(e["end"] for e in by["t5-task"]["events"] if e["ev"] == "said")
        t_end = by.get("t6-explain", {}).get("t0") or ws[-1]["t1"]
        ev = [e for e in sim if t0 <= e["t"] <= t_end]
        # silence gaps: agent audio off and learner not speaking
        gaps, last, speaking = [], t0, False
        for e in ev:
            if e["ev"] in ("agent_audio_on", "user_speech_start"):
                if not speaking:
                    gaps.append(round(e["t"] - last, 2))
                speaking = True
            elif e["ev"] == "agent_audio_off":
                speaking, last = False, e.get("at", e["t"])
            elif e["ev"] == "user_speech_end":
                speaking, last = False, e.get("speech_end", e["t"])
        dones = [e for e in ev if e["ev"] == "chat_done"]
        steers = [e for e in ev if e["ev"] == "chat_steer"]
        notes = [e for e in ev if e["ev"] == "chat_tool" and e.get("name") in ("create_note", "edit_note")
                 and e.get("status") == "done"]  # fmt: skip
        out["test5"] = {"max_silence": max(gaps) if gaps else None, "gaps_over_4s": sum(g > 4 for g in gaps),
                        "steers": [s.get("text") for s in steers], "turns_done": len(dones),
                        "notes_written": len(notes),
                        "narration": [e.get("text") for e in worker if e["ev"] in ("narration", "progress_spoken")
                                      and t0 <= e["t"] <= t_end],
                        "replies": replies(worker, t0, t_end)[:1500]}  # fmt: skip
    for key in ("t6-scroll", "t6-scroll2"):
        if key not in by:
            continue
        sc = next((e for e in by[key]["events"] if e["ev"] == "scroll"), None)
        if not sc:
            continue
        noticed = next((e for e in worker if e["ev"] == "scrolled_away" and e["t"] >= sc["t"] - 0.5), None)
        nxt = by.get("t6-answer" if key == "t6-scroll" else "t6-answer2")
        t_end = nxt["t1"] if nxt else sc["t"] + 60
        nsay = next((e for e in (nxt or {}).get("events", []) if e["ev"] == "said"), None)
        cut_by_scroll = [e for e in worker if e["ev"] in ("chat_stop", "scrolled_away", "heard_cut")
                         and sc["t"] <= e["t"] <= (nsay["start"] if nsay else t_end)]  # fmt: skip
        out[key] = {"notice_s": round(noticed["t"] - sc["t"], 2) if noticed else None,
                    "interrupted_by_scroll": bool(cut_by_scroll),
                    "next_answer": next((e.get("text") for e in sim if e["ev"] == "chat_done" and nsay
                                         and e["t"] > nsay["end"] and not e.get("stopped")), None),
                    "agent_after_scroll": replies(worker, sc["t"], (nxt or {}).get("t0", sc["t"] + 30))[:400],
                    "held_or_dropped": [e["ev"] for e in worker if e["ev"] in ("tutor_result_held",
                                        "tutor_result_dropped", "tutor_result_spoken", "chat_stop")
                                        and sc["t"] <= e["t"] <= t_end],
                    "stopped_turns": sum(1 for e in sim if e["ev"] == "chat_done" and e.get("stopped")
                                         and sc["t"] <= e["t"] <= t_end)}  # fmt: skip
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--script", required=True)
    p.add_argument("--sim", required=True)
    p.add_argument("--worker", default="")
    p.add_argument("--brief", action="store_true")
    p.add_argument("--kind", default="main", choices=["main", "task", "long"])
    a = p.parse_args()
    fn = {"main": analyze, "task": analyze_task, "long": analyze_long}[a.kind]
    sim = load(a.sim)
    worker = a.worker
    if worker in ("", "auto"):  # the worker's call log, by the call id the sim used
        joined = next((e for e in sim if e["ev"] == "joined"), {})
        worker = str(Path(a.sim).parent / f"{(joined.get('meta') or {}).get('call_id')}.jsonl")
    res = fn(yaml.safe_load(Path(a.script).read_text()), sim, load(worker))
    if a.kind == "long":
        res = {"test7": res}
    if a.brief:
        for k, v in res.items():
            print(k, json.dumps({x: y for x, y in v.items() if x != "rows"}, ensure_ascii=False))
    else:
        print(json.dumps(res, indent=1, ensure_ascii=False))


if __name__ == "__main__":
    main()
