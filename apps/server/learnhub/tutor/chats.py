"""Chats: `chats/<id>.jsonl` in the workspace, one JSON object per line (spec 02 §Thread, contract 11).

Line 1 is the header `{type: "chat", v: 1, id, title, titled?, source?, model?, created}` (`model`: the OpenRouter id
the chat runs on, see models.py; `titled`: the memory model wrote the title after the first exchange). Then, in order:
- `{type: "message", id, role: "user", turn_id, text, quotes?, source?, device?, view_state?, walkthrough?, to?,
   steer?, at}`
  (`walkthrough`: a step control press, "next" | "prev" | "exit", shown as a divider; `to`: the walkthrough state
  it led to)
  (`steer: true`: sent while the turn `turn_id` was running and read by it mid-run, see steering.py; that turn's
  assistant text is then split into one assistant message before and one after each steer, all with its turn_id)
- `{type: "message", id, role: "assistant", turn_id, text, tools?: [{name, args, status, summary?}],
   skill?, walkthrough?: {active, step, total, title?}, suggestions?, stopped?, error?, model?, cost?, at}`
- `{type: "summary", kind?: "manual"|"auto", upto, text, tokens_before?, tokens_after?, instructions?, model?, cost?,
   at}`: the messages up to `upto` compacted for the model (compact.py; the messages stay in the file). The model gets
  the latest summary and the messages after it. Without `kind` (written before 2026-12-05 by the memory
  consolidation) it covered the whole chat and went in only for chats over the history cap.
- `{type: "memory", upto, at}`: the memory was consolidated from the messages up to here

The server is the only writer; files are rewritten whole inside the AI turn's commit.
"""

from __future__ import annotations

import json
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime

from ..util import now_iso

COMPACTION_KEYS = ("kind", "upto", "text", "tokens_before", "tokens_after", "instructions", "at")  # public fields
CHAT_ID_RE = r"^c[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$"


def new_id() -> str:
    return datetime.now(UTC).strftime("c%Y%m%d-%H%M%S-") + secrets.token_hex(2)


def new_msg_id(prefix: str = "m") -> str:
    return f"{prefix}_{secrets.token_hex(6)}"


def chat_path(chat_id: str) -> str:
    return f"chats/{chat_id}.jsonl"


@dataclass
class Chat:
    id: str
    title: str
    source: str | None = None
    model: str | None = None
    titled: bool = False
    created: str = field(default_factory=now_iso)
    entries: list[dict] = field(default_factory=list)

    @property
    def messages(self) -> list[dict]:
        return [e for e in self.entries if e.get("type") == "message"]

    @property
    def updated(self) -> str:
        msgs = self.messages
        return msgs[-1].get("at", self.created) if msgs else self.created

    def header(self) -> dict:
        h = {"type": "chat", "v": 1, "id": self.id, "title": self.title, "created": self.created}
        if self.titled:
            h["titled"] = True
        if self.source:
            h["source"] = self.source
        if self.model:
            h["model"] = self.model
        return h

    def dumps(self) -> bytes:
        lines = [self.header(), *self.entries]
        return "".join(json.dumps(x, ensure_ascii=False) + "\n" for x in lines).encode()

    def summary(self) -> dict:
        out = {"id": self.id, "title": self.title, "updated": self.updated}
        if self.source:
            out["source"] = self.source
        if self.model:
            out["model"] = self.model
        return out

    def public(self) -> dict:
        msgs = [{k: v for k, v in m.items() if k != "type"} for m in self.messages]
        out = {"id": self.id, "title": self.title, "created": self.created, "messages": msgs}
        summaries = [e for e in self.entries if e.get("type") == "summary" and e.get("kind")]
        comps = [{k: e[k] for k in COMPACTION_KEYS if k in e} for e in summaries]
        if comps:
            out["compactions"] = comps  # the dividers "Context compacted · ~N tokens → M" (compact.py)
        if self.source:
            out["source"] = self.source
        if self.model:
            out["model"] = self.model
        return out

    def latest(self, kind: str) -> dict | None:
        return next((e for e in reversed(self.entries) if e.get("type") == kind), None)

    def active_skill(self) -> str | None:
        """The skill the last assistant message was in (a walkthrough stays active until it ends)."""
        for m in reversed(self.messages):
            if m.get("role") == "assistant":
                wt = m.get("walkthrough")
                if (wt is not None and not wt.get("active", True)) or m.get("skill_once"):
                    return None
                return m.get("skill")
        return None


def parse(chat_id: str, data: bytes) -> Chat:
    lines = [json.loads(x) for x in data.decode("utf-8", "replace").splitlines() if x.strip()]
    head = lines[0] if lines and lines[0].get("type") == "chat" else {}
    body = lines[1:] if head else lines
    return Chat(
        id=chat_id,
        title=head.get("title") or "Chat",
        source=head.get("source"),
        model=head.get("model") if isinstance(head.get("model"), str) else None,
        titled=head.get("titled") is True,
        created=head.get("created") or now_iso(),
        entries=[x for x in body if isinstance(x, dict)],
    )


def load(ws, chat_id: str) -> Chat | None:
    got = ws.read(chat_path(chat_id))
    if got is None:
        return None
    try:
        return parse(chat_id, got[0])
    except (ValueError, IndexError):
        return None


def list_chats(ws) -> list[dict]:
    """The chats with at least one message, latest first (an empty one, e.g. made for a voice call nobody spoke in,
    is not listed)."""
    d = ws.root / "chats"
    out = []
    if d.is_dir():
        for f in d.glob("*.jsonl"):
            c = load(ws, f.stem)
            if c is not None and c.messages:
                out.append(c.summary())
    out.sort(key=lambda c: c["updated"], reverse=True)
    return out


def title_from(text: str, limit: int = 60) -> str:
    t = " ".join(text.split())
    if len(t) <= limit:
        return t or "Chat"
    cut = t[:limit].rsplit(" ", 1)[0]
    return (cut or t[:limit]) + "…"
