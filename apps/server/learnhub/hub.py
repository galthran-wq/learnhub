"""The live channel: one WebSocket per project, `{id, type, payload}` envelope (decisions 0003, 0020).

Requests carry an id and get exactly one reply: `{id, ok: true, result}` or `{id, ok: false, error: {code, message}}`.
Events have an empty id and get no reply. Both directions use the same shapes, so the server can send a request to
one device (a client tool call) and await its reply.
"""

from __future__ import annotations

import asyncio
import contextlib
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

from .util import iso

SEND_TIMEOUT = 5.0  # seconds


class ToolError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


@dataclass
class Conn:
    ws: WebSocket
    project: str
    session_id: str
    id: str = field(default_factory=lambda: "conn_" + secrets.token_hex(6))
    device: str | None = None
    kind: str | None = None
    view_state: dict | None = None
    connected_at: float = field(default_factory=time.time)
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def public(self) -> dict:
        return {
            "connection": self.id,
            "device": self.device,
            "kind": self.kind,
            "view_state": self.view_state,
            "connected_at": iso(self.connected_at),
        }

    async def send(self, msg: dict) -> bool:
        try:
            async with asyncio.timeout(SEND_TIMEOUT), self.send_lock:
                await self.ws.send_json(msg)
            return True
        except Exception:
            with contextlib.suppress(Exception):
                await self.ws.close(code=1011)
            return False


Handler = Callable[[Conn, dict], Awaitable[Any]]


class Hub:
    def __init__(self) -> None:
        self.conns: dict[str, dict[str, Conn]] = {}  # project -> connection id -> Conn
        self.waiting: dict[str, asyncio.Future] = {}  # request id -> reply future (server-originated requests)
        self.handlers: dict[str, Handler] = {
            "hello": self._hello,
            "view_state": self._view_state,
            "ping": self._ping,
            "devices": self._devices,
            "route": self._route,
        }

    def on(self, type_: str, handler: Handler) -> None:
        """Register a handler for a client -> server request type (e.g. chat_send in M5)."""
        self.handlers[type_] = handler

    # connections -----------------------------------------------------------
    def add(self, conn: Conn) -> None:
        self.conns.setdefault(conn.project, {})[conn.id] = conn

    async def remove(self, conn: Conn) -> None:
        self.conns.get(conn.project, {}).pop(conn.id, None)
        await self.presence(conn.project)

    def devices(self, project: str) -> list[dict]:
        return [c.public() for c in self.conns.get(project, {}).values()]

    def find(self, project: str, target: str) -> Conn | None:
        """Exactly one connection for a request: by connection id, or by device name.

        Several connections can share a device name (on the iPad, the native app connects with `kind: "ipad"` and
        its web panels with `kind: "ipad-panel"`). A request goes to one of them only, so a tool never runs twice:
        a connection whose kind isn't a panel (`*-panel`) wins, then the most recent one.
        """
        conns = self.conns.get(project, {})
        if target in conns:
            return conns[target]
        named = [c for c in conns.values() if c.device == target]
        if not named:
            return None
        return max(named, key=lambda c: (not (c.kind or "").endswith("-panel"), c.connected_at))

    # sending ---------------------------------------------------------------
    async def broadcast(self, project: str, type_: str, payload: dict, exclude: str | None = None) -> None:
        msg = {"id": "", "type": type_, "payload": payload}
        conns = [c for c in self.conns.get(project, {}).values() if c.id != exclude]
        await asyncio.gather(*(c.send(msg) for c in conns))

    async def presence(self, project: str) -> None:
        await self.broadcast(project, "presence", {"devices": self.devices(project)})

    async def request(self, project: str, target: str, type_: str, payload: dict, timeout: float = 15.0) -> Any:
        """Send a request to one connected device and await its result (client tools)."""
        conn = self.find(project, target)
        if conn is None:
            raise ToolError("no_reader", "no reader connected")
        rid = "srv_" + secrets.token_hex(8)
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self.waiting[rid] = fut
        try:
            if not await conn.send({"id": rid, "type": type_, "payload": payload}):
                raise ToolError("no_reader", "no reader connected")
            reply = await asyncio.wait_for(fut, timeout)
        except TimeoutError as e:
            raise ToolError("timeout", f"{type_}: no reply from {target} within {timeout:g}s") from e
        finally:
            self.waiting.pop(rid, None)
        if reply.get("ok"):
            return reply.get("result")
        err = reply.get("error") or {}
        raise ToolError(err.get("code", "error"), err.get("message", "client error"))

    # receiving -------------------------------------------------------------
    async def handle(self, conn: Conn, msg: Any) -> None:
        if not isinstance(msg, dict):
            await conn.send({"id": "", "ok": False, "error": {"code": "bad_message", "message": "expected an object"}})
            return
        mid = msg.get("id") or ""
        if "ok" in msg and "type" not in msg:  # a reply to a server-originated request
            fut = self.waiting.get(mid)
            if fut and not fut.done():
                fut.set_result(msg)
            return
        type_ = msg.get("type")
        handler = self.handlers.get(type_) if isinstance(type_, str) else None
        payload = msg.get("payload") or {}
        if handler is None:
            if mid:
                await conn.send(
                    {"id": mid, "ok": False, "error": {"code": "unknown_type", "message": f"unknown type {type_!r}"}}
                )
            return
        try:
            result = await handler(conn, payload if isinstance(payload, dict) else {})
            reply = {"id": mid, "ok": True, "result": result if result is not None else {}}
        except ToolError as e:
            reply = {"id": mid, "ok": False, "error": {"code": e.code, "message": e.message}}
        except Exception as e:  # never kill the socket over one bad message
            reply = {"id": mid, "ok": False, "error": {"code": "internal", "message": str(e)}}
        if mid:
            await conn.send(reply)

    async def run(self, conn: Conn) -> None:
        """Read loop: each request runs as its own task, so a slow `route` doesn't block replies."""
        tasks: set[asyncio.Task] = set()
        try:
            while True:
                msg = await conn.ws.receive_json()
                t = asyncio.create_task(self.handle(conn, msg))
                tasks.add(t)
                t.add_done_callback(tasks.discard)
        except Exception:
            pass
        finally:
            for t in tasks:
                t.cancel()
            with contextlib.suppress(Exception):
                await asyncio.gather(*tasks, return_exceptions=True)
            await self.remove(conn)

    # built-in request types ---------------------------------------------------
    async def _hello(self, conn: Conn, p: dict) -> dict:
        conn.device = str(p.get("device") or conn.id)[:100]
        conn.kind = str(p["kind"])[:40] if p.get("kind") else None
        await self.presence(conn.project)
        return {"connection": conn.id, "project": conn.project, "devices": self.devices(conn.project)}

    async def _view_state(self, conn: Conn, p: dict) -> dict:
        conn.view_state = p
        return {}

    async def _ping(self, conn: Conn, p: dict) -> dict:
        return {"pong": True}

    async def _devices(self, conn: Conn, p: dict) -> list[dict]:
        return self.devices(conn.project)

    async def _route(self, conn: Conn, p: dict) -> Any:
        """Forward a request to another device: {to, type, payload, timeout?} -> that device's result."""
        to, type_ = p.get("to"), p.get("type")
        if not isinstance(to, str) or not isinstance(type_, str):
            raise ToolError("bad_request", "route needs `to` and `type`")
        timeout = float(p.get("timeout") or 15)
        return await self.request(conn.project, to, type_, p.get("payload") or {}, timeout=min(timeout, 120))
