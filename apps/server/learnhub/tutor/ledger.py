"""Cost ledger with daily and monthly caps: `<data_dir>/costs.jsonl`, one line per model run (decision 0016).

Line: {at, project, chat?, turn?, kind: turn|memory|compact, model, requests, input_tokens, output_tokens,
       cache_read_tokens, cost, cost_source: provider|estimate}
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


def run_cost(messages, usage, price_in: float, price_out: float) -> tuple[float, str]:
    """Cost of one run: what the provider reported (OpenRouter puts it in provider_details), else genai-prices,
    else an estimate from the configured prices per million tokens."""
    from pydantic_ai.messages import ModelResponse

    reported, any_reported = 0.0, False
    for m in messages:
        if isinstance(m, ModelResponse):
            c = (m.provider_details or {}).get("cost")
            if c is not None:
                reported += float(c)
                any_reported = True
    if any_reported:
        return round(reported, 6), "provider"
    if getattr(usage, "cost", None) is not None:
        return round(float(usage.cost), 6), "genai-prices"
    est = (usage.input_tokens or 0) * price_in / 1e6 + (usage.output_tokens or 0) * price_out / 1e6
    return round(est, 6), "estimate"
