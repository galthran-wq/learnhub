"""The reverse proxy to notebook sessions: `/api/p/<project>/nb/<session>/…` -> the session's marimo server.

The caller (main.py) has checked the learner's login. Here: the session's own bearer token is added (marimo accepts
`Authorization: Bearer` on HTTP and on the WebSocket handshake), and the learner's credentials never go on: no
Cookie, no Authorization, no Origin to the sandbox, no Set-Cookie back. marimo runs with `--base-url` set to the
proxied prefix, so paths are forwarded unchanged. A GPU session's marimo is on a RunPod pod: the same, over https
through RunPod's proxy (`NbSession.upstream`); with no Origin sent, marimo's WebSocket origin check passes.
"""

from __future__ import annotations

import asyncio
import contextlib

import anyio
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
CLOSE_TIMEOUT = 5.0  # seconds for closing both ends of a proxied WebSocket
# the editor is embedded by the web app only (main.py passes frame-ancestors <the app's origin>)
FRAME = "frame-ancestors 'none'"
# marimo's rough edges in learnhub, hidden in the editor page: the "Missing packages -> Install" alert (the sandbox has
# no internet; only the preinstalled packages exist) and the notebook's file name / path in the header (the tab has
# the title). Selectors from marimo 0.26.1's frontend (pinned in the sandbox image and the dev dependencies).
EDITOR_CSS = (
    '<style id="learnhub-nb">'
    ".fixed.top-5.left-12.z-200.pointer-events-none{display:none!important}"
    "#filename-input,.filename-input,[data-testid=filename-input]{display:none!important}"
    "</style>"
)


class Proxy:
    def __init__(self, host: str):
        self.host = host
        self.client = httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(60.0, connect=5.0, read=None))

    def upstream(self, sess: NbSession, path: str, query: str, ws: bool = False) -> str:
        base = sess.upstream or f"http://{self.host}:{sess.port}"  # a GPU session: https://<pod>-8100.proxy.runpod.net
        if ws:
            base = "ws" + base[4:]  # http -> ws, https -> wss
        url = f"{base}{sess.base_url}/{path}"
        return url + (f"?{query}" if query else "")

    async def http(self, sess: NbSession, path: str, request: Request, frame: str = FRAME) -> Response:
        headers = {k: v for k, v in request.headers.items() if k.lower() not in DROP_IN}
        headers["authorization"] = f"Bearer {sess.token}"
        page = path == "" and request.method == "GET"  # the editor page: gets EDITOR_CSS
        if page:
            headers["accept-encoding"] = "identity"
        req = self.client.build_request(
            request.method, self.upstream(sess, path, request.url.query), headers=headers,
            content=request.stream() if request.method not in ("GET", "HEAD") else None,
        )  # fmt: skip
        req.headers.pop("cookie", None)  # httpx's jar keeps what marimo set: never send it on (other sessions)
        try:
            r = await self.client.send(req, stream=True)
        except httpx.HTTPError as e:
            return Response(f"notebook session unreachable ({type(e).__name__})", status_code=502)
        out = {}
        for k, v in r.headers.multi_items():
            if k.lower() not in DROP_OUT:
                out[k] = v
        out["content-security-policy"] = frame
        out["x-content-type-options"] = "nosniff"
        out.setdefault("cache-control", "no-cache")
        if page and r.status_code == 200 and r.headers.get("content-type", "").startswith("text/html") \
                and "content-encoding" not in r.headers:  # fmt: skip
            try:
                html = (await r.aread()).decode("utf-8", "replace")
            finally:
                await r.aclose()
            html = html.replace("</head>", EDITOR_CSS + "</head>", 1)
            out.pop("content-type", None)
            return Response(html, status_code=200, headers=out, media_type="text/html; charset=utf-8")
        if "content-length" in r.headers:  # raw bytes are forwarded as they came (still encoded)
            out["content-length"] = r.headers["content-length"]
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
            # The cleanup runs to its end even when this handler is being cancelled (the server shutting down, a
            # test client closing): shielded, bounded. asyncio.wait, not gather: a gather cancelled here re-raises
            # the pumps' own CancelledError, which an anyio cancel scope doesn't take for its own and lets escape.
            with anyio.CancelScope(shield=True), anyio.move_on_after(CLOSE_TIMEOUT):
                await asyncio.wait(tasks)
                for t in tasks:
                    if not t.cancelled():
                        t.exception()  # retrieved: a pump that failed (the peer went away) is not an error here
                with contextlib.suppress(Exception):
                    await upstream.close()
                with contextlib.suppress(Exception, WebSocketDisconnect, ConnectionClosed):
                    await client.close()

    async def close(self) -> None:
        await self.client.aclose()
