"""The reverse proxy to notebook sessions: `/api/p/<project>/nb/<session>/…` -> the session's marimo server.

The caller (main.py) has checked the learner's login. Here: the session's own bearer token is added (marimo accepts
`Authorization: Bearer` on HTTP and on the WebSocket handshake), and the learner's credentials never go on: no
Cookie, no Authorization, no Origin to the sandbox, no Set-Cookie back. marimo runs with `--base-url` set to the
proxied prefix, so paths are forwarded unchanged.
"""

from __future__ import annotations

import asyncio
import contextlib

import httpx
from fastapi import Request, WebSocket
from starlette.background import BackgroundTask
from starlette.responses import Response, StreamingResponse
from starlette.websockets import WebSocketDisconnect

from .notebooks import NbSession

HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "trailers",
       "transfer-encoding", "upgrade"}  # fmt: skip
DROP_IN = HOP | {"host", "cookie", "authorization", "origin", "referer", "content-length", "x-forwarded-for",
                 "x-forwarded-host", "x-forwarded-proto", "forwarded"}  # fmt: skip
DROP_OUT = HOP | {"set-cookie", "content-length", "server"}
# the editor is embedded by the web app only
FRAME = "frame-ancestors 'self'"


class Proxy:
    def __init__(self, host: str):
        self.host = host
        self.client = httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(60.0, connect=5.0, read=None))

    def upstream(self, sess: NbSession, path: str, query: str, ws: bool = False) -> str:
        url = f"{'ws' if ws else 'http'}://{self.host}:{sess.port}{sess.base_url}/{path}"
        return url + (f"?{query}" if query else "")

    async def http(self, sess: NbSession, path: str, request: Request) -> Response:
        headers = {k: v for k, v in request.headers.items() if k.lower() not in DROP_IN}
        headers["authorization"] = f"Bearer {sess.token}"
        req = self.client.build_request(
            request.method, self.upstream(sess, path, request.url.query), headers=headers,
            content=request.stream() if request.method not in ("GET", "HEAD") else None,
        )  # fmt: skip
        try:
            r = await self.client.send(req, stream=True)
        except httpx.HTTPError as e:
            return Response(f"notebook session unreachable ({type(e).__name__})", status_code=502)
        out = {}
        for k, v in r.headers.multi_items():
            if k.lower() not in DROP_OUT:
                out[k] = v
        if "content-length" in r.headers:  # raw bytes are forwarded as they came (still encoded)
            out["content-length"] = r.headers["content-length"]
        out["content-security-policy"] = FRAME
        out.setdefault("cache-control", "no-cache")
        return StreamingResponse(r.aiter_raw(), status_code=r.status_code, headers=out,
                                 background=BackgroundTask(r.aclose))  # fmt: skip

    async def websocket(self, sess: NbSession, path: str, client: WebSocket, on_traffic) -> None:
        from websockets.asyncio.client import connect
        from websockets.exceptions import ConnectionClosed

        url = self.upstream(sess, path, client.url.query, ws=True)
        protocols = [p.strip() for p in client.headers.get("sec-websocket-protocol", "").split(",") if p.strip()]
        try:
            upstream = await connect(
                url, additional_headers={"Authorization": f"Bearer {sess.token}"}, max_size=None, proxy=None,
                subprotocols=protocols or None, open_timeout=10, ping_interval=20, ping_timeout=60,
            )  # fmt: skip
        except Exception:
            await client.close(code=1011, reason="notebook session unreachable")
            return
        await client.accept(subprotocol=upstream.subprotocol)

        async def down():  # sandbox -> browser
            async for msg in upstream:
                on_traffic()
                if isinstance(msg, bytes):
                    await client.send_bytes(msg)
                else:
                    await client.send_text(msg)

        async def up():  # browser -> sandbox
            while True:
                msg = await client.receive()
                if msg["type"] == "websocket.disconnect":
                    return
                on_traffic()
                if msg.get("bytes") is not None:
                    await upstream.send(msg["bytes"])
                elif msg.get("text") is not None:
                    await upstream.send(msg["text"])

        tasks = [asyncio.create_task(down()), asyncio.create_task(up())]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for t in tasks:
                t.cancel()
            with contextlib.suppress(Exception):
                await asyncio.gather(*tasks, return_exceptions=True)
            with contextlib.suppress(Exception):
                await upstream.close()
            with contextlib.suppress(Exception, WebSocketDisconnect, ConnectionClosed):
                await client.close()

    async def close(self) -> None:
        await self.client.aclose()
