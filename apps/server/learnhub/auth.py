"""Single-user login (decision 0019): Argon2 password + TOTP, sliding sessions, device tokens.

Plain files in the data dir:
  account.json   {password_hash, totp_secret, totp_last_counter, updated}
  sessions.json  {sessions: [{id, token_sha256, kind, name, created, last_seen, expires, ip, user_agent}]}
Tokens themselves are never stored, only their sha256.
"""

import hashlib
import secrets
import threading
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import HTTPException, Request, WebSocket

from .config import Settings
from .util import iso, now_iso, read_json, write_json

_ph = PasswordHasher()
TOUCH_INTERVAL = 300  # seconds between persisted last_seen/expiry updates


def _sha(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class Session:
    id: str
    kind: Literal["browser", "device"]
    name: str
    created: float
    last_seen: float
    expires: float
    ip: str
    user_agent: str
    token_sha256: str

    def public(self, current_id: str | None = None) -> dict:
        return {
            "id": self.id,
            "kind": self.kind,
            "name": self.name,
            "created": iso(self.created),
            "last_seen": iso(self.last_seen),
            "expires": iso(self.expires),
            "ip": self.ip,
            "user_agent": self.user_agent,
            "current": self.id == current_id,
        }


class LoginLimiter:
    """Failed logins: per-IP limit (429), plus a global lockout after too many failures from anywhere."""

    def __init__(self, s: Settings):
        self.s = s
        self.by_ip: dict[str, deque[float]] = defaultdict(deque)
        self.total: deque[float] = deque()
        self.locked_until = 0.0
        self.lock = threading.Lock()

    def _trim(self, q: deque[float], now: float) -> None:
        while q and q[0] < now - self.s.login_window_seconds:
            q.popleft()

    def check(self, ip: str) -> None:
        now = time.time()
        with self.lock:
            if self.locked_until > now:
                raise HTTPException(
                    429,
                    "locked: too many failed logins",
                    headers={"Retry-After": str(int(self.locked_until - now) + 1)},
                )
            q = self.by_ip[ip]
            self._trim(q, now)
            if len(q) >= self.s.login_max_failures_per_ip:
                retry = int(q[0] + self.s.login_window_seconds - now) + 1
                raise HTTPException(
                    429, "too many failed logins from this address", headers={"Retry-After": str(retry)}
                )

    def failed(self, ip: str) -> None:
        now = time.time()
        with self.lock:
            self.by_ip[ip].append(now)
            self.total.append(now)
            self._trim(self.total, now)
            if len(self.total) >= self.s.login_max_failures_total:
                self.locked_until = now + self.s.lockout_seconds
                self.total.clear()

    def succeeded(self, ip: str) -> None:
        with self.lock:
            self.by_ip.pop(ip, None)


class AuthStore:
    def __init__(self, s: Settings):
        self.s = s
        self.dir: Path = s.data_dir
        self.account_path = self.dir / "account.json"
        self.sessions_path = self.dir / "sessions.json"
        self.lock = threading.RLock()
        self.limiter = LoginLimiter(s)
        self._sessions: dict[str, Session] = {}  # token_sha256 -> Session
        self._load_sessions()

    # account -------------------------------------------------------------
    def account(self) -> dict | None:
        return read_json(self.account_path)

    def _save_account(self, acc: dict) -> None:
        acc["updated"] = now_iso()
        write_json(self.account_path, acc, mode=0o600)

    def set_password(self, password: str) -> None:
        if len(password) < 8:
            raise ValueError("password must be at least 8 characters")
        with self.lock:
            acc = self.account() or {}
            acc["password_hash"] = _ph.hash(password)
            self._save_account(acc)

    def set_totp(self, secret: str | None = None) -> str:
        secret = secret or pyotp.random_base32()
        pyotp.TOTP(secret).now()  # validates base32
        with self.lock:
            acc = self.account() or {}
            acc["totp_secret"] = secret
            acc["totp_last_counter"] = 0
            self._save_account(acc)
        return secret

    @staticmethod
    def otpauth_uri(secret: str, label: str = "learnhub") -> str:
        return pyotp.TOTP(secret).provisioning_uri(name=label, issuer_name="learnhub")

    def bootstrap(self) -> None:
        """Create the account from settings on first start (no account file yet)."""
        if self.account() is not None:
            return
        if self.s.bootstrap_password:
            self.set_password(self.s.bootstrap_password)
            if self.s.bootstrap_totp_secret:
                self.set_totp(self.s.bootstrap_totp_secret)

    def verify_credentials(self, password: str, totp: str | None) -> bool:
        with self.lock:
            acc = self.account()
            if not acc or "password_hash" not in acc:
                raise HTTPException(503, "account not configured: run `python -m learnhub.admin set-password`")
            try:
                ok = _ph.verify(acc["password_hash"], password)
            except (VerificationError, InvalidHashError):
                ok = False
            secret = acc.get("totp_secret")
            if secret:
                counter = self._totp_counter(secret, totp or "", acc.get("totp_last_counter", 0))
                if counter is None:
                    return False
                if ok:
                    acc["totp_last_counter"] = counter  # each code works once
            if ok:
                if _ph.check_needs_rehash(acc["password_hash"]):
                    acc["password_hash"] = _ph.hash(password)
                self._save_account(acc)
            return ok

    @staticmethod
    def _totp_counter(secret: str, code: str, last: int) -> int | None:
        code = code.strip().replace(" ", "")
        if not code.isdigit():
            return None
        t = pyotp.TOTP(secret)
        now = int(time.time())
        for off in (0, -1, 1):
            counter = (now // t.interval) + off
            if counter > last and secrets.compare_digest(t.generate_otp(counter), code):
                return counter
        return None

    # sessions ------------------------------------------------------------
    def _mtime(self) -> int:
        try:
            return self.sessions_path.stat().st_mtime_ns
        except FileNotFoundError:
            return 0

    def _maybe_reload(self) -> None:
        """Pick up changes made by the admin CLI while the server runs."""
        if self._mtime() != self._loaded_mtime:
            self._load_sessions()

    def _load_sessions(self) -> None:
        self._loaded_mtime = self._mtime()
        raw = read_json(self.sessions_path, {"sessions": []})
        now = time.time()
        self._sessions = {}
        for d in raw.get("sessions", []):
            s = Session(**d)
            if s.expires > now:
                self._sessions[s.token_sha256] = s

    def _save_sessions(self) -> None:
        write_json(self.sessions_path, {"sessions": [vars(s) for s in self._sessions.values()]}, mode=0o600)
        self._loaded_mtime = self._mtime()

    def create_session(self, kind: Literal["browser", "device"], name: str, ip: str, ua: str) -> tuple[str, Session]:
        token = secrets.token_urlsafe(32)
        now = time.time()
        days = self.s.session_days if kind == "browser" else self.s.device_days
        s = Session(
            id="ses_" + secrets.token_hex(8),
            kind=kind,
            name=name[:100],
            created=now,
            last_seen=now,
            expires=now + days * 86400,
            ip=ip,
            user_agent=ua[:300],
            token_sha256=_sha(token),
        )
        with self.lock:
            self._sessions[s.token_sha256] = s
            self._save_sessions()
        return token, s

    def lookup(self, token: str, ip: str | None = None) -> tuple[Session | None, bool]:
        """Returns (session, refreshed). Sliding expiry: every use pushes `expires` out again."""
        if not token:
            return None, False
        h = _sha(token)
        with self.lock:
            self._maybe_reload()
            s = self._sessions.get(h)
            now = time.time()
            if s is None:
                return None, False
            if s.expires <= now:
                del self._sessions[h]
                self._save_sessions()
                return None, False
            if now - s.last_seen > TOUCH_INTERVAL:
                days = self.s.session_days if s.kind == "browser" else self.s.device_days
                s.last_seen = now
                s.expires = now + days * 86400
                if ip:
                    s.ip = ip
                self._save_sessions()
                return s, True
            return s, False

    def list_sessions(self) -> list[Session]:
        with self.lock:
            self._maybe_reload()
            return sorted(self._sessions.values(), key=lambda s: s.created)

    def alive(self, session_id: str) -> bool:
        """The login session exists and has not expired (the notebook host's cookie is bound to one)."""
        now = time.time()
        with self.lock:
            self._maybe_reload()
            return any(s.id == session_id and s.expires > now for s in self._sessions.values())

    def revoke(self, session_id: str) -> bool:
        with self.lock:
            self._maybe_reload()
            for h, s in list(self._sessions.items()):
                if s.id == session_id:
                    del self._sessions[h]
                    self._save_sessions()
                    return True
        return False


# request helpers -----------------------------------------------------------
def client_ip(request: Request | WebSocket) -> str:
    return request.client.host if request.client else "?"


def token_from(conn: Request | WebSocket, cookie_name: str) -> str | None:
    auth = conn.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    tok = conn.cookies.get(cookie_name)
    if tok:
        return tok
    if isinstance(conn, WebSocket):
        # deprecated (kept for one release, for voice workers that predate the header): a token in the URL leaks
        # into logs, so the access log redacts it (util.redact_logs) and clients send `Authorization: Bearer`
        return conn.query_params.get("token")
    return None
