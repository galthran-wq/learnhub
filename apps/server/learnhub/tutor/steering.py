"""Steering: what the learner sends while the tutor is still answering (contract 11 §Steering).

A `chat_send` for a chat whose turn is running doesn't start a turn: its user message is offered to the turn's
`Steering`. Before each model request the agent's history processor (`take`) appends the waiting messages to the
history, as user prompts marked `metadata={"steer": <message id>}`, so the model reads them at its next step, between
the tool results it is waiting for and whatever it says next. The turn records where each one came in (how much
text and how many tool lines were already produced), and the chat file stores the turn split at those points:
assistant, steer, assistant, … so the history reads in the order things happened.

Once the run has made its last request, `close` refuses later steers and hands back the ones never taken: the
client sends them as a turn of their own (or puts them back in the composer after a stop or an error).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from pydantic_ai import RunContext
from pydantic_ai.messages import ModelMessage, ModelRequest, UserPromptPart

STEER = "steer"


@dataclass
class Taken:
    message: dict  # the stored user message (`steer: true`)
    text_at: int  # how many text chunks the turn had produced when the model read it
    tools_at: int  # how many tool lines


@dataclass
class Steering:
    prompt: Callable[[dict], str]  # the stored user message -> what the model reads
    # (message) -> (text chunks so far, tool lines so far); called as the run takes a message, broadcasts it
    on_take: Callable[[dict], Awaitable[tuple[int, int]]] | None = None
    inbox: list[dict] = field(default_factory=list)
    taken: list[Taken] = field(default_factory=list)
    closed: bool = False

    def offer(self, message: dict) -> bool:
        if self.closed:
            return False
        self.inbox.append(message)
        return True

    async def take(self, messages: list[ModelMessage]) -> list[ModelMessage]:
        while self.inbox and not self.closed:
            m = self.inbox.pop(0)
            messages.append(ModelRequest(parts=[UserPromptPart(content=self.prompt(m))], metadata={STEER: m["id"]}))
            text_at, tools_at = await self.on_take(m) if self.on_take else (0, 0)
            self.taken.append(Taken(m, text_at, tools_at))
        return messages

    def close(self) -> list[dict]:
        self.closed = True
        unused, self.inbox = self.inbox, []
        return unused


# Async: a sync processor would run on a thread, away from the event loop the inbox belongs to.
async def steer_processor(ctx: RunContext, messages: list[ModelMessage]) -> list[ModelMessage]:
    steering = getattr(ctx.deps, "steering", None)
    return messages if steering is None else await steering.take(messages)
