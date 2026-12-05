"""Venice's OpenAI-compatible API for Claude models, with a one-hour prompt-cache breakpoint on the stable prefix.

Venice caches Claude prompts automatically with the default 5-minute TTL, so a learner who reads for more than five
minutes between messages pays the whole prefix again. Venice accepts Anthropic's `cache_control` with
`"ttl": "1h"` on a content block (docs.venice.ai, Prompt Caching; one-hour blocks must come before five-minute
ones, and Venice's own markers follow them). The system message (with the tools before it, Claude's order) is the
part that is the same in every turn, so it carries the one-hour mark; Venice's automatic markers cover the rest.
Writing a one-hour entry costs twice the input price, once an hour; reads cost a tenth.
"""

from __future__ import annotations

from pydantic_ai.models.openai import OpenAIChatModel

ONE_HOUR = {"type": "ephemeral", "ttl": "1h"}


def mark_system_1h(messages: list) -> list:
    """The first system (or developer) message as one text block with a one-hour cache_control."""
    for m in messages:
        if isinstance(m, dict) and m.get("role") in ("system", "developer"):
            c = m.get("content")
            if isinstance(c, str):
                m["content"] = [{"type": "text", "text": c, "cache_control": dict(ONE_HOUR)}]
            elif isinstance(c, list) and c and isinstance(c[-1], dict):
                c[-1]["cache_control"] = dict(ONE_HOUR)
            break
    return messages


class VeniceChatModel(OpenAIChatModel):
    async def _map_messages(self, messages, model_request_parameters, *, model_settings=None):
        out = await super()._map_messages(messages, model_request_parameters, model_settings=model_settings)
        return mark_system_1h(out)
