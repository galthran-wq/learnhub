"""The learnhub server for eval runs: the normal app plus a trace hook on the tutor's agent.

    uv run --frozen python -m evals.serve --port 8960 --trace-dir <dir>

Settings come from the environment exactly as for the real server (LEARNHUB_*, OPENROUTER_API_KEY). The hook wraps
`Tutor.agent.run_stream_events`, passes every event through unchanged, and writes one JSON file per turn to
`<trace-dir>/<chat_id>__<turn_id>.json`: the user prompt with its context, the instructions, every tool call with
its args and result, the time of the first text, the final message list and the usage.

Not shipped in the image (the Dockerfile copies `learnhub/` only).
"""

from __future__ import annotations

import argparse
import contextlib
import json
import time
from pathlib import Path

RESULT_CHARS = 6000


def _jsonable(v):
    try:
        return json.loads(json.dumps(v, default=str))
    except (TypeError, ValueError):
        return str(v)


def _content(part) -> object:
    c = getattr(part, "content", None)
    if c is None and hasattr(part, "model_response"):
        c = part.model_response()
    c = _jsonable(c)
    s = c if isinstance(c, str) else json.dumps(c, ensure_ascii=False)
    return s if len(s) <= RESULT_CHARS else s[:RESULT_CHARS] + f"… [{len(s) - RESULT_CHARS} more chars]"


def install(trace_dir: Path) -> None:
    from pydantic_ai import AgentRunResultEvent
    from pydantic_ai.messages import (
        FunctionToolCallEvent,
        FunctionToolResultEvent,
        ModelMessagesTypeAdapter,
        PartStartEvent,
        TextPart,
        ThinkingPart,
    )

    from learnhub.tutor import harness

    trace_dir.mkdir(parents=True, exist_ok=True)

    def record(ev, rec: dict, calls: dict, t: float) -> None:
        if isinstance(ev, PartStartEvent):
            if isinstance(ev.part, TextPart):
                rec.setdefault("t_first_text", t)
                rec["events"].append({"t": t, "type": "text_start"})
            elif isinstance(ev.part, ThinkingPart):
                rec.setdefault("t_first_thinking", t)
        elif isinstance(ev, FunctionToolCallEvent):
            p = ev.part
            args = p.args
            if isinstance(args, str):
                with contextlib.suppress(ValueError):
                    args = json.loads(args)
            c = {"t": t, "type": "tool", "name": p.tool_name, "args": _jsonable(args), "id": p.tool_call_id}
            calls[p.tool_call_id] = c
            rec["events"].append(c)
        elif isinstance(ev, FunctionToolResultEvent):
            r = ev.part
            c = calls.get(getattr(ev, "tool_call_id", None) or getattr(r, "tool_call_id", ""))
            if c is not None:
                c["t_done"] = t
                c["result"] = _content(r)
                c["retry"] = type(r).__name__ == "RetryPromptPart"
        elif isinstance(ev, AgentRunResultEvent):
            res = ev.result
            u = res.usage
            rec["usage"] = {
                "requests": u.requests,
                "input_tokens": u.input_tokens,
                "output_tokens": u.output_tokens,
                "cache_read_tokens": u.cache_read_tokens,
            }
            with contextlib.suppress(Exception):
                rec["messages"] = json.loads(ModelMessagesTypeAdapter.dump_json(res.all_messages()))

    async def passthrough(events, rec: dict, t0: float):
        calls: dict[str, dict] = {}
        async for ev in events:
            try:
                record(ev, rec, calls, round(time.monotonic() - t0, 3))
            except Exception as e:  # tracing must never break a turn
                rec.setdefault("trace_errors", []).append(f"{type(e).__name__}: {e}")
            yield ev

    orig_init = harness.Tutor.__init__

    def init(self, state):
        orig_init(self, state)
        orig = self.agent.run_stream_events
        tutor = self

        @contextlib.asynccontextmanager
        async def traced(prompt, **kw):
            deps = kw.get("deps")
            t0 = time.monotonic()
            chat_id = getattr(getattr(deps, "chat", None), "id", "chat")
            turn_id = getattr(deps, "turn_id", "turn")
            rec = {
                "chat": chat_id,
                "turn": turn_id,
                "started": time.time(),
                "model": tutor.s.tutor_model,
                "prompt": prompt if isinstance(prompt, str) else str(prompt),
                "instructions": kw.get("instructions"),
                "skill": getattr(deps, "skill", None),
                "events": [],
            }
            try:
                async with orig(prompt, **kw) as events:
                    yield passthrough(events, rec, t0)
            finally:
                rec["elapsed"] = round(time.monotonic() - t0, 3)
                rec["skill_after"] = getattr(deps, "skill", None)
                rec["walkthrough"] = getattr(deps, "walkthrough", None)
                rec["suggestions"] = getattr(deps, "suggestions", None)
                (trace_dir / f"{chat_id}__{turn_id}.json").write_text(json.dumps(rec, ensure_ascii=False, indent=1))

        self.agent.run_stream_events = traced

    harness.Tutor.__init__ = init


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8960)
    ap.add_argument("--trace-dir", type=Path, required=True)
    a = ap.parse_args()
    install(a.trace_dir)
    # the skills as they are now: editing learnhub/tutor/skills during a run must not change the run
    import shutil

    from learnhub.tutor import skills

    snap = a.trace_dir.parent / "skills-snapshot"
    shutil.rmtree(snap, ignore_errors=True)
    shutil.copytree(skills.BUILTIN, snap)
    skills.BUILTIN = snap
    import uvicorn

    from learnhub.main import create_app

    uvicorn.run(create_app(), host="127.0.0.1", port=a.port, log_level="warning")


if __name__ == "__main__":
    main()
