"""The worker's connection to the learnhub api: the project WebSocket (contract 11), as device `voice-worker`.

The worker sends `chat_send` / `chat_stop` like a chat panel and receives the chat events the server broadcasts to
every connection of the project. It authenticates with LEARNHUB_VOICE_WORKER_TOKEN (server voice.py).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
from collections.abc import Callable
from typing import Any

import websockets

log = logging.getLogger("lhvoice.api")


class ApiError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code, self.message = code, message


class Learnhub:
    def __init__(self, base_url: str, token: str, project: str, device: str = "voice-worker"):
        # the token goes in the Authorization header, never in the URL (URLs end up in access logs)
        self.url = base_url.rstrip("/").replace("http", "ws", 1) + f"/api/p/{project}/ws"
        self.headers = {"Authorization": f"Bearer {token}"}
        self.project, self.device = project, device
        self.ws = None
        self.waiting: dict[str, asyncio.Future] = {}
        self.listeners: list[Callable[[str, dict], None]] = []
        self.reader: asyncio.Task | None = None
        self.closed = asyncio.Event()

    async def connect(self) -> None:
        self.ws = await websockets.connect(
            self.url, additional_headers=self.headers, max_size=8 * 2**20, ping_interval=20
        )
        self.reader = asyncio.create_task(self._read())
        await self.request("hello", {"device": self.device, "kind": "voice-worker"})

    async def close(self) -> None:
        if self.ws is not None:
            with contextlib.suppress(Exception):
                await self.ws.close()
        if self.reader:
            self.reader.cancel()

    def on_event(self, fn: Callable[[str, dict], None]) -> Callable[[], None]:
        self.listeners.append(fn)
        return lambda: self.listeners.remove(fn) if fn in self.listeners else None

    async def request(self, type_: str, payload: dict, timeout: float = 30.0) -> Any:
        rid = "v_" + secrets.token_hex(6)
        fut = asyncio.get_running_loop().create_future()
        self.waiting[rid] = fut
        try:
            await self.ws.send(json.dumps({"id": rid, "type": type_, "payload": payload}))
            msg = await asyncio.wait_for(fut, timeout)
        finally:
            self.waiting.pop(rid, None)
        if msg.get("ok"):
            return msg.get("result")
        err = msg.get("error") or {}
        raise ApiError(err.get("code", "error"), err.get("message", ""))

    async def _read(self) -> None:
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                mid = msg.get("id") or ""
                if "ok" in msg and "type" not in msg:
                    fut = self.waiting.get(mid)
                    if fut and not fut.done():
                        fut.set_result(msg)
                    continue
                if mid:  # a request to this device (client tools are never routed here): refuse
                    await self.ws.send(
                        json.dumps(
                            {"id": mid, "ok": False, "error": {"code": "unsupported", "message": "voice worker"}}
                        )
                    )
                    continue
                for fn in list(self.listeners):
                    try:
                        fn(msg.get("type", ""), msg.get("payload") or {})
                    except Exception:
                        log.exception("listener failed")
        except Exception as e:
            log.warning("api socket closed: %s", e)
        finally:
            self.closed.set()
            for fut in self.waiting.values():
                if not fut.done():
                    fut.set_exception(ApiError("closed", "api socket closed"))

    async def view_of(self, device: str) -> dict | None:
        """The reading device's last pushed view_state (contract 11), from the hub's device list."""
        devs = await self.request("devices", {}, timeout=5)
        best = None
        for d in devs or []:
            ok = d.get("device") == device and isinstance(d.get("view_state"), dict)
            if ok and (best is None or not str(d.get("kind") or "").endswith("-panel")):
                best = d
        return best["view_state"] if best else None

    async def usage(self, **entry) -> dict | None:
        try:
            return await self.request("voice_usage", entry, timeout=10)
        except Exception as e:
            log.warning("voice_usage failed: %s", e)
            return None
