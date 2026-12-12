"""The notebook host: marimo's editor and notebook outputs are served from their own origin, never the app's.

Script in a notebook output (or the editor itself) runs on `LEARNHUB_NOTEBOOK_ORIGIN` (e.g.
`https://nb.learnhub.5.9.39.154.sslip.io`), so it can't call the api with the learner's cookie: that cookie is
host-only on the app's host and the notebook host answers nothing but the notebook proxy.

- `NbHostGuard` (ASGI, outermost): on the notebook host only `/api/p/<p>/nb/<session>…` is reachable (anything else is
  404 / a refused WebSocket); on any other host those paths are 404. Without a notebook origin the proxy is off.
- Capabilities: the app api mints a token (60 s, single use) bound to the project, the notebook session and the
  learner's login session (`Capabilities.mint`). The iframe loads `<origin>/api/p/<p>/nb/<session>/?token=…`; the
  notebook host redeems it, sets its own host-only HttpOnly cookie scoped to that session's path and redirects to the
  same URL without the token. Every later request (HTTP and WebSocket) carries that cookie; it is valid while the
  login session lives (logout or revoking the device ends it) and for at most `COOKIE_SECONDS`.
- Tokens and cookies are HMAC-signed with a key made at start: an api restart ends every notebook session anyway.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

from starlette.types import ASGIApp, Receive, Scope, Send

TOKEN_SECONDS = 60
COOKIE_SECONDS = 12 * 3600
COOKIE = "lh_nb"
NB_PATH = re.compile(r"^/api/p/([^/]+)/nb/([^/]+)(?:/.*)?$")


def origin_of(url: str) -> str:
    """`https://host[:port]` of a URL (lowercase, no path); "" for an empty or bad one."""
    u = urlsplit((url or "").strip())
    if u.scheme not in ("http", "https") or not u.netloc:
        return ""
    return f"{u.scheme}://{u.netloc.lower()}"


@dataclass
class Grant:
    project: str
    session: str  # the notebook session
    login: str  # the learner's login session id
    app_origin: str  # who may frame the editor (CSP frame-ancestors)
    expires: float


class Capabilities:
    def __init__(self, key: bytes | None = None):
        self.key = key or secrets.token_bytes(32)
        self.used: dict[str, float] = {}  # token nonce -> expiry (single use)

    def _sign(self, payload: dict) -> str:
        body = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).rstrip(b"=")
        sig = base64.urlsafe_b64encode(hmac.new(self.key, body, hashlib.sha256).digest()).rstrip(b"=")
        return f"{body.decode()}.{sig.decode()}"

    def _open(self, value: str, kind: str) -> dict | None:
        try:
            body, sig = (value or "").split(".", 1)
            want = base64.urlsafe_b64encode(hmac.new(self.key, body.encode(), hashlib.sha256).digest()).rstrip(b"=")
            if not hmac.compare_digest(want.decode(), sig):
                return None
            p = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        except (ValueError, TypeError):
            return None
        if not isinstance(p, dict) or p.get("k") != kind or not isinstance(p.get("e"), int | float):
            return None
        return p if p["e"] > time.time() else None

    def mint(self, project: str, session: str, login: str, app_origin: str) -> str:
        """A one-time token for the iframe's first request, valid for TOKEN_SECONDS."""
        return self._sign({"k": "t", "p": project, "s": session, "l": login, "a": app_origin,
                           "e": int(time.time()) + TOKEN_SECONDS, "n": secrets.token_hex(12)})  # fmt: skip

    def redeem(self, token: str, project: str, session: str) -> tuple[str, Grant] | None:
        """A token for this project and session, not used before -> (the cookie value, its grant)."""
        p = self._open(token, "t")
        if p is None or p.get("p") != project or p.get("s") != session:
            return None
        now = time.time()
        self.used = {n: e for n, e in self.used.items() if e > now}
        if p["n"] in self.used:
            return None
        self.used[p["n"]] = p["e"]
        exp = int(now) + COOKIE_SECONDS
        cookie = self._sign({"k": "c", "p": project, "s": session, "l": p["l"], "a": p["a"], "e": exp})
        return cookie, Grant(project, session, p["l"], p["a"], exp)

    def check(self, cookie: str | None, project: str, session: str) -> Grant | None:
        p = self._open(cookie or "", "c")
        if p is None or p.get("p") != project or p.get("s") != session:
            return None
        return Grant(project, session, p["l"], p["a"], p["e"])


def _host(scope: Scope) -> str:
    for k, v in scope.get("headers") or []:
        if k == b"host":
            return v.decode("latin-1").lower()
    return ""


class NbHostGuard:
    """Splits the app's host from the notebook host (see the module doc). `nb_origin()` is read per request so tests
    can change the setting on a running app."""

    def __init__(self, app: ASGIApp, nb_origin):
        self.app = app
        self.nb_origin = nb_origin

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        origin = self.nb_origin()
        nb_host = urlsplit(origin).netloc if origin else None
        on_nb = nb_host is not None and _host(scope) == nb_host
        is_nb_path = bool(NB_PATH.match(scope.get("path", "")))
        if is_nb_path == on_nb:
            await self.app(scope, receive, send)
            return
        msg = ("not found on the notebook host" if on_nb else
               "notebooks are served on the notebook host" if nb_host else
               "notebooks need LEARNHUB_NOTEBOOK_ORIGIN (the notebook host)")  # fmt: skip
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 4404, "reason": msg})
            return
        body = json.dumps({"detail": msg}).encode()
        await send({"type": "http.response.start", "status": 404, "headers": [
            (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
            (b"x-content-type-options", b"nosniff"), (b"cache-control", b"no-store")]})  # fmt: skip
        await send({"type": "http.response.body", "body": body})
