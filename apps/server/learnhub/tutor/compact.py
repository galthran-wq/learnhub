"""Context compaction (contract 11 §Compaction): the older part of a chat becomes one summary for the model.

One mechanism for both ways it happens:
- **manual**: the learner types `/compact [instructions]` (WebSocket `chat_compact {chat_id, instructions?}`); the
  whole conversation so far is summarized, steered by the instructions;
- **auto**: after a turn, when more than `tutor_history_messages` messages follow the last summary, everything but
  the latest half of them is summarized.

The memory model writes the summary from the previous summary plus the messages since it. It is stored as a chat
entry `{type: "summary", kind: "manual"|"auto", upto, text, tokens_before, tokens_after, instructions?, model,
cost?, at}`; nothing is deleted. From then on the model gets the summary and the messages after `upto` (see
`window`). Every summary run is a ledger line `kind: "compact"`.

A manual compaction asked for while a turn is running waits for that turn to end (the reply says `queued`); the
progress is broadcast as `chat_compact {chat_id, status: queued|running|done|error, compaction?, message?}`.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging

from pydantic_ai import Agent

from ..util import now_iso
from ..workspace import Conflict
from . import chats as chatmod
from .ledger import CostCapReached, run_cost
from .prompts import COMPACT
from .providers import split as split_provider
from .tools import fence

log = logging.getLogger("learnhub.tutor")

MSG_CHARS = 4000  # each message in the transcript the summary model reads, clipped
TRANSCRIPT_CHARS = 160_000  # the whole transcript (the latest part kept)
TOOL_LINES = 12  # tool calls listed per assistant message


class NothingToCompact(Exception):
    pass


def replayable(m: dict) -> bool:
    return bool(m.get("text") or m.get("tools"))


def window(chat: chatmod.Chat, cap: int, exclude: str | None = None) -> tuple[dict | None, list[dict]]:
    """What the model gets of the chat: the latest summary (or None) and the messages after it, at most `cap` of
    them (a safety net: auto-compaction keeps the tail below that). Summaries written before compaction existed
    (no `kind`) keep their old meaning: the summary goes in only when the chat is longer than `cap`, followed by
    the last `cap` messages."""
    msgs = chat.messages
    summ = chat.latest("summary")
    if summ is not None and summ.get("kind"):
        ids = [m.get("id") for m in msgs]
        if summ.get("upto") in ids:
            msgs = msgs[ids.index(summ["upto"]) + 1 :]
        else:
            summ = None
    tail = [m for m in msgs if m.get("id") != exclude and replayable(m)]
    if summ is not None and not summ.get("kind") and len(tail) <= cap:
        summ = None
    return summ, tail[-cap:]


def since_summary(chat: chatmod.Chat) -> tuple[dict | None, int]:
    """The latest summary (of any kind) and the index of the first message after it."""
    prev = chat.latest("summary")
    ids = [m.get("id") for m in chat.messages]
    if prev is None or prev.get("upto") not in ids:
        return None, 0
    return prev, ids.index(prev["upto"]) + 1


def since_summary_has(chat: chatmod.Chat) -> bool:
    """Whether any message follows the latest summary (something to compact)."""
    _, start = since_summary(chat)
    return any(replayable(m) for m in chat.messages[start:])


def estimate_tokens(text: str) -> int:
    return (len(text) + 3) // 4


def history_tokens(history) -> int:
    """A rough token count of replayed model messages (about 4 characters a token)."""
    n = 0
    for m in history:
        for p in getattr(m, "parts", []):
            c = getattr(p, "content", None)
            if isinstance(c, str):
                n += len(c)
            args = getattr(p, "args", None)
            if args is not None:
                n += len(str(args))
    return (n + 3) // 4


def last_context(chat: chatmod.Chat) -> int | None:
    """The input tokens of the latest turn's first model request (system prompt, tools and history), if known."""
    for m in reversed(chat.messages):
        if m.get("role") == "assistant" and isinstance(m.get("context"), int):
            return m["context"]
    return None


def transcript(msgs: list[dict]) -> str:
    """The messages as plain text for the summary model: who said what, quotes, tool calls as one line each, step
    presses and walkthrough state."""
    out = []
    for m in msgs:
        if m.get("role") == "user":
            head = "LEARNER"
            if m.get("walkthrough"):
                to = m.get("to") or {}
                head += f" [pressed {m['walkthrough']}" + (f" → step {to['step']}" if to.get("active") else "") + "]"
            if m.get("steer"):
                head += " (while the tutor was answering)"
            body = _clip(m.get("text") or "", MSG_CHARS)
            for q in m.get("quotes") or []:
                body += f"\n> {_clip(q.get('quote', ''), 400)} ({q.get('source', '?')} p.{q.get('page', '?')})"
            out.append(f"{head} ({m.get('at', '')[:16]}): {body}")
        else:
            head = "TUTOR"
            wt = m.get("walkthrough")
            if wt:
                head += (f" [walkthrough step {wt.get('step')}/{wt.get('total')}"
                         + (f" '{wt['title']}'" if wt.get("title") else "")
                         + ("" if wt.get("active", True) else ", ended") + "]")  # fmt: skip
            if m.get("skill"):
                head += f" [mode: {m['skill']}]"
            body = _clip(m.get("text") or "", MSG_CHARS)
            if m.get("stopped"):
                body += " [stopped by the learner]"
            tools = [t for t in m.get("tools") or [] if isinstance(t, dict) and t.get("name")]
            lines = []
            for t in tools[-TOOL_LINES:]:
                args = ", ".join(f"{k}={_clip(str(v), 80)}" for k, v in (t.get("args") or {}).items())
                line = f"  - {t['name']}({args}) → {t.get('status', '?')}"
                if t.get("summary"):
                    line += f": {_clip(str(t['summary']), 160)}"
                for k, v in (t.get("ref") or {}).items():
                    line += f", {k} {v}"
                lines.append(line)
            if len(tools) > TOOL_LINES:
                lines.insert(0, f"  - ({len(tools) - TOOL_LINES} earlier calls)")
            out.append(f"{head}: {body}" + ("\nTools:\n" + "\n".join(lines) if lines else ""))
    text = "\n\n".join(out)
    return text if len(text) <= TRANSCRIPT_CHARS else "…" + text[-TRANSCRIPT_CHARS:]


def public(entry: dict) -> dict:
    """A compaction as clients see it (`compactions` in the chat): the divider and its expandable summary."""
    return {k: entry[k] for k in chatmod.COMPACTION_KEYS if k in entry}


async def compact(tutor, ws, chat_id: str, *, kind: str = "manual", instructions: str | None = None,
                  keep: int = 0) -> dict:  # fmt: skip
    """Summarize the chat up to all but its last `keep` messages (the kept tail starts with a learner message),
    store the summary entry and return it. Raises NothingToCompact, CostCapReached, LookupError (no such chat) or
    the model's error."""
    lock = tutor.compact_locks.setdefault((ws.project, chat_id), asyncio.Lock())
    async with lock:
        chat = chatmod.load(ws, chat_id)
        if chat is None:
            raise LookupError("no such chat")
        prev, start = since_summary(chat)
        msgs = chat.messages
        end = len(msgs)
        if keep > 0:
            end = max(start, len(msgs) - keep)
            while end < len(msgs) and msgs[end].get("role") != "user":
                end += 1
        fold = [m for m in msgs[start:end] if replayable(m)]
        if not fold:
            raise NothingToCompact("Nothing new to compact since the last summary.")
        tutor.ledger.check()
        before_hist = tutor._history(chat, ws=ws)  # with the page text it replays (harness _page_replays)
        model_id = tutor.s.tutor_memory_model
        parts = []
        if prev is not None:
            earlier = fence(prev.get("text", ""), kind="summary")
            parts.append("Summary of the conversation before this part:\n" + earlier)
        parts.append("The conversation" + (" since then" if prev is not None else "") + ":\n"
                     + fence(transcript(fold), kind="chat"))  # fmt: skip
        if instructions:
            parts.append(f"The learner's instructions for this summary: {instructions}")
        settings: dict = {"max_tokens": 4000}
        on_openrouter = split_provider(model_id)[0] is None and "openrouter.ai" in tutor.s.tutor_base_url
        if tutor.memory_model_override is None and on_openrouter:
            settings.update({"openrouter_usage": {"include": True}, "openrouter_reasoning": {"enabled": False}})
        res = await Agent(instructions=COMPACT, name="compact").run(
            "\n\n".join(parts), model=tutor.model(model_id, memory=True), model_settings=settings
        )
        cost, how = 0.0, "estimate"
        with contextlib.suppress(Exception):
            cost, how = run_cost(res.all_messages(), res.usage, *tutor.models.prices(model_id))
        tutor.ledger.add({"project": ws.project, "chat": chat_id, "kind": "compact", "model": model_id,
                          "requests": res.usage.requests, "input_tokens": res.usage.input_tokens,
                          "output_tokens": res.usage.output_tokens, "cache_read_tokens": res.usage.cache_read_tokens,
                          "cost": cost, "cost_source": how, "compact": kind})  # fmt: skip
        text = (res.output if isinstance(res.output, str) else "").strip()
        if not text:
            raise RuntimeError("the summary model returned nothing")
        entry = {"type": "summary", "kind": kind, "upto": msgs[end - 1]["id"], "text": text}
        if instructions:
            entry["instructions"] = instructions
        # "~N tokens → M": the context the next turn carries, before and after; the last turn's real input tokens
        # when known (system prompt and tools included), shifted by the estimated change in the history
        est_before = history_tokens(before_hist)
        after_chat = chatmod.Chat(id=chat.id, title=chat.title, entries=[*chat.entries, entry])
        est_after = history_tokens(tutor._history(after_chat, ws=ws))
        real = last_context(chat)
        before = real if real and real > est_before else est_before
        entry["tokens_before"] = before
        entry["tokens_after"] = max(est_after, before - est_before + est_after)
        entry.update({"model": model_id, "cost": cost, "at": now_iso()})
        for _ in range(3):  # a turn may write the file meanwhile: append to the latest version
            got = ws.read(chatmod.chat_path(chat_id))
            if got is None:
                raise LookupError("no such chat")
            fresh = chatmod.parse(chat_id, got[0])
            fresh.entries.append(entry)
            try:
                async with ws.ai_turn(f"compact chat {fresh.title}") as turn:
                    await turn.put(chatmod.chat_path(chat_id), fresh.dumps(), if_match=got[1])
            except Conflict:  # written meanwhile: append on top of that
                continue
            return entry
        raise RuntimeError("the chat kept changing; try again")


def needs_auto(chat: chatmod.Chat, cap: int) -> bool:
    _, start = since_summary(chat)
    return cap > 0 and sum(1 for m in chat.messages[start:] if replayable(m)) > cap


async def auto_compact(tutor, ws, chat_id: str) -> dict | None:
    """After a turn: compact all but the latest half of the messages when more than the cap follow the summary."""
    cap = tutor.s.tutor_history_messages
    chat = chatmod.load(ws, chat_id)
    if chat is None or not tutor.configured or not needs_auto(chat, cap):
        return None
    try:
        entry = await compact(tutor, ws, chat_id, kind="auto", keep=max(2, cap // 2))
    except (NothingToCompact, CostCapReached, LookupError):
        return None
    except Exception:
        log.exception("auto compaction failed")
        return None
    await tutor.emit(ws.project, "chat_compact", {"chat_id": chat_id, "status": "done", "compaction": public(entry)})
    return entry


def _clip(s: str, n: int) -> str:
    return s if len(s) <= n else s[: n - 1] + "…"
