"""Cost ledger with daily and monthly caps: `<data_dir>/costs.jsonl`, one line per model run (decision 0016).

Line: {at, project, chat?, turn?, kind: turn|memory|compact, model, requests, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens?, cost, cost_source: provider|estimate|mixed, partial?}; `partial`: the
       run ended without a result (an error, a timeout, a stop), so only the responses it got are counted
"""

from __future__ import annotations

import json
import threading
from datetime import UTC, datetime
from pathlib import Path

from ..util import now_iso


class CostCapReached(Exception):
    pass


class Ledger:
    def __init__(self, path: Path, daily_cap: float, monthly_cap: float):
        self.path = path
        self.daily_cap = daily_cap
        self.monthly_cap = monthly_cap
        self.lock = threading.Lock()

    def add(self, entry: dict) -> dict:
        entry = {"at": now_iso(), **entry}
        with self.lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return entry

    def totals(self) -> dict:
        now = datetime.now(UTC)
        day, month = now.strftime("%Y-%m-%d"), now.strftime("%Y-%m")
        today = this_month = 0.0
        try:
            with self.lock, self.path.open(encoding="utf-8") as f:
                for line in f:
                    try:
                        e = json.loads(line)
                    except ValueError:
                        continue
                    at, cost = str(e.get("at", "")), float(e.get("cost") or 0)
                    if at.startswith(month):
                        this_month += cost
                        if at.startswith(day):
                            today += cost
        except FileNotFoundError:
            pass
        return {
            "today": round(today, 4),
            "month": round(this_month, 4),
            "daily_cap": self.daily_cap,
            "monthly_cap": self.monthly_cap,
        }

    def check(self) -> None:
        t = self.totals()
        if self.daily_cap > 0 and t["today"] >= self.daily_cap:
            raise CostCapReached(
                f"Daily cost cap reached (${t['today']:.2f} of ${self.daily_cap:.2f}). "
                "Raise LEARNHUB_COST_CAP_DAILY_USD or wait until tomorrow (UTC)."
            )
        if self.monthly_cap > 0 and t["month"] >= self.monthly_cap:
            raise CostCapReached(
                f"Monthly cost cap reached (${t['month']:.2f} of ${self.monthly_cap:.2f}). "
                "Raise LEARNHUB_COST_CAP_MONTHLY_USD or wait until next month."
            )


def run_cost(
    messages,
    usage,
    price_in: float,
    price_out: float,
    cache_read: float | None = None,
    cache_write: float | None = None,
) -> tuple[float, str]:
    """Cost of one run, per model response: what the provider reported (OpenRouter puts it in provider_details),
    else an estimate from the catalog prices per million tokens. Input tokens read from or written to the prompt
    cache (`input_tokens` counts them too, as the OpenAI usage does) are priced at `cache_read`/`cache_write` (Venice's
    catalog lists them), else at Anthropic's ratios: a read at 0.1x the input price, a 5-minute write at 1.25x. A
    reported 0 for a response with tokens counts as
    missing (OpenRouter sometimes reports 0 for Kimi; pydantic-ai drops a 0 from provider_details), so the caps
    stay accurate. Without any responses (a run that failed before its first one), `usage` is estimated.
    cost_source: provider | estimate | mixed."""
    from pydantic_ai.messages import ModelResponse

    def estimate(u) -> float:
        i, o = getattr(u, "input_tokens", 0) or 0, getattr(u, "output_tokens", 0) or 0
        cr = min(getattr(u, "cache_read_tokens", 0) or 0, i)
        cw = min(getattr(u, "cache_write_tokens", 0) or 0, i - cr)
        read = cache_read if cache_read is not None else price_in * 0.1
        write = cache_write if cache_write is not None else price_in * 1.25
        return (cr * read + cw * write + (i - cr - cw) * price_in + o * price_out) / 1e6

    total, how = 0.0, set()
    for m in messages:
        if not isinstance(m, ModelResponse):
            continue
        c = (m.provider_details or {}).get("cost")
        tokens = (m.usage.input_tokens or 0) + (m.usage.output_tokens or 0)
        if c is not None and (float(c) > 0 or not tokens):
            total += float(c)
            how.add("provider")
        elif tokens:
            total += estimate(m.usage)
            how.add("estimate")
    if not how:
        return round(estimate(usage), 6) if usage is not None else 0.0, "estimate"
    return round(total, 6), how.pop() if len(how) == 1 else "mixed"


def responses_usage(responses) -> dict:
    """Token totals of some model responses (a run that ended without a result: errored, timed out, stopped)."""
    out = {"requests": 0, "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0}
    for r in responses:
        out["requests"] += 1
        out["input_tokens"] += r.usage.input_tokens or 0
        out["output_tokens"] += r.usage.output_tokens or 0
        out["cache_read_tokens"] += r.usage.cache_read_tokens or 0
        out["cache_write_tokens"] += r.usage.cache_write_tokens or 0
    return out
