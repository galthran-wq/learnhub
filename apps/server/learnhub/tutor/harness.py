"""The tutor harness (decision 0007): a pydantic-ai agent, streamed over the project WebSocket (contract 11).

Client -> server: `chat_send {chat_id?, text, quotes, source?, notebook?: {path}, device, walkthrough?, model?,
msg_id?}` -> `{chat_id, turn_id, steer?}`, `chat_stop {chat_id, turn_id}`. Server -> clients (broadcast):
`chat_delta`, `chat_tool`, `chat_steer`, `chat_done`, `chat_error`, all with `{chat_id, turn_id}`.

Turns are detached from connections (spec 11 §Reconnecting): a socket closing never cancels one (only `chat_stop`,
a voice barge-in or an error end it). Each running turn keeps its events so far (`chat_delta`, `chat_tool`,
`chat_steer`, `chat_user`, numbered by `seq`), and `chat_sync {chat_id, turn_id?, since?}` replays them to a client
that (re)connects: `{chat_id, running: {turn_id, seq, events} | null}`.

A `chat_send` while the chat's turn is running steers it (steering.py): the message is read at the model's next
request, broadcast as `chat_steer`, and stored between the assistant text before and after it.

A turn: the user message and the assistant message are written to `chats/<id>.jsonl` inside `Workspace.ai_turn`, so
the turn, and everything its tools changed, is one `ai: …` commit. Costs go to the ledger; caps are checked before
each turn. After a chat has been idle for `memory_idle_seconds`, the memory (memory.py) is consolidated from it, see
`consolidate`. Long chats are compacted into a summary for the model (compact.py: after a turn, or `/compact` as
`chat_compact {chat_id, instructions?}`). Turns about a book carry its guide and study plan, and start the intake
when nothing records the learner's goals for it (decision 0024).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime

from pydantic_ai import Agent, AgentRunResultEvent, SkipModelRequest
from pydantic_ai.capabilities import AbstractCapability, ProcessHistory
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    PartDeltaEvent,
    PartStartEvent,
    TextPart,
    TextPartDelta,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.usage import UsageLimits

from .. import sources as srcmod
from ..hub import Conn, ToolError
from ..util import now_iso
from ..workspace import Conflict
from . import chats as chatmod
from . import compact as compactmod
from . import guide as guidemod
from . import memory as memmod
from . import nbcommon
from . import plan as planmod
from .ledger import CostCapReached, Ledger, responses_usage, run_cost
from .links import check_link_quotes, link_named, link_pages, named_index
from .models import Models
from .nbtools import NOTEBOOK_TOOLS
from .pdf import Pdfs, figure_hint
from .prompts import DESCRIBE_PAGE, SYSTEM, TITLE, VOICE
from .providers import PROVIDERS, provider_settings
from .providers import api_key as provider_key
from .providers import base_url as provider_base_url
from .providers import split as split_provider
from .quotes import display_text
from .sandbox import Sandbox
from .skills import load_skills, route_skill, slash_command
from .steering import Steering, steer_processor
from .studytools import STUDY_TOOLS
from .tools import TOOLS, Deps, fence

log = logging.getLogger("learnhub.tutor")
NOT_CONFIGURED = "Tutor not configured: add OPENROUTER_API_KEY"
PAGE_TEXT_CAP = 6000
ON_SCREEN_CAP = 3000
ANN_LIST_MAX = 12
ANN_QUOTE_CHARS = 120
ANN_COMMENT_CHARS = 300
HISTORY_TOOLS_MAX = 12  # tool calls replayed per earlier assistant message (the latest ones)
HISTORY_ARG_CHARS = 120  # each string argument of a replayed call, clipped
# page text read in earlier turns is replayed in full, newest first, up to this many characters (~30k tokens):
# follow-ups don't read the same pages again (prompt caching keeps the repeated prefix cheap)
HISTORY_PAGES_CHARS = 120_000
OMITTED_RESULTS = {"read_pages", "search", "read_file", "outline", "map_read", "list_files", "collection_find"}


class NotConfigured(Exception):
    pass


@dataclass
class RecordResponses(AbstractCapability[Deps]):
    """Keeps every model response of a turn in `deps.responses` as it arrives, so a turn that ends without a result
    (an error, a timeout, a stop) still has its usage and cost for the ledger."""

    async def after_model_request(self, ctx, *, request_context, response):
        if ctx.deps is not None:
            d = ctx.deps
            d.responses.append(response)
            d.resp_tools_at = len(d.tools)
            d.resp_taken = len(d.steering.taken) if d.steering is not None else 0
        return response

    @classmethod
    def get_serialization_name(cls) -> str | None:
        return None


@dataclass
class EndAfterReplies(AbstractCapability[Deps]):
    """`suggest_replies` is the answer's last word: once the model has written text and then called it, the turn ends
    there instead of asking the model again. Some models wrote their whole answer a second time after it (UI audit,
    2026-12-05). The turn goes on when a call in that response failed, when the learner's steer is waiting, or when
    nothing was written yet (replies offered before the answer)."""

    async def before_model_request(self, ctx, request_context):
        d = ctx.deps
        if d is not None and should_end(d):
            d.ended = True
            raise SkipModelRequest(ModelResponse(parts=[TextPart(content=END_TEXT)]))
        return request_context

    @classmethod
    def get_serialization_name(cls) -> str | None:
        return None


END_TEXT = " "  # the skipped request's stand-in answer (pydantic-ai refuses an empty one); never shown


def should_end(d: Deps) -> bool:
    calls = d.tools[d.resp_tools_at :]
    if not any(c.get("name") == "suggest_replies" for c in calls):
        return False
    if any(c.get("status") != "done" for c in calls):
        return False
    st = d.steering
    if st is not None and (st.inbox or len(st.taken) != d.resp_taken):
        return False
    return bool(d.text_offset and d.text_offset() > 0)


@dataclass
class Running:
    turn_id: str
    task: asyncio.Task
    steering: Steering
    spoken: str | None = None  # voice: the part of the answer actually played when the learner cut in (chat_stop)
    saving: bool = False  # the turn is being written and committed: too late to cancel it
    seq: int = 0  # the number of the turn's latest event
    events: list = field(default_factory=list)  # [{type, payload}] the turn's events so far, for chat_sync replays


class Tutor:
    def __init__(self, state):
        self.st = state
        self.s = state.s
        self.ledger = Ledger(self.s.data_dir / "costs.jsonl", self.s.cost_cap_daily_usd, self.s.cost_cap_monthly_usd)
        self.pdfs = Pdfs(state)
        self.sandbox = Sandbox(self.s)
        self.models = Models(self.s)
        self.guides = guidemod.Guides(self)
        self.agent: Agent[Deps, str] = Agent(
            deps_type=Deps,
            tools=TOOLS + STUDY_TOOLS + NOTEBOOK_TOOLS,
            name="tutor",
            capabilities=[ProcessHistory(steer_processor), RecordResponses(), EndAfterReplies()],
        )
        self.model_override = None  # tests: a pydantic-ai TestModel / FunctionModel
        self.model_overrides: dict[str, object] = {}  # tests: per model id
        self.memory_model_override = None
        self.running: dict[tuple[str, str], Running] = {}
        self.idle: dict[tuple[str, str], asyncio.TimerHandle | asyncio.Task] = {}
        self.named_refs: dict[tuple, dict] = {}  # figure, table and chapter references per source (links.py)
        # a turn (and the chat_send that starts or steers it) outlives the socket it came on
        state.hub.on("chat_send", self.on_chat_send, detached=True)
        state.hub.on("chat_stop", self.on_chat_stop, detached=True)
        state.hub.on("chat_sync", self.on_chat_sync)
        state.hub.on("chat_compact", self.on_chat_compact)
        self.compact_locks: dict[tuple[str, str], asyncio.Lock] = {}  # compact.py: one compaction per chat at a time

    # ---------------------------------------------------------------------------------------------- config
    @property
    def configured(self) -> bool:
        return (
            self.model_override is not None
            or bool(self.model_overrides)
            or bool((self.s.openrouter_api_key or "").strip())
            or any(provider_key(self.s, p) for p in PROVIDERS.values())
        )

    def model(self, name: str | None = None, memory: bool = False):
        if memory and self.memory_model_override is not None:
            return self.memory_model_override
        if name in self.model_overrides:
            return self.model_overrides[name]
        if self.model_override is not None:
            return self.model_override
        name = name or self.s.tutor_model
        provider, bare = split_provider(name)
        if provider is not None:  # `venice:<id>` and the like (providers.py): an OpenAI-compatible endpoint
            from pydantic_ai.providers.openai import OpenAIProvider

            from .venice import VeniceChatModel

            pkey = provider_key(self.s, provider)
            if not pkey:
                raise NotConfigured(f"{provider.label} not configured: add {provider.env}")
            # a one-hour cache breakpoint on the system prompt (venice.py)
            return VeniceChatModel(
                bare, provider=OpenAIProvider(base_url=provider_base_url(self.s, provider), api_key=pkey)
            )
        key = (self.s.openrouter_api_key or "").strip()
        if not key:
            raise NotConfigured(NOT_CONFIGURED)
        if "openrouter.ai" in self.s.tutor_base_url:
            from pydantic_ai.models.openrouter import OpenRouterModel
            from pydantic_ai.providers.openrouter import OpenRouterProvider

            return OpenRouterModel(name, provider=OpenRouterProvider(api_key=key, app_title="learnhub"))
        from pydantic_ai.models.openai import OpenAIChatModel
        from pydantic_ai.providers.openai import OpenAIProvider

        return OpenAIChatModel(name, provider=OpenAIProvider(base_url=self.s.tutor_base_url, api_key=key))

    def model_settings(self, model_id: str | None = None, effort: str | None = None, cache_key: str | None = None):
        if self.model_override is None and split_provider(model_id)[0] is not None:
            return provider_settings(self.s, effort or reasoning_effort(self.s.tutor_reasoning, model_id), cache_key)
        if self.model_override is not None or "openrouter.ai" not in self.s.tutor_base_url:
            return {"max_tokens": self.s.tutor_max_tokens}
        out = {
            "max_tokens": self.s.tutor_max_tokens,
            "openrouter_usage": {"include": True},
            "openrouter_cache_instructions": True,
            "openrouter_cache_tool_definitions": True,
            "openrouter_cache_messages": True,
        }
        effort = effort or reasoning_effort(self.s.tutor_reasoning, model_id or self.s.tutor_model)
        if effort == "off":  # no reasoning at all (voice profiles: time to first word)
            out["openrouter_reasoning"] = {"enabled": False}
        elif effort:
            out["openrouter_reasoning"] = {"effort": effort}
        return out

    def skills(self, ws):
        return load_skills(ws.root)

    def sees_images(self, model_id: str | None) -> bool:
        """Whether a model takes image input (OpenRouter's input_modalities); unknown counts as yes."""
        if model_id is None or model_id in self.model_overrides or self.model_override is not None:
            return True
        return self.models.info(model_id).get("vision") is not False

    async def describe_image(self, deps: Deps, png: bytes, page: int, fig: dict | None) -> str:
        """A page image in words, by the vision model (`tutor_vision_model`), for a tutor model without image input.
        Costs go to the ledger as `kind: vision`."""
        from pydantic_ai import BinaryContent

        self.ledger.check()
        name = self.s.tutor_vision_model
        hint = figure_hint(fig) or "no figure detected by the PDF parser"
        prompt = [
            f"Page {page}. Parser hint: {hint}\nThe learner's message: " + fence(deps.question[:1500], kind="message"),
            BinaryContent(data=png, media_type="image/png"),
        ]
        settings: dict = {"max_tokens": 3000}
        if name not in self.model_overrides and "openrouter.ai" in self.s.tutor_base_url:
            settings.update({"openrouter_usage": {"include": True}, "openrouter_reasoning": {"enabled": False}})
        res = await Agent(instructions=DESCRIBE_PAGE, name="vision").run(
            prompt, model=self.model(name), model_settings=settings
        )
        with contextlib.suppress(Exception):
            cost, how = run_cost(res.all_messages(), res.usage, *self.models.prices(name))
            self.ledger.add({"project": deps.project, "chat": deps.chat.id, "turn": deps.turn_id, "kind": "vision",
                             "model": name, "requests": res.usage.requests, "input_tokens": res.usage.input_tokens,
                             "output_tokens": res.usage.output_tokens, "images": 1, "cost": cost,
                             "cost_source": how})  # fmt: skip
        return res.output if isinstance(res.output, str) else str(res.output)

    async def status(self) -> dict:
        await self.models.refresh()
        return {
            "configured": self.configured,
            "model": self.models.default(),  # the default for new chats: the one set in Settings, else the last pick
            "default_model": self.models.fixed_default(),  # the one set in Settings (None: the last pick)
            "models": self.models.list(),
            "memory_model": self.s.tutor_memory_model,
            "costs": self.ledger.totals(),
            "balances": await self.models.balances(),  # [{provider, usd}]: Venice's, for the settings page
            "message": None if self.configured else NOT_CONFIGURED,
        }

    async def emit(self, project: str, type_: str, payload: dict) -> None:
        cur = self.running.get((project, payload.get("chat_id") or "")) if type_ in REPLAYED else None
        if cur is not None and payload.get("turn_id") == cur.turn_id:
            # numbered and kept, so a client that reconnects mid-turn gets exactly what it missed (chat_sync)
            cur.seq += 1
            payload = {**payload, "seq": cur.seq}
            cur.events.append({"type": type_, "payload": payload})
        await self.st.hub.broadcast(project, type_, payload)

    async def on_chat_sync(self, conn: Conn, p: dict) -> dict:
        """{chat_id, turn_id?, since?} -> {chat_id, running: {turn_id, seq, events} | null}: the chat's running turn
        as events (`since`: only the events after that seq, when `turn_id` is still the running turn). `null`: no
        turn is running, so a client that was following one reloads the chat file (the turn's final message)."""
        chat_id = str(p.get("chat_id") or "")
        cur = self.running.get((conn.project, chat_id))
        if cur is None:
            return {"chat_id": chat_id, "running": None}
        since = p.get("since") if p.get("turn_id") == cur.turn_id and isinstance(p.get("since"), int) else 0
        return {"chat_id": chat_id, "running": {"turn_id": cur.turn_id, "seq": cur.seq,
                                                "events": _merged(cur.events, since)}}  # fmt: skip

    # ---------------------------------------------------------------------------------------------- chats (REST)
    async def create_chat(
        self, ws, source: str | None = None, model: str | None = None, save: bool = True
    ) -> chatmod.Chat:
        """A new chat. `save=False` (the chat panel's New chat) only hands out its id: the file is written by its
        first `chat_send`, so chats nobody wrote in don't pile up."""
        title = "New chat"
        if source:
            got = ws.read(f"sources/{source}/source.json")
            if got is None:
                raise LookupError(f"no source {source!r}")
            title = f"Chat: {json.loads(got[0]).get('title') or source}"[:80]
        chat = chatmod.Chat(id=chatmod.new_id(), title=title, source=source, model=self._pick(model))
        if save:
            await ws.put(chatmod.chat_path(chat.id), chat.dumps(), if_none_match="*")
        # starting a new chat is a good moment to consolidate the idle ones
        for (project, cid), h in list(self.idle.items()):
            if project == ws.project:
                h.cancel()
                self.idle.pop((project, cid), None)
                self.st.spawn(self.consolidate(ws, cid))
        return chat

    def _pick(self, model: str | None) -> str:
        """The model for a new chat: the one asked for (and remembered as the next default) if allowed."""
        if model and self.models.resolve(model) == model:
            self.models.remember(model)
            return model
        return self.models.default()

    async def set_chat_model(self, ws, chat_id: str, model: str) -> chatmod.Chat:
        """The chat panel's model picker: the chat runs on `model` from its next turn; new chats default to it. A chat
        not saved yet (New chat, no message) only sets that default: its first chat_send carries the model."""
        if self.models.resolve(model) != model:
            raise ValueError(f"model not allowed: {model}")
        got = ws.read(chatmod.chat_path(chat_id))
        chat = chatmod.load(ws, chat_id) if got else None
        if chat is None and got is None and re.fullmatch(chatmod.CHAT_ID_RE, chat_id):  # an id New chat handed out
            self.models.remember(model)
            return chatmod.Chat(id=chat_id, title="New chat", model=model)
        if chat is None:
            raise LookupError("no such chat")
        self.models.remember(model)
        if chat.model != model:
            chat.model = model
            await ws.put(chatmod.chat_path(chat.id), chat.dumps(), if_match=got[1])
        return chat

    async def set_chat_title(self, ws, chat_id: str, title: str) -> chatmod.Chat:
        """Rename a chat. It counts as titled, so the memory model never replaces it, and a running turn keeps it
        when it saves (run_turn takes the header's title). Broadcast as `chat_title`."""
        for _ in range(3):  # a turn may write the file meanwhile: write on top of the latest version
            got = ws.read(chatmod.chat_path(chat_id))
            try:
                chat = chatmod.parse(chat_id, got[0]) if got else None
            except (ValueError, IndexError):
                chat = None
            if chat is None:
                raise LookupError("no such chat")
            if chat.title != title or not chat.titled:
                chat.title, chat.titled = title, True
                try:
                    await ws.put(chatmod.chat_path(chat_id), chat.dumps(), if_match=got[1])
                except Conflict:
                    continue
                await self.emit(ws.project, "chat_title", {"chat_id": chat_id, "title": title})
            return chat
        raise Conflict(None, None)

    # ---------------------------------------------------------------------------------------------- WebSocket
    async def on_chat_send(self, conn: Conn, p: dict) -> dict:
        ws = self.st.workspace(conn.project)
        text = str(p.get("text") or "").strip()
        quotes = p.get("quotes") if isinstance(p.get("quotes"), list) else []
        if not text and p.get("walkthrough") in WALK_LABELS:  # a step control press: a control event, no text needed
            text = WALK_LABELS[p["walkthrough"]]
        if not text and not quotes:
            raise ToolError("bad_request", "chat_send needs text")
        if len(text) > 20_000:
            raise ToolError("bad_request", "message too long")
        chat_id = p.get("chat_id") or None
        source = p.get("source") or None
        device = str(p.get("device") or conn.device or conn.id)
        if chat_id is not None and (not isinstance(chat_id, str) or not _valid_chat_id(chat_id)):
            raise ToolError("bad_request", "bad chat_id")
        msg_id = p.get("msg_id") if isinstance(p.get("msg_id"), str) and _valid_chat_id(p["msg_id"]) else None
        voice = _clean_voice(p.get("voice"))
        cur = self.running.get((conn.project, chat_id)) if chat_id else None
        if cur is not None and p.get("interrupt") is True:
            # voice barge-in: the learner talked over the answer, so the running turn stops (keeping what was
            # heard) and this message starts a new one instead of steering it
            if isinstance(p.get("spoken"), str):
                cur.spoken = p["spoken"][:20_000]
            if not cur.saving:
                cur.task.cancel()
            await asyncio.wait([cur.task])
            cur = None
        elif cur is None and voice and p.get("interrupt") is True and isinstance(p.get("cut_turn"), str):
            # the answer had already been generated but was still being spoken: mark it cut off in this turn
            voice["cut"] = {"turn_id": p["cut_turn"][:64], "spoken": str(p.get("spoken") or "")[:20_000]}
        if cur is not None:
            steer = {
                "type": "message", "id": msg_id or chatmod.new_msg_id("u"), "role": "user", "turn_id": cur.turn_id,
                "text": text, "at": now_iso(), "device": device, "steer": True,
            }  # fmt: skip
            if voice:
                steer["voice"] = True
                if voice.get("asr"):
                    steer["asr"] = voice["asr"]
            if quotes:
                steer["quotes"] = [_clean_quote(q) for q in quotes[:20] if isinstance(q, dict)]
            if cur.steering.offer(steer):
                if voice:  # the transcript shows at once, not when the turn reads it
                    await self.emit(conn.project, "chat_user", {"chat_id": chat_id, "turn_id": cur.turn_id,
                                                                "message": _public(steer)})  # fmt: skip
                return {"chat_id": chat_id, "turn_id": cur.turn_id, "steer": steer["id"]}
            # the run has made its last request: once it is saved, this message is a turn of its own
            await asyncio.wait([cur.task])
        turn_id = "t_" + secrets.token_hex(6)
        if not self.configured:
            chat_id = chat_id or chatmod.new_id()
            self.st.spawn(self.emit(conn.project, "chat_error",
                                    {"chat_id": chat_id, "turn_id": turn_id, "code": "not_configured",
                                     "message": NOT_CONFIGURED}))  # fmt: skip
            return {"chat_id": chat_id, "turn_id": turn_id}
        try:
            self.ledger.check()
        except CostCapReached as e:
            chat_id = chat_id or chatmod.new_id()
            self.st.spawn(
                self.emit(
                    conn.project,
                    "chat_error",
                    {"chat_id": chat_id, "turn_id": turn_id, "code": "cost_cap", "message": str(e)},
                )
            )
            return {"chat_id": chat_id, "turn_id": turn_id}
        chat = chatmod.load(ws, chat_id) if chat_id else None
        if chat_id and chat is None:
            # an id the client made up (new chat started from the UI): create it with that id
            chat = chatmod.Chat(id=chat_id, title="New chat", source=source, model=self._pick(p.get("model")))
        if chat is None:
            chat = chatmod.Chat(id=chatmod.new_id(), title="New chat", source=source, model=self._pick(p.get("model")))
        if source and not chat.source:
            chat.source = source
        user = {
            "type": "message", "id": msg_id or chatmod.new_msg_id("u"), "role": "user", "turn_id": turn_id,
            "text": text, "at": now_iso(), "device": device,
        }  # fmt: skip
        if quotes:
            user["quotes"] = [_clean_quote(q) for q in quotes[:20] if isinstance(q, dict)]
        if source:
            user["source"] = source
        nb = nbcommon.view_notebook({"notebook": p.get("notebook")})
        if nb is not None:  # the notebook in the focused tab (the web sends {path}; used when view_state has none)
            user["notebook"] = {"path": nb["path"]}
        if p.get("walkthrough") in ("next", "prev", "exit"):
            user["walkthrough"] = p["walkthrough"]
        if voice:
            user["voice"] = True
            for k in ("asr", "call"):
                if voice.get(k):
                    user[k] = voice[k]
        key = (conn.project, chat.id)
        if key in self.running:
            raise ToolError("busy", "the tutor is still answering in this chat; send chat_stop first")
        h = self.idle.pop(key, None)
        if h:
            h.cancel()
        steering = Steering(prompt=_steer_prompt)
        task = asyncio.get_running_loop().create_task(self.run_turn(ws, chat, user, device, steering, voice))
        self.running[key] = Running(turn_id, task, steering)
        self.st.tasks.add(task)
        task.add_done_callback(self.st.tasks.discard)
        if voice:  # the voice transcript shows in the panel now, not when the turn ends (no panel sent it)
            await self.emit(conn.project, "chat_user", {"chat_id": chat.id, "turn_id": turn_id,
                                                        "message": _public(user)})  # fmt: skip
        return {"chat_id": chat.id, "turn_id": turn_id}

    async def on_chat_stop(self, conn: Conn, p: dict) -> dict:
        key = (conn.project, str(p.get("chat_id") or ""))
        cur = self.running.get(key)
        if cur is None or (p.get("turn_id") and p["turn_id"] != cur.turn_id):
            return {"stopped": False}
        if isinstance(p.get("spoken"), str):  # voice: what the learner heard before cutting in
            cur.spoken = p["spoken"][:20_000]
        if cur.saving:  # already writing its answer: it ends by itself
            return {"stopped": False}
        cur.task.cancel()
        return {"stopped": True}

    async def on_chat_compact(self, conn: Conn, p: dict) -> dict:
        """`/compact [instructions]` (compact.py): reply `{chat_id, status: "started"|"queued"}` at once; the result
        is broadcast as `chat_compact`. While the chat's turn runs, the compaction waits for it to end."""
        ws = self.st.workspace(conn.project)
        chat_id = p.get("chat_id")
        if not isinstance(chat_id, str) or not _valid_chat_id(chat_id):
            raise ToolError("bad_request", "bad chat_id")
        instructions = " ".join(str(p.get("instructions") or "").split())[:2000] or None
        if not self.configured:
            raise ToolError("not_configured", NOT_CONFIGURED)
        try:
            self.ledger.check()
        except CostCapReached as e:
            raise ToolError("cost_cap", str(e)) from e
        chat = chatmod.load(ws, chat_id)
        if chat is None or not chat.messages:
            raise ToolError("nothing_to_compact", "This chat has no messages to compact yet.")
        cur = self.running.get((conn.project, chat_id))
        if cur is None and not compactmod.since_summary_has(chat):
            raise ToolError("nothing_to_compact", "Nothing new to compact since the last summary.")
        status = "queued" if cur is not None else "started"
        self.st.spawn(self._compact_now(ws, chat_id, instructions, cur.task if cur is not None else None))
        return {"chat_id": chat_id, "status": status}

    async def _compact_now(self, ws, chat_id: str, instructions: str | None, wait: asyncio.Task | None) -> None:
        base = {"chat_id": chat_id}
        if wait is not None:
            await self.emit(ws.project, "chat_compact", {**base, "status": "queued"})
            await asyncio.wait([wait])
        await self.emit(ws.project, "chat_compact", {**base, "status": "running"})
        try:
            entry = await compactmod.compact(self, ws, chat_id, kind="manual", instructions=instructions)
        except (compactmod.NothingToCompact, CostCapReached, LookupError, NotConfigured) as e:
            await self.emit(ws.project, "chat_compact", {**base, "status": "error", "message": str(e)})
            return
        except Exception as e:
            log.exception("compaction failed")
            msg = f"Could not compact: {_error_text(e)}"
            await self.emit(ws.project, "chat_compact", {**base, "status": "error", "message": msg})
            return
        await self.emit(ws.project, "chat_compact", {**base, "status": "done", "compaction": compactmod.public(entry)})

    # ---------------------------------------------------------------------------------------------- one turn
    async def run_turn(
        self,
        ws,
        chat: chatmod.Chat,
        user: dict,
        device: str,
        steering: Steering | None = None,
        voice: dict | None = None,
    ) -> None:
        project, turn_id = ws.project, user["turn_id"]
        base = {"chat_id": chat.id, "turn_id": turn_id}
        steering = steering or Steering(prompt=_steer_prompt)
        text_parts: list[str] = []
        deps: Deps | None = None
        assistant: dict = {"type": "message", "id": chatmod.new_msg_id("a"), "role": "assistant",
                           "turn_id": turn_id, "text": ""}  # fmt: skip
        error: tuple[str, str] | None = None
        stopped = False
        result = None
        unused: list[dict] = []
        first = False  # the chat's first exchange: a title is written for it afterwards (title_chat)

        async def on_take(m: dict) -> tuple[int, int]:
            await self.emit(project, "chat_steer", {**base, "message": {k: v for k, v in m.items() if k != "type"}})
            return len(text_parts), len(deps.tools) if deps is not None else 0

        steering.on_take = on_take
        with contextlib.suppress(Exception):
            await memmod.ensure(ws)  # a project still on the single MEMORY.md
        try:
            async with ws.ai_turn() as turn:
                fresh = chatmod.load(ws, chat.id)  # memory consolidation may have touched it since chat_send
                if fresh is not None:
                    chat.entries, chat.title, chat.source = fresh.entries, fresh.title, chat.source or fresh.source
                    chat.model = fresh.model or chat.model  # the picker may have changed it since
                model_id = chat.model = self.models.resolve(chat.model)
                first = not chat.messages
                if voice and voice.get("cut"):
                    _mark_cut(chat, voice["cut"])
                with contextlib.suppress(Exception):  # jobs started in this chat that ended since: told once
                    notes = nbcommon.pending_notes(self.st.jobs, project, chat)
                    if notes:
                        user["job_notes"] = notes
                chat.entries.append(user)
                if first and (chat.title in ("New chat", "Chat") or chat.title.startswith("Chat: ")):
                    chat.title = chatmod.title_from(user["text"] or "Quoted passage")
                await turn.put(chatmod.chat_path(chat.id), chat.dumps())
                try:
                    deps = Deps(tutor=self, ws=ws, turn=turn, chat=chat, turn_id=turn_id, device=device,
                                steering=steering)  # fmt: skip
                    # tool calls remember where in the (stripped) assistant text they happened; after a steer, in
                    # the text since it (the assistant message the turn is stored as from there)
                    deps.text_offset = lambda: len("".join(text_parts[_since_steer(steering) :]).lstrip())
                    skills = self.skills(ws)
                    deps.skill = (slash_command(user["text"], skills) or chat.active_skill()
                                  or route_skill(user["text"], skills))  # fmt: skip
                    prev_wt = next((m.get("walkthrough") for m in reversed(chat.messages)
                                    if m.get("role") == "assistant"), None)  # fmt: skip
                    if prev_wt and prev_wt.get("active"):
                        deps.walkthrough = dict(prev_wt)
                        # Next / Back / End move the step here, not when the model remembers to call walkthrough_step
                        walk_move(deps, user.get("walkthrough") or typed_walk(user["text"]))
                    deps.voice = bool(voice)
                    deps.raw_text = lambda: "".join(text_parts)
                    deps.question = user.get("text") or ""
                    deps.view_state = await self._view_state(project, device, timeout=1.0 if voice else 3.0)
                    if deps.view_state:
                        user["view_state"] = deps.view_state
                    study = self._study(ws, deps, user, chat, skills, bool(voice))
                    on_screen = await self._on_screen(ws, deps.view_state)
                    figures = await self._figures_in_view(ws, deps.view_state)
                    in_context: dict[str, set[int]] = {}
                    history = self._history(chat, exclude=user["id"], ws=ws, read=in_context)
                    prompt = self._user_prompt(ws, user, deps, on_screen, figures, in_context)
                    instructions = self._instructions(ws, deps, skills, study)
                    if voice:
                        instructions.append(VOICE)
                        # a voice profile may run the call on another allowed model (spike S9: latency)
                        if voice.get("model") and self.models.resolve(voice["model"]) == voice["model"]:
                            model_id = voice["model"]
                    model = self.model(model_id)
                    deps.model_id = model_id
                    async with self.agent.run_stream_events(
                        prompt,
                        model=model,
                        deps=deps,
                        message_history=history,
                        instructions=instructions,
                        model_settings=self.model_settings(model_id, (voice or {}).get("reasoning"), chat.id),
                        usage_limits=UsageLimits(request_limit=self.s.tutor_max_requests_per_turn),
                    ) as events:
                        part_open = False

                        async def delta(t: str) -> None:
                            await self.emit(project, "chat_delta", {**base, "text": t})

                        live = LiveText(text_parts, delta)
                        tools_at = 0  # len(deps.tools) when the latest text part started
                        async for ev in events:
                            if deps.ended and isinstance(ev, PartStartEvent | PartDeltaEvent):
                                continue  # the turn ended after suggest_replies (EndAfterReplies)
                            if isinstance(ev, PartStartEvent) and isinstance(ev.part, TextPart):
                                part_open = True
                                await live.start(ev.part.content, after_tool=len(deps.tools) > tools_at)
                                tools_at = len(deps.tools)
                            elif isinstance(ev, PartDeltaEvent) and isinstance(ev.delta, TextPartDelta) and part_open:
                                await live.add(ev.delta.content_delta)
                            elif isinstance(ev, PartStartEvent):
                                part_open = False
                                await live.settle()
                            elif isinstance(ev, AgentRunResultEvent):
                                await live.settle()
                                result = ev.result
                        await live.settle()
                except asyncio.CancelledError:
                    stopped = True
                    task = asyncio.current_task()
                    if task is not None:
                        task.uncancel()  # finish saving the turn
                except NotConfigured as e:
                    error = ("not_configured", str(e))
                except Exception as e:
                    log.exception("turn failed")
                    error = ("model_error", _error_text(e))
                finally:
                    cur_run = self.running.get((project, chat.id))
                    if cur_run is not None:
                        cur_run.saving = True
                    # no model request is left to read a steer sent from now on: the client sends it as a turn
                    unused = steering.close()
                    tools = deps.tools if deps is not None else []
                    # the turn split where steers came in: assistant, steer, assistant, … (the last one carries the
                    # turn's own fields and is what chat_done sends)
                    t0 = k0 = 0
                    for tk in steering.taken:
                        before = {"type": "message", "id": chatmod.new_msg_id("a"), "role": "assistant",
                                  "turn_id": turn_id, "text": "".join(text_parts[t0:tk.text_at]).strip(),
                                  "at": tk.message["at"]}  # fmt: skip
                        if tools[k0 : tk.tools_at]:
                            before["tools"] = tools[k0 : tk.tools_at]
                        if before["text"] or before.get("tools"):
                            with contextlib.suppress(Exception):
                                await self._check_links(ws, before)
                            with contextlib.suppress(Exception):
                                self._link_pages(ws, before, deps, user, chat)
                            chat.entries.append(before)
                        chat.entries.append(tk.message)
                        t0, k0 = tk.text_at, tk.tools_at
                    assistant["text"] = "".join(text_parts[t0:]).strip()
                    if not assistant["text"] and not steering.taken and result is not None \
                            and isinstance(result.output, str) and not (deps and deps.ended):  # fmt: skip
                        assistant["text"] = result.output.strip()
                    assistant["at"] = now_iso()
                    if tools[k0:]:
                        assistant["tools"] = tools[k0:]
                    # text written again after a tool call (seen after suggest_replies) keeps one copy
                    assistant["text"] = drop_repeat(assistant["text"], assistant.get("tools"))
                    assistant["text"] = tidy_blank_lines(assistant["text"], assistant.get("tools"))
                    with contextlib.suppress(Exception):
                        await self._check_links(ws, assistant)
                    with contextlib.suppress(Exception):
                        self._link_pages(ws, assistant, deps, user, chat)
                    if deps is not None:
                        if deps.skill:
                            assistant["skill"] = deps.skill
                            with contextlib.suppress(Exception):
                                if self.skills(ws)[deps.skill].once:  # a one-turn playbook doesn't stay active
                                    assistant["skill_once"] = True
                        if deps.walkthrough:
                            assistant["walkthrough"] = deps.walkthrough
                        if user.get("walkthrough") and deps.walkthrough:
                            # the control event's divider: "→ Step 2 · Title" (contract 11)
                            user["to"] = dict(deps.walkthrough)
                        suggestions = deps.suggestions or []
                        if (deps.walkthrough or {}).get("active"):  # the step controls already offer these
                            suggestions = [s for s in suggestions if not typed_walk(s)]
                        if suggestions:
                            assistant["suggestions"] = suggestions
                        turn.summary = _commit_summary(deps.actions, chat.title)
                    if stopped:
                        assistant["stopped"] = True
                        cur = self.running.get((project, chat.id))
                        if voice and cur is not None and cur.spoken is not None:
                            assistant["spoken"] = cur.spoken
                    if voice:
                        assistant["voice"] = True
                    if error:
                        assistant["error"] = {"code": error[0], "message": error[1]}
                    # the ledger: the run's responses, also when it ended without a result (an error, a timeout,
                    # a stop): those cost money too
                    responses = deps.responses if deps is not None else []
                    if result is not None or responses:
                        assistant["model"] = model_id
                        if result is not None:
                            u = result.usage
                            usage = {"requests": u.requests, "input_tokens": u.input_tokens,
                                     "output_tokens": u.output_tokens,
                                     "cache_read_tokens": u.cache_read_tokens,
                                     "cache_write_tokens": u.cache_write_tokens}  # fmt: skip
                        else:
                            usage = responses_usage(responses)
                        cost, how = run_cost(responses or result.new_messages(), result.usage if result else None,
                                             *self.models.prices(model_id),
                                             *self.models.cache_prices(model_id))  # fmt: skip
                        images = deps.images if deps is not None else 0
                        if images and how != "provider":
                            # page images: their tokens are in input_tokens (priced above); some providers also
                            # charge per image (OpenRouter's pricing.image)
                            cost = round(cost + images * self.models.image_price(model_id), 6)
                        assistant["cost"] = cost
                        if responses and responses[0].usage.input_tokens:
                            # how full the context is: the first request's input (system prompt, tools, history)
                            assistant["context"] = responses[0].usage.input_tokens
                        self.ledger.add({
                            "project": project, "chat": chat.id, "turn": turn_id, "kind": "turn", "model": model_id,
                            **usage, "cost": cost, "cost_source": how, **({"images": images} if images else {}),
                            **({} if result is not None else {"partial": True}),
                        })  # fmt: skip
                    chat.entries.append(assistant)
                    latest = chatmod.load(ws, chat.id)  # the picker may have changed the model meanwhile
                    if latest is not None and latest.model:
                        chat.model = latest.model
                    if latest is not None and latest.titled:  # titled or renamed meanwhile (title_chat, PATCH)
                        chat.title, chat.titled = latest.title, True
                    if latest is not None:  # a compaction written meanwhile (compact.py) is kept
                        chat.entries.extend(e for e in latest.entries
                                            if e.get("type") == "summary" and e not in chat.entries)  # fmt: skip
                    with contextlib.suppress(Exception):  # job cards as the jobs are now
                        nbcommon.refresh_cards(chat.messages, self.st.jobs)
                    await turn.put(chatmod.chat_path(chat.id), chat.dumps())
        except Exception as e:  # the commit itself failed
            log.exception("could not save the turn")
            error = error or ("internal", _error_text(e))
        finally:
            steering.close()
            self.running.pop((project, chat.id), None)
            if voice:
                self.st.voice.turn_ended(project, chat.id, turn_id)
        public = {k: v for k, v in assistant.items() if k != "type"}
        if error:
            await self.emit(project, "chat_error", {**base, "code": error[0], "message": error[1]})
        done = {**base, "message": public}
        if unused:
            done["steers_unused"] = [{"id": m["id"], "text": m["text"]} for m in unused]
        await self.emit(project, "chat_done", done)
        self._schedule_consolidation(ws, chat.id)
        if not error and compactmod.needs_auto(chat, self.s.tutor_history_messages):
            self.st.spawn(compactmod.auto_compact(self, ws, chat.id))
        if first and not error and not chat.titled and assistant.get("text"):
            self.st.spawn(self.title_chat(ws, chat.id))

    async def _check_links(self, ws, msg: dict) -> None:
        """The answer's lh://source links: each `q` phrase verified against the book (links.check_link_quotes)."""
        if "lh://source/" not in (msg.get("text") or ""):
            return

        async def verify(source: str, phrase: str, page: int | None) -> dict:
            return await self.pdfs.verify(ws, source, phrase, page)

        calls = msg.get("tools") or []
        with_offset = [c for c in calls if isinstance(c.get("offset"), int)]
        text, offs, stats = await asyncio.wait_for(
            check_link_quotes(msg["text"], verify, [c["offset"] for c in with_offset]), 20
        )
        msg["text"] = text
        for c, o in zip(with_offset, offs, strict=True):
            c["offset"] = o
        if stats["moved"] or stats["dropped"] or stats["corrected"]:
            log.info("answer links: %s", stats)

    def _named_index(self, ws, source: str, meta: dict) -> dict:
        """Figure / table captions and chapters of a source (links.named_index), cached per source.json version."""
        from .tools import _page_text

        got = ws.read(f"sources/{source}/source.json")
        key = (ws.project, source, got[1] if got else None)
        idx = self.named_refs.get(key)
        if idx is None:
            n = int(meta.get("pages") or 0)
            idx = named_index(((p, _page_text(ws, source, p, meta)) for p in range(1, n + 1)), meta.get("toc") or [])
            if len(self.named_refs) > 16:
                self.named_refs.pop(next(iter(self.named_refs)))
            self.named_refs[key] = idx
        return idx

    def _link_pages(self, ws, assistant: dict, deps: Deps | None, user: dict, chat: chatmod.Chat) -> None:
        """Bare "p. 12" / "pp. 25–28" left in the answer become lh:// links to the book in view (or the chat's)."""
        from .tools import _source_meta

        vs = deps.view_state if deps is not None else None
        source = (vs or {}).get("source") or user.get("source") or chat.source
        if not source or not assistant.get("text"):
            return
        meta = _source_meta(ws, source)
        pages = int(meta.get("pages") or 0)
        calls = assistant.get("tools") or []
        with_offset = [c for c in calls if isinstance(c.get("offset"), int)]
        text, offs = assistant["text"], [c["offset"] for c in with_offset]
        with contextlib.suppress(Exception):
            text, offs = link_named(text, source, self._named_index(ws, source, meta), offs)
        text, offs = link_pages(text, source, pages, offs)
        assistant["text"] = text
        for c, o in zip(with_offset, offs, strict=True):
            c["offset"] = o

    async def _view_state(self, project: str, device: str, timeout: float = 3.0) -> dict | None:
        try:
            r = await self.st.hub.request(project, device, "get_view_state", {}, timeout=timeout)
            if isinstance(r, dict):
                return r
        except ToolError:
            pass
        conn = self.st.hub.find(project, device)
        if conn is not None and isinstance(conn.view_state, dict):
            return conn.view_state
        last = self.st.hub.last_view.get((project, device))  # the device is away: what it showed last
        return last if isinstance(last, dict) else None

    # ---------------------------------------------------------------------------------------------- context
    def _study(self, ws, deps: Deps, user: dict, chat: chatmod.Chat, skills, voice: bool) -> dict:
        """The book this turn is about (the one on screen, else the chat's), its page, and whether the intake runs:
        it starts by itself (the `plan` skill) when nothing records the learner's goals for that book, once per
        chat, unless another skill is active or this is a voice call."""
        vs = deps.view_state or {}
        book = vs.get("source") or user.get("source") or chat.source
        page = None
        if book and vs.get("source") == book:
            with contextlib.suppress(TypeError, ValueError):
                page = int(vs.get("page") or 0) or None
        out = {"book": book, "page": page, "intake": None}
        if not book or "plan" not in skills:
            return out
        kind = planmod.intake_needed(ws, book, self.s.guide_min_pages)
        if deps.skill == "plan":  # /plan, or the intake still running in this chat
            out["intake"] = kind or ("book" if planmod.project_goal_recorded(ws) else "project")
        else:
            tried = any(m.get("intake") or m.get("skill") == "plan" for m in chat.messages if m.get("id") != user["id"])
            # another skill this turn (typed, running, or routed from the wording, e.g. a tour) goes first; the intake
            # starts at the next turn without one
            if kind and self.s.tutor_intake and deps.skill is None and not voice and not tried:
                deps.skill = "plan"
                out["intake"] = kind
        if out["intake"]:
            user["intake"] = out["intake"]  # stored with the message: the intake starts by itself once per chat
        return out

    def _instructions(self, ws, deps: Deps, skills, study: dict | None = None) -> list[str]:
        """The system prompt, the stable parts first (rules, skills, sources, PROJECT.md, memory, the book's guide
        and plan) and what changes from turn to turn last (the active skill, the walkthrough and intake state), so
        prompt caching keeps most of it."""
        study = study or {}
        parts = [SYSTEM]
        lines = [f"- {s.name}: {s.description}" for s in skills.values()]
        parts.append("## Skills (teaching modes)\n" + ("\n".join(lines) if lines else "(none)"))
        # the learner's folders on Home and the upload dates, so "everything in the French folder from this week"
        # can be resolved; top-level books first, then by folder, oldest upload first
        srcs = []
        metas = sorted(srcmod.all_meta(ws), key=lambda m: (str(m.get("folder") or ""), str(m.get("added") or ""),
                                                             str(m.get("id"))))  # fmt: skip
        for m in metas:
            line = f"- {m.get('id')}: {m.get('title')} ({m.get('pages') or '?'} pages, {m.get('status')})"
            if m.get("folder"):
                line += f" · folder: {m['folder']}"
            if m.get("added"):
                line += f" · uploaded {str(m['added'])[:10]}"
            srcs.append(line)
        parts.append("## Sources in this project\n" + ("\n".join(srcs) if srcs else "(none yet)"))
        with contextlib.suppress(Exception):
            nbs = self.st.notebooks.list(ws)
            if nbs:
                parts.append("## Notebooks in this project (marimo)\n" + "\n".join(
                    f"- {n['path']}: {n['title']}" for n in nbs[:40]))  # fmt: skip
        got = ws.read("PROJECT.md")
        if got:
            parts.append("## PROJECT.md\n" + memmod.strip_frontmatter(got[0].decode("utf-8", "replace"))[:8_000])
        with contextlib.suppress(Exception):
            parts.append(memmod.context(ws))
        book = study.get("book")
        has_guide = False
        if book:
            with contextlib.suppress(Exception):
                g = guidemod.context(ws, book, study.get("page"))
                if g:
                    has_guide = True
                    parts.append(
                        f"## Book guide: {book} (guides/{book}.md, your working notes; the learner may "
                        "have edited them)\nFor tours and overviews, take what came before and where to dig "
                        "deeper from here, and what matters to this learner from the plan.\n\n" + g
                    )
            with contextlib.suppress(Exception):
                pl = planmod.plan_context(ws, book)
                if pl:
                    parts.append(f"## Study plan for {book} (plans/{book}.md)\n{pl}")
        if deps.skill and deps.skill in skills:
            parts.append(f"## Active skill: {deps.skill}\nThese rules apply now (re-sent every turn):\n\n"
                         f"{skills[deps.skill].body}")  # fmt: skip
            if deps.walkthrough:
                parts.append(walk_note(deps))
        if study.get("intake") and book:
            title = book
            with contextlib.suppress(Exception):
                title = json.loads(ws.read(f"sources/{book}/source.json")[0]).get("title") or book
            parts.append(planmod.intake_note(study["intake"], book, title, has_guide))
        # last, so the parts above stay cacheable: the date, for "this week" against the upload dates
        parts.append(f"## Today\n{datetime.now(UTC).strftime('%Y-%m-%d (%A)')}, UTC.")
        return parts

    async def _on_screen(self, ws, vs: dict | None) -> str | None:
        """The lines of the current page inside its `visible` y-range (contract 11, get_view_state), or None."""
        if not vs or not vs.get("source") or not vs.get("page"):
            return None
        try:
            page = int(vs["page"])
            region = next((r for r in vs.get("visible") or []
                           if isinstance(r, dict) and int(r.get("page") or 0) == page), None)  # fmt: skip
            if region is None:
                return None
            top, bottom = float(region.get("top", 0)), float(region.get("bottom", 1))
            dt, meta = await self.pdfs.doc_text(ws, str(vs["source"]))
            sizes = meta.get("sizes") or []
            if not 1 <= page <= min(len(dt.pages), len(sizes)):
                return None
            h = float(sizes[page - 1][1])
            pt = await asyncio.to_thread(dt.page, page - 1)
        except (LookupError, ValueError, TypeError, IndexError, OSError):
            return None
        if not pt.has_geom or not any(pt.boxes):
            return None
        lines = visible_lines(pt.raw, pt.boxes, top * h, bottom * h)
        return display_text("\n".join(lines)) if lines else None

    async def _figures_in_view(self, ws, vs: dict | None) -> list[str]:
        """Hints for the figures on the visible pages (PDFium's image and path objects, captions from the text)."""
        if not vs or not vs.get("source"):
            return []
        src = str(vs["source"])
        bands = {}
        for r in vs.get("visible") or []:
            with contextlib.suppress(TypeError, ValueError, AttributeError):
                bands[int(r.get("page"))] = (float(r.get("top", 0)), float(r.get("bottom", 1)))
        pages = sorted(bands) or ([int(vs["page"])] if vs.get("page") else [])
        out = []
        for pg in pages[:3]:
            try:
                fig = await self.pdfs.figures(ws, src, pg)
            except Exception:
                fig = None
            hint = figure_hint(fig)
            if not hint:
                continue
            seen = ""
            if pg in bands:
                top, bottom = bands[pg]
                on = [b for b in fig["boxes"] if b[1] < bottom and b[1] + b[3] > top]
                seen = " The figure is in view now." if on else " The figure is on this page but not in view."
            out.append(f"Page {pg}: {hint}{seen}")
        return out

    def _user_prompt(self, ws, user: dict, deps: Deps, on_screen: str | None = None,
                     figures: list[str] | None = None, in_context: dict | None = None) -> str:  # fmt: skip
        ctx = []
        if in_context:
            ctx.append("Pages already read in this chat, their text is in the conversation above (don't read them "
                       "again): " + "; ".join(f"{src} {page_ranges(sorted(pg))}"
                                              for src, pg in sorted(in_context.items())) + ".")  # fmt: skip
        vs = deps.view_state
        if vs and vs.get("source"):
            desc = f"The learner is looking at source {vs.get('source')}, page {vs.get('page')}"
            if vs.get("visible_pages"):
                desc += f" (visible pages: {vs['visible_pages']})"
            ctx.append(desc + ".")
            sel = vs.get("selection")
            sel_text = (sel.get("text") or sel.get("quote")) if isinstance(sel, dict) else None
            if sel_text:
                ctx.append("Their selection:\n" + fence(str(sel_text)[:2000], kind="selection",
                                                         page=sel.get("page")))  # fmt: skip
            act = vs.get("active_annotation")
            if isinstance(act, dict) and act.get("quote"):
                body = "Quote: " + " ".join(str(act["quote"]).split())[:1000]
                if act.get("comment"):
                    body += "\nTheir comment: " + str(act["comment"])[:1000]
                ctx.append("The highlight they are on (clicked, open or hovered):\n"
                           + fence(body, kind="highlight", id=act.get("id"), page=act.get("page")))  # fmt: skip
            if on_screen:
                ctx.append("On screen now (the part of that page in view, from the top of the screen down):\n"
                           + fence(on_screen[:ON_SCREEN_CAP], kind="book", source=vs["source"],
                                   page=vs.get("page")))  # fmt: skip
            if figures:
                ctx.append("Figures on the visible pages (the page text doesn't contain them):\n" + "\n".join(figures))
            with contextlib.suppress(Exception):
                anns = self._visible_annotations(ws, vs)
                if anns:
                    ctx.append("Their highlights on the visible pages:\n"
                               + fence(anns, kind="annotations", source=vs["source"]))  # fmt: skip
            with contextlib.suppress(Exception):
                from .tools import _page_text, _source_meta

                meta = _source_meta(ws, vs["source"])
                pages = [int(vs["page"])] if vs.get("page") else []
                txt = "\n".join(f"--- page {pg} ---\n{_page_text(ws, vs['source'], pg, meta)}" for pg in pages)
                if txt.strip():
                    ctx.append("Text of that page:\n" + fence(txt[:PAGE_TEXT_CAP], kind="book", source=vs["source"],
                                                              page=vs.get("page")))  # fmt: skip
        elif user.get("source"):
            ctx.append(f"The chat is about source {user['source']}.")
        with contextlib.suppress(Exception):
            nbvs = vs if nbcommon.view_notebook(vs) is not None else {"notebook": user.get("notebook")}
            nbctx = self._notebook_context(ws, nbvs)
            if nbctx:
                ctx.append(nbctx)
        for n in user.get("job_notes") or []:
            ctx.append("Since your last answer: " + str(n.get("text") or ""))
        for q in user.get("quotes") or []:
            if q.get("from") == "tutor":
                ctx.append(
                    "The learner quoted this part of your earlier answer:\n" + fence(q.get("quote", ""), kind="quote")
                )
                continue
            ctx.append("The learner attached this passage:\n" + fence(q.get("quote", ""), kind="quote",
                       source=q.get("source"), page=q.get("page")))  # fmt: skip
        wt = user.get("walkthrough")
        text = user["text"]
        if wt:
            text = f"[walkthrough: {wt}] {text}"
        if ctx:
            return "<context>\n" + "\n\n".join(ctx) + "\n</context>\n\n" + text
        return text

    def _notebook_context(self, ws, vs: dict | None) -> str | None:
        """The notebook the learner has open (view_state `notebook: {path, cell?}`, contract 13 §Stage 2): its path
        and title, and the cell they are in with its code and stored status."""
        nb = nbcommon.view_notebook(vs)
        if nb is None:
            return None
        try:
            src, cells, matched, outs = nbcommon.stored(ws, nb["slug"])
        except LookupError:
            return None
        from ..notebooks import notebook_title

        desc = (f"The learner has the notebook {nb['path']} (\"{notebook_title(src, nb['slug'])}\", {len(cells)} "
                f"cells, link {nbcommon.link(nb['slug'])}) open in the notebook editor.")  # fmt: skip
        idx = nb.get("cell")
        if idx is None and nb.get("cell_id") and outs:
            idx = next((c["index"] for c in outs["cells"] if c.get("id") == nb["cell_id"]), None)
        if idx is not None and 0 <= idx < len(cells):
            out, stale = matched[idx]
            cell = nbcommon.describe_cell(cells[idx], out, stale, code_clip=3000)
            body = json.dumps(cell, ensure_ascii=False, indent=1)
            desc += (f" They are in cell {idx}; \"this\" / \"here\" mean that cell. It is:\n"
                     + fence(body, kind="notebook", path=nb["path"]))  # fmt: skip
        return desc + "\nUse `read_notebook` for the rest and `view_notebook_output` to see its figures."

    def _visible_annotations(self, ws, vs: dict) -> str:
        """A compact list of the user's annotations on the visible pages, from annotations/<source>.jsonl."""
        from .tools import _source_meta

        _source_meta(ws, vs["source"])  # validates the id
        pages = {int(p) for p in vs.get("visible_pages") or []} or ({int(vs["page"])} if vs.get("page") else set())
        got = ws.read(f"annotations/{vs['source']}.jsonl")
        if not got or not pages:
            return ""
        out: list[str] = []
        more = 0
        for ln in got[0].decode("utf-8", "replace").splitlines():
            try:
                r = json.loads(ln)
                pg = int(r["anchor"]["page"])
                quote = " ".join(str(r["anchor"]["quote"]).split())
            except (ValueError, KeyError, TypeError, AttributeError):
                continue
            if pg not in pages:
                continue
            if len(out) >= ANN_LIST_MAX:
                more += 1
                continue
            item = f'- [{r.get("id")}] p. {pg}, {r.get("kind") or "highlight"}: "{_clip(quote, ANN_QUOTE_CHARS)}"'
            if r.get("comment"):
                item += " | comment: " + _clip(" ".join(str(r["comment"]).split()), ANN_COMMENT_CHARS)
            out.append(item)
        if more:
            out.append(f"- … {more} more")
        return "\n".join(out)

    def _history(self, chat: chatmod.Chat, exclude: str | None = None, ws=None,
                 read: dict | None = None) -> list[ModelMessage]:  # fmt: skip
        """The chat so far for the model: the latest summary (compact.py) and the messages after it. An
        assistant message's tool calls are replayed compactly (clipped arguments; the result as its one-line summary
        and the id or path it made), so a follow-up like "move that highlight" knows what "that" is. The text of
        pages read in earlier turns comes back in full, newest first, within HISTORY_PAGES_CHARS (each page once);
        `read` gets {source: pages} of what is in. Page images never come back, only a stub."""
        # after a compaction (compact.py): its summary, then only the messages after it
        summ, msgs = compactmod.window(chat, self.s.tutor_history_messages, exclude)
        out: list[ModelMessage] = []
        if summ:
            out.append(ModelRequest(parts=[UserPromptPart(content="Summary of the earlier conversation:\n"
                                                                  + summ["text"])]))  # fmt: skip
            out.append(ModelResponse(parts=[TextPart(content="Understood.")]))
        while msgs and msgs[0].get("role") != "user":
            msgs = msgs[1:]
        pages = _page_replays(ws, msgs, read) if ws is not None else {}
        for m in msgs:
            if m["role"] == "user":
                t = m["text"]
                if m.get("walkthrough"):  # a step control press
                    to = m.get("to") or {}
                    t = f"[walkthrough: {m['walkthrough']}" + (f" → step {to['step']}" if to.get("active") else "") \
                        + f"] {t}"  # fmt: skip
                for q in m.get("quotes") or []:
                    if q.get("from") == "tutor":
                        t += "\n(quoting your answer)\n" + fence(q.get("quote", ""), kind="quote")
                        continue
                    t += "\n" + fence(q.get("quote", ""), kind="quote", source=q.get("source"), page=q.get("page"))
                for n in m.get("job_notes") or []:
                    t += f"\n[{n.get('text') or ''}]"
                out.append(ModelRequest(parts=[UserPromptPart(content=t)]))
            else:
                out.extend(_replayed_tools(m, pages))
                text = m.get("text") or "(no text)"
                if m.get("stopped") and isinstance(m.get("spoken"), str):  # a voice answer the learner cut off
                    text = (m["spoken"].strip() or "(nothing yet)") + " [the learner interrupted here]"
                out.append(ModelResponse(parts=[TextPart(content=text)]))
        return out

    # ---------------------------------------------------------------------------------------------- titles
    def _title_model(self):
        """The memory model, for chat titles. None in tests that script only the tutor (their titles stay put)."""
        if self.memory_model_override is not None:
            return self.memory_model_override
        if self.model_override is not None or self.model_overrides or not self.configured:
            return None
        try:
            return self.model(self.s.tutor_memory_model)
        except NotConfigured:
            return None

    async def title_chat(self, ws, chat_id: str) -> str | None:
        """After a chat's first exchange: the memory model writes a 3-6 word title (in place of the first message cut
        short), one `ai: chat title …` commit, broadcast as `chat_title {chat_id, title}`. None if it can't."""
        model = self._title_model()
        chat = chatmod.load(ws, chat_id)
        if model is None or chat is None or chat.titled:
            return None
        msgs = chat.messages
        user = next((m for m in msgs if m.get("role") == "user"), None)
        answer = next((m for m in msgs if m.get("role") == "assistant" and m.get("text")), None)
        if user is None or answer is None:
            return None
        try:
            self.ledger.check()
        except CostCapReached:
            return None
        quoted = "".join(f"\n> {q.get('quote', '')[:300]}" for q in user.get("quotes") or [])
        transcript = f"LEARNER: {user.get('text', '')[:1500]}{quoted}\n\nTUTOR: {answer['text'][:2000]}"
        settings: dict = {"max_tokens": 400}
        if self.memory_model_override is None and "openrouter.ai" in self.s.tutor_base_url:
            settings.update({"openrouter_usage": {"include": True}, "openrouter_reasoning": {"enabled": False}})
        try:
            res = await Agent(instructions=TITLE, name="title").run(
                fence(transcript, kind="chat"), model=model, model_settings=settings
            )
        except Exception:
            log.exception("chat title failed")
            return None
        with contextlib.suppress(Exception):
            cost, how = run_cost(res.all_messages(), res.usage, *self.models.prices(self.s.tutor_memory_model))
            self.ledger.add({"project": ws.project, "chat": chat_id, "kind": "title",
                             "model": self.s.tutor_memory_model, "requests": res.usage.requests,
                             "input_tokens": res.usage.input_tokens, "output_tokens": res.usage.output_tokens,
                             "cost": cost, "cost_source": how})  # fmt: skip
        title = clean_title(res.output if isinstance(res.output, str) else "")
        if not title:
            return None
        for _ in range(3):  # a turn may write the file meanwhile: write on top of the latest version
            got = ws.read(chatmod.chat_path(chat_id))
            if got is None:
                return None
            chat = chatmod.parse(chat_id, got[0])
            if chat.titled:
                return None
            chat.title, chat.titled = title, True
            try:
                async with ws.ai_turn(f"chat title: {title}") as turn:
                    await turn.put(chatmod.chat_path(chat_id), chat.dumps(), if_match=got[1])
            except Conflict:
                continue
            await self.emit(ws.project, "chat_title", {"chat_id": chat_id, "title": title})
            return title
        return None

    # ---------------------------------------------------------------------------------------------- memory
    def _schedule_consolidation(self, ws, chat_id: str) -> None:
        if self.s.memory_idle_seconds <= 0:
            return
        key = (ws.project, chat_id)
        old = self.idle.pop(key, None)
        if old:
            old.cancel()

        def fire():
            self.idle.pop(key, None)
            self.st.spawn(self.consolidate(ws, chat_id))

        self.idle[key] = asyncio.get_running_loop().call_later(self.s.memory_idle_seconds, fire)

    async def consolidate(self, ws, chat_id: str) -> str | None:
        """Update the memory from the chat's messages since the last consolidation: the memory model returns a few
        create/update/delete operations on memory/ (never a rewrite of everything). Long chats are summarized for the
        model by compact.py, not here. One `ai: memory …` commit. Returns the commit sha (None if nothing to do)."""
        if not self.configured or (ws.project, chat_id) in self.running:
            return None
        chat = chatmod.load(ws, chat_id)
        if chat is None:
            return None
        mark = chat.latest("memory")
        ids = [m["id"] for m in chat.messages]
        start = ids.index(mark["upto"]) + 1 if mark and mark.get("upto") in ids else 0
        new = chat.messages[start:]
        if not any(m.get("role") == "user" for m in new):
            return None
        try:
            self.ledger.check()
        except CostCapReached:
            return None
        transcript = "\n\n".join(f"{m['role'].upper()} ({m.get('at', '')}): {m.get('text', '')}" for m in new)
        with contextlib.suppress(Exception):
            await memmod.ensure(ws)
        prompt = f"Memories now:\n{memmod.consolidation_input(ws)}\n\nTranscript:\n" + fence(
            transcript[-60_000:], kind="chat"
        )
        try:
            agent = Agent(output_type=memmod.Consolidation, instructions=memmod.CONSOLIDATE, name="memory")
            res = await agent.run(prompt, model=self.model(self.s.tutor_memory_model, memory=True),
                                  model_settings={"max_tokens": 6000})  # fmt: skip
        except Exception:
            log.exception("memory consolidation failed")
            return None
        cost, how = run_cost(res.all_messages(), res.usage, *self.models.prices(self.s.tutor_memory_model))
        self.ledger.add({"project": ws.project, "chat": chat_id, "kind": "memory", "model": self.s.tutor_memory_model,
                         "requests": res.usage.requests, "input_tokens": res.usage.input_tokens,
                         "output_tokens": res.usage.output_tokens, "cost": cost, "cost_source": how})  # fmt: skip
        out: memmod.Consolidation = res.output
        async with ws.ai_turn(f"memory from chat {chat.title}") as turn:
            chat = chatmod.load(ws, chat_id) or chat
            await memmod.apply_ops(turn, ws, out.ops)
            chat.entries.append({"type": "memory", "upto": ids[-1], "at": now_iso()})
            await turn.put(chatmod.chat_path(chat_id), chat.dumps())
        return turn.commit


# ---------------------------------------------------------------------------------------------------------- helpers
def _history_tools(m: dict) -> tuple[int, list[dict]]:
    """The calls of an earlier assistant message that the history replays (the latest HISTORY_TOOLS_MAX)."""
    tools = [t for t in m.get("tools") or [] if isinstance(t, dict) and t.get("name")]
    return max(0, len(tools) - HISTORY_TOOLS_MAX), tools[-HISTORY_TOOLS_MAX:]


def page_ranges(pages: list[int]) -> str:
    """[25, 26, 27, 30] -> "pp. 25–27, 30"."""
    runs: list[list[int]] = []
    for p in pages:
        if runs and p == runs[-1][1] + 1:
            runs[-1][1] = p
        else:
            runs.append([p, p])
    body = ", ".join(f"{a}" if a == b else f"{a}–{b}" for a, b in runs)
    return ("p. " if len(pages) == 1 else "pp. ") + body


def _page_replays(ws, msgs: list[dict], read: dict | None = None) -> dict[tuple[str, int], str]:
    """The page text to replay for earlier `read_pages` calls, {(message id, call index): text}: newest calls
    first, each page once (at its latest read), within HISTORY_PAGES_CHARS. `read` collects {source: pages}."""
    from .tools import _source_meta, pages_block

    out: dict[tuple[str, int], str] = {}
    covered: dict[str, set[int]] = {}
    used = 0
    for m in reversed(msgs):
        if m.get("role") != "assistant":
            continue
        _, tools = _history_tools(m)
        for i in range(len(tools) - 1, -1, -1):
            t = tools[i]
            a = t.get("args") or {}
            if t["name"] != "read_pages" or t.get("status") != "done" or used >= HISTORY_PAGES_CHARS:
                continue
            try:
                src, start = str(a["source"]), int(a["start"])
                meta = _source_meta(ws, src)
                end = min(int(a.get("end") or start), start + 9, int(meta.get("pages") or 0))
            except Exception:
                continue
            seen = covered.setdefault(src, set())
            todo = [p for p in range(start, end + 1) if p not in seen]
            if not todo:
                out[(m.get("id", "m"), i)] = (
                    f"[the text of {page_ranges(list(range(start, end + 1)))} was read again in a later turn: "
                    "its full text is there, below]"
                )
                continue
            runs: list[list[int]] = []
            for p in todo:
                if runs and p == runs[-1][1] + 1:
                    runs[-1][1] = p
                else:
                    runs.append([p, p])
            parts, got = [], []
            for a0, b0 in runs:
                text, last = pages_block(ws, src, meta, a0, b0)
                if used + len(text) > HISTORY_PAGES_CHARS:
                    break
                parts.append(text)
                got += list(range(a0, last + 1))
                used += len(text)
            if not parts:
                continue
            seen.update(got)
            out[(m.get("id", "m"), i)] = "\n".join(parts)
    if read is not None:
        for src, pg in covered.items():
            if pg:
                read[src] = pg
    return out


def _replayed_tools(m: dict, pages: dict | None = None) -> list[ModelMessage]:
    """An earlier assistant message's tool calls as a call/return pair for the history: the latest
    HISTORY_TOOLS_MAX calls, string arguments clipped, each result one line ("done: p.66, annotation_id ann_…"),
    or for `read_pages` the page text when `pages` has it (_page_replays)."""
    skipped, tools = _history_tools(m)
    if not tools:
        return []

    def clip(v):
        if isinstance(v, str):
            return _clip(v, HISTORY_ARG_CHARS)
        if isinstance(v, list):
            return [clip(x) for x in v[:8]]
        if isinstance(v, dict):
            return {k: clip(x) for k, x in v.items()}
        return v

    calls, returns = [], []
    for i, t in enumerate(tools):
        cid = f"h_{m.get('id', 'm')}_{i}"
        calls.append(ToolCallPart(tool_name=t["name"], args=clip(t.get("args") or {}), tool_call_id=cid))
        status = {"done": "done", "error": "error"}.get(t.get("status"), "not finished")
        result = status + (f": {t['summary']}" if t.get("summary") else "")
        if t["name"] == "view_page" and status == "done":  # never the image again, only that it was seen
            result = f"[looked at p. {(t.get('args') or {}).get('page', '?')} image]"
        elif t["name"] in OMITTED_RESULTS and status == "done":
            # a result that isn't replayed must never look empty (a model took a summary for "returned no text")
            what = (t.get("summary") or "").strip() or "the result"
            result = (f"[{t['name']} ({what}) returned its full result in an earlier turn; omitted here to save "
                      "space: call it again if you need the exact wording]")  # fmt: skip
        full = (pages or {}).get((m.get("id", "m"), i))
        if full is not None:
            returns.append(ToolReturnPart(tool_name=t["name"], content=full, tool_call_id=cid))
            continue
        for k, v in (t.get("ref") or {}).items():
            result += f", {k} {v}"
        if i == 0 and skipped:
            result += f" ({skipped} earlier calls in this turn not shown)"
        returns.append(ToolReturnPart(tool_name=t["name"], content=_clip(result, 300), tool_call_id=cid))
    return [ModelResponse(parts=calls), ModelRequest(parts=returns)]


def _clip(s: str, n: int) -> str:
    return s if len(s) <= n else s[: n - 1] + "…"


def visible_lines(raw: str, boxes: list, y0: float, y1: float) -> list[str]:
    """The visual lines of a page's text whose vertical middle is within [y0, y1] (display pt, top-left origin).

    A line ends at a newline or where a char doesn't overlap the previous one vertically (the canonical text can
    join two visual lines). A line without boxes takes the position of the line before it."""
    lines: list[tuple[str, float | None]] = []
    cur: list[str] = []
    ys: list[float] = []
    last = None

    def flush():
        t = " ".join("".join(cur).split())
        if t:
            lines.append((t, sorted(ys)[len(ys) // 2] if ys else None))
        cur.clear()
        ys.clear()

    for c, b in zip(raw, boxes, strict=False):
        if c == "\n":
            flush()
            last = None
            continue
        if b is not None:
            if last is not None and (b[1] >= last[3] or b[3] <= last[1]):
                flush()
            ys.append((b[1] + b[3]) / 2)
            last = b
        cur.append(c)
    flush()
    out, prev = [], None
    for t, y in lines:
        y = y if y is not None else prev
        prev = y
        if y is not None and y0 <= y <= y1:
            out.append(t)
    return out


REPEAT_MIN_CHARS = 40  # shorter text after a tool call is never taken for a repeat
REPEAT_COVERAGE = 0.7  # this share of the text after a call found again before it makes it a repeat
REPEAT_BLOCK = 12  # matching runs shorter than this many characters don't count


def _norm_text(s: str) -> str:
    return " ".join(s.lower().split())


def repeat_share(tail: str, head: str) -> float:
    """How much of `tail` (normalized) is found again in `head`, in runs of at least REPEAT_BLOCK characters."""
    from difflib import SequenceMatcher

    t, h = _norm_text(tail), _norm_text(head)
    if not t or not h:
        return 0.0
    sm = SequenceMatcher(None, h, t, autojunk=False)
    got = sum(b.size for b in sm.get_matching_blocks() if b.size >= REPEAT_BLOCK)
    return got / len(t)


class LiveText:
    """The turn's text as it streams (`chat_delta`): text parts joined by one blank line, a part's leading blank
    lines dropped, and a part that starts after a tool call held back (HOLD_CHARS, or until the part ends) until
    it is clear it doesn't write the answer again. A repeat is never shown: it and the rest of its part are dropped
    (the stored message drops it too, drop_repeat). `parts` is the turn's text_parts, appended as shown."""

    HOLD_CHARS = 240

    def __init__(self, parts: list[str], emit):
        self.parts, self.emit = parts, emit
        self.hold: list[str] | None = None
        self.drop = False
        self.fresh = True  # nothing of the current part shown yet

    def text(self) -> str:
        return "".join(self.parts)

    async def start(self, content: str, after_tool: bool = False) -> None:
        await self.settle()
        self.drop, self.fresh = False, True
        if after_tool and self.text().strip():
            self.hold = []
        await self.add(content)

    async def add(self, t: str) -> None:
        if self.drop or not t:
            return
        if self.fresh:
            t = t.lstrip("\n")
            if not t.strip():
                return
            self.fresh = False
            cur = self.text()
            if cur.strip():
                cur_nl = len(cur) - len(cur.rstrip("\n"))
                t = "\n" * max(0, 2 - cur_nl) + t
        if self.hold is not None:
            self.hold.append(t)
            if sum(len(x) for x in self.hold) >= self.HOLD_CHARS:
                await self.settle()
            return
        await self._out(t)

    async def _out(self, t: str) -> None:
        self.parts.append(t)
        await self.emit(t)

    async def settle(self) -> None:
        if self.hold is None:
            return
        held, self.hold = "".join(self.hold), None
        if len(held.strip()) >= REPEAT_MIN_CHARS and repeat_share(held, self.text()) >= REPEAT_COVERAGE:
            self.drop = True
            return
        if held:
            await self._out(held)


_FENCE = re.compile(r"```[\s\S]*?(?:```|$)")


def tidy_blank_lines(text: str, tools: list[dict] | None = None) -> str:
    """Runs of blank lines (left where text was dropped) become one, outside code blocks; `tools[].offset` moves
    with the text."""
    calls = [c for c in tools or [] if isinstance(c.get("offset"), int)]
    out, pos, removed = [], 0, []  # removed: (position in the old text, chars removed there)

    def plain(seg: str, base: int) -> None:
        last = 0
        for m in re.finditer(r"\n[ \t]*\n(?:[ \t]*\n)+", seg):
            out.append(seg[last : m.start()] + "\n\n")
            removed.append((base + m.end(), len(m.group(0)) - 2))
            last = m.end()
        out.append(seg[last:])

    for m in _FENCE.finditer(text):
        plain(text[pos : m.start()], pos)
        out.append(m.group(0))
        pos = m.end()
    plain(text[pos:], pos)
    if not removed:
        return text
    for c in calls:
        c["offset"] -= sum(n for end, n in removed if end <= c["offset"])
    return "".join(out)


def drop_repeat(text: str, tools: list[dict] | None = None) -> str:
    """Text written again after a tool call keeps one copy: some models wrote their answer, called a tool (mostly
    `suggest_replies`) and wrote it again, word for word or nearly (evals; UI audit 2026-12-05). `tools[].offset`
    says where the calls sit in `text`; text after a call that is mostly found before it is dropped. Without
    offsets, trailing paragraphs that repeat the ones just before them, word for word, are dropped."""
    offs = [c.get("offset") for c in tools or []]
    offsets = sorted({o for o in offs if isinstance(o, int) and 0 < o < len(text)})
    for o in offsets:
        tail = text[o:]
        if len(tail.strip()) >= REPEAT_MIN_CHARS and repeat_share(tail, text[:o]) >= REPEAT_COVERAGE:
            return text[:o].rstrip()
    paras = text.split("\n\n")
    norm = [" ".join(p.split()) for p in paras]
    for k in range(len(paras) // 2, 0, -1):
        if norm[-k:] == norm[-2 * k : -k] and any(norm[-k:]):
            return "\n\n".join(paras[:-k]).strip()
    return text


# ---------------------------------------------------------------------------------------------- walkthrough steps
WALK_LABELS = {"next": "Next", "prev": "Back", "exit": "End walkthrough"}  # chat_send `walkthrough` without text
_TYPED_WALK = {
    "next": "next", "next step": "next", "continue": "next", "go on": "next", "next please": "next",
    "back": "prev", "previous": "prev", "previous step": "prev", "go back": "prev",
    "stop": "exit", "exit": "exit", "end walkthrough": "exit", "end the walkthrough": "exit",
    "stop the walkthrough": "exit",
}  # fmt: skip


def typed_walk(text: str) -> str | None:
    """A message that is just a step control in words ("next", "Back", "end walkthrough"): its action, else None."""
    t = " ".join((text or "").lower().replace("→", " ").split()).strip(" .!›>")
    return _TYPED_WALK.get(t)


def walk_move(d: Deps, action: str | None) -> None:
    """The learner's Next / Back / End on an active walkthrough moves the step now, on the server: the turn is that
    step whether or not the model calls `walkthrough_step` (and a call with another number is corrected). Next on
    the last step, and End, finish it ("end": `walkthrough_step` is refused)."""
    wt = d.walkthrough or {}
    if action not in ("next", "prev", "exit") or not wt.get("active"):
        return
    try:
        step = max(1, int(wt.get("step") or 1))
        total = max(step, int(wt.get("total") or step))
    except (TypeError, ValueError):
        return
    d.walk_action = action
    if action == "exit" or (action == "next" and step >= total):
        d.walkthrough = {"active": False, "step": step, "total": total}
        d.walk_forced = "end"
        return
    new = step + 1 if action == "next" else max(1, step - 1)
    d.walkthrough = {"active": True, "step": new, "total": total}
    if new == step and wt.get("title"):
        d.walkthrough["title"] = wt["title"]
    d.walk_forced = d.step_marked = new


def walk_note(d: Deps) -> str:
    """The walkthrough part of the instructions: where it stands and what this turn must do."""
    wt = d.walkthrough or {}
    step, total = wt.get("step"), wt.get("total")
    replies = '`suggest_replies` last (not "Next" or "Back": the step controls offer them)'
    if d.walk_forced == "end" and d.walk_action == "next":
        return (f"Walkthrough state: the learner pressed Next on the last step ({step} of {total}): finish it now as "
                "the skill says (the idea to keep in one or two sentences, `walkthrough_end`, the closing suggested "
                "replies). No new step.")  # fmt: skip
    if d.walk_forced == "end":
        return (f"Walkthrough state: the learner ended the walkthrough at step {step} of {total}: call "
                "`walkthrough_end` and `clear_annotations`, and say in one line where you stopped.")  # fmt: skip
    if isinstance(d.walk_forced, int):
        how = "pressed Next" if d.walk_action == "next" else "pressed Back (show it again, from another angle)"
        return (f"Walkthrough state: step {step} of {total}. The learner {how}, so this turn is step {step}: "
                f"`navigate` to its passage, `highlight` its key sentence, explain briefly, `walkthrough_step` "
                f"({step} of {total}, with its title), one check question, then {replies}. Then stop.")  # fmt: skip
    title = f" ({wt['title']})" if wt.get("title") else ""
    if not wt.get("active"):
        return f"Walkthrough state: ended at step {step} of {total}{title}."
    return (f"Walkthrough state: step {step} of {total}{title}. The learner is still on this step: answer them and "
            f"stay on it (if you call `walkthrough_step`, it is step {step}); {replies}.")  # fmt: skip


def clean_title(s: str) -> str:
    """The memory model's chat title: one line, no quotes or final period, at most 8 words and 60 characters."""
    t = " ".join((s or "").strip().splitlines()[0].split()) if (s or "").strip() else ""
    t = t.removeprefix("Title:").strip().strip("\"'“”‘’*`").rstrip(".").strip()
    words = t.split()
    if not words:
        return ""
    t = " ".join(words[:8])
    return t if len(t) <= 60 else t[:59].rsplit(" ", 1)[0] + "…"


def reasoning_effort(spec: str, model: str) -> str | None:
    """`LEARNHUB_TUTOR_REASONING` for one model: "low" applies to every model; "<id>=low,<id>=high" per model."""
    spec = (spec or "").strip()
    if not spec:
        return None
    if "=" not in spec:
        return spec
    for item in spec.split(","):
        k, _, v = item.partition("=")
        if k.strip() == model and v.strip():
            return v.strip()
    return None


REPLAYED = ("chat_delta", "chat_tool", "chat_steer", "chat_user")  # the running turn's events kept for chat_sync


def _merged(events: list[dict], since: int) -> list[dict]:
    """The events after `since`, consecutive chat_delta joined into one (carrying the last one's seq)."""
    out: list[dict] = []
    for e in events:
        if e["payload"]["seq"] <= since:
            continue
        last = out[-1] if out else None
        if e["type"] == "chat_delta" and last is not None and last["type"] == "chat_delta":
            last["payload"] = {**e["payload"], "text": last["payload"]["text"] + e["payload"]["text"]}
        else:
            out.append({"type": e["type"], "payload": dict(e["payload"])})
    return out


def _valid_chat_id(s: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", s))


def _since_steer(steering: Steering) -> int:
    """Where in the turn's text chunks the assistant message being written starts (after the last steer)."""
    return steering.taken[-1].text_at if steering.taken else 0


def _steer_prompt(m: dict) -> str:
    """What the model reads of a message sent while it was answering (steering.py)."""
    t = "[The learner sent this while you were answering. Take it into account from here.]\n" + m["text"]
    for q in m.get("quotes") or []:
        t += "\n" + fence(q.get("quote", ""), kind="quote", source=q.get("source"), page=q.get("page"))
    return t


def _public(m: dict) -> dict:
    return {k: v for k, v in m.items() if k not in ("type", "view_state")}


def _mark_cut(chat: chatmod.Chat, cut: dict) -> None:
    """The learner talked over a finished answer while it was still being spoken: store it as stopped, with what
    they heard (`spoken`), as if the turn had been stopped there."""
    for m in reversed(chat.messages):
        if m.get("role") == "assistant" and m.get("turn_id") == cut["turn_id"]:
            if not m.get("stopped"):
                m["stopped"], m["spoken"] = True, cut["spoken"]
            return


def _clean_voice(v) -> dict | None:
    """chat_send `voice` (the voice worker): {call?: {id, mode, provider, started}, asr?: {provider, lang?,
    confidence?}, model?} or true. None when absent."""
    if v is True:
        return {"on": True}
    if not isinstance(v, dict):
        return None
    out: dict = {"on": True}
    if isinstance(v.get("asr"), dict):
        out["asr"] = {k: v["asr"][k] for k in ("provider", "lang", "confidence") if k in v["asr"]}
    if isinstance(v.get("call"), dict):
        out["call"] = {k: str(v["call"][k])[:80] for k in ("id", "mode", "provider", "started") if k in v["call"]}
    if isinstance(v.get("model"), str):
        out["model"] = v["model"][:120]
    if v.get("reasoning") in ("off", "minimal", "low", "medium", "high"):
        out["reasoning"] = v["reasoning"]
    return out


def _clean_quote(q: dict) -> dict:
    out = {
        k: q.get(k)
        for k in ("source", "page", "quote", "prefix", "suffix", "anchor", "message_id")
        if q.get(k) is not None
    }
    if q.get("from") == "tutor":  # a part of one of the tutor's own answers, not a book passage
        out = {"from": "tutor", **{k: out[k] for k in ("quote", "message_id") if k in out}}
    if isinstance(out.get("quote"), str):
        out["quote"] = out["quote"][:4000]
    return out


def _commit_summary(actions: list[str], title: str) -> str:
    if not actions:
        return f"chat: {title}"
    uniq = list(dict.fromkeys(actions))
    s = ", ".join(uniq[:4]) + (f", +{len(uniq) - 4} more" if len(uniq) > 4 else "")
    return s


def _error_text(e: Exception) -> str:
    msg = str(e) or type(e).__name__
    status = getattr(e, "status_code", None)
    if status == 401:
        return "The model provider rejected the API key (401). Check OPENROUTER_API_KEY."
    if status == 402:
        return "The model provider says the account is out of credit (402)."
    return f"{type(e).__name__}: {msg}"[:500]
