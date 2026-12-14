"""learnhub egress proxy: the sandbox's only way to the internet (docs/spec/14 §Internet in the sandbox).

The sandbox network is internal (no route out). This proxy sits on it and on a network with internet access; the
sandbox's bash commands and notebook kernels get HTTP_PROXY / HTTPS_PROXY pointing here.

- `CONNECT host:port` (HTTPS) and absolute-URI requests (`GET http://host/path`, plain HTTP).
- The proxy resolves the host itself and connects to the address it checked: only global unicast addresses, so no
  private, loopback, link-local, CGNAT, multicast or reserved ones (nothing on the Docker networks: the api, the
  object store, the host), and no DNS-rebinding trick (the checked address is the one dialled).
- Only the ports in EGRESS_PORTS (80, 443).
- At most EGRESS_MAX_CONNECTIONS at once and EGRESS_MAX_PER_MINUTE new ones a minute: 429 beyond.
- Refusals are 403 with the reason in the body. Standard library only.
"""

from __future__ import annotations

import asyncio
import ipaddress
import os
import socket
import sys
import time
from collections import deque
from urllib.parse import urlsplit

HOST = os.environ.get("EGRESS_HOST", "0.0.0.0")
PORT = int(os.environ.get("EGRESS_PORT", "3128"))
PORTS = {int(p) for p in os.environ.get("EGRESS_PORTS", "80,443").split(",") if p.strip()}
MAX_CONN = int(os.environ.get("EGRESS_MAX_CONNECTIONS", "32"))
MAX_PER_MINUTE = int(os.environ.get("EGRESS_MAX_PER_MINUTE", "120"))
CONNECT_TIMEOUT = 15.0
IDLE_TIMEOUT = 300.0  # a tunnel with no bytes either way for this long is closed
MAX_HEAD = 64 * 1024

active = 0
recent: deque[float] = deque()


class Refused(Exception):
    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status, self.reason = status, reason


def allowed_ip(ip: str) -> bool:
    """Global unicast only (is_global excludes private, loopback, link-local, CGNAT 100.64/10, reserved, ...)."""
    try:
        a = ipaddress.ip_address(ip.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(a, ipaddress.IPv6Address) and a.ipv4_mapped is not None:
        a = a.ipv4_mapped
    return a.is_global and not a.is_multicast


async def resolve(host: str, port: int) -> list[tuple]:
    """Addresses of host that may be dialled; Refused when there are none (or the port isn't allowed)."""
    if port not in PORTS:
        raise Refused(403, f"port {port} is not allowed (only {', '.join(map(str, sorted(PORTS)))})")
    if not host or len(host) > 253:
        raise Refused(400, "bad host")
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as e:
        raise Refused(502, f"cannot resolve {host}") from e
    good = [i for i in infos if allowed_ip(i[4][0])]
    if not good:
        raise Refused(403, f"{host} is not a public internet address")
    if len(good) != len(infos):  # a name that also points inward: refuse it entirely
        raise Refused(403, f"{host} resolves to a private address")
    return good


async def dial(host: str, port: int):
    last: Exception | None = None
    for family, _, _, _, addr in await resolve(host, port):
        try:
            return await asyncio.wait_for(asyncio.open_connection(addr[0], addr[1], family=family), CONNECT_TIMEOUT)
        except (OSError, TimeoutError) as e:
            last = e
    raise Refused(502, f"cannot connect to {host}:{port} ({type(last).__name__})")


def split_hostport(s: str, default: int) -> tuple[str, int]:
    s = s.strip()
    if s.startswith("["):
        host, _, rest = s[1:].partition("]")
        return host, int(rest[1:]) if rest.startswith(":") else default
    host, sep, port = s.rpartition(":")
    if sep and port.isdigit() and host:
        return host, int(port)
    return s, default


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, last: list[float]) -> None:
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            last[0] = time.monotonic()
            writer.write(data)
            await writer.drain()
    except (OSError, asyncio.IncompleteReadError):
        pass
    finally:
        try:
            writer.close()
        except OSError:
            pass


async def tunnel(cr, cw, ur, uw) -> None:
    last = [time.monotonic()]
    tasks = [asyncio.create_task(pipe(cr, uw, last)), asyncio.create_task(pipe(ur, cw, last))]
    while not all(t.done() for t in tasks):
        done, _ = await asyncio.wait(tasks, timeout=30, return_when=asyncio.FIRST_COMPLETED)
        if done and any(t.done() for t in tasks):
            await asyncio.wait(tasks, timeout=30)
            break
        if time.monotonic() - last[0] > IDLE_TIMEOUT:
            break
    for t in tasks:
        t.cancel()


def respond(w: asyncio.StreamWriter, status: int, reason: str) -> None:
    text = {400: "Bad Request", 403: "Forbidden", 429: "Too Many Requests", 502: "Bad Gateway"}.get(status, "Error")
    body = (reason + "\n").encode()
    w.write(f"HTTP/1.1 {status} {text}\r\nContent-Type: text/plain\r\nContent-Length: {len(body)}\r\n"
            f"Connection: close\r\n\r\n".encode() + body)  # fmt: skip


async def handle(cr: asyncio.StreamReader, cw: asyncio.StreamWriter) -> None:
    global active
    try:
        try:
            head = await asyncio.wait_for(cr.readuntil(b"\r\n\r\n"), 30)
        except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, TimeoutError) as e:
            raise Refused(400, "bad request") from e
        now = time.monotonic()
        while recent and now - recent[0] > 60:
            recent.popleft()
        if active >= MAX_CONN or len(recent) >= MAX_PER_MINUTE:
            respond(cw, 429, "too many connections through the sandbox's proxy; try again in a minute")
            return
        active += 1
        recent.append(now)
        try:
            await serve(head, cr, cw)
        finally:
            active -= 1
    except Refused as e:
        respond(cw, e.status, e.reason)
    except Exception as e:  # noqa: BLE001 - one bad client never stops the proxy
        print(f"egress: {type(e).__name__}: {e}", file=sys.stderr)
    finally:
        try:
            await cw.drain()
            cw.close()
        except OSError:
            pass


async def serve(head: bytes, cr: asyncio.StreamReader, cw: asyncio.StreamWriter) -> None:
    lines = head.decode("latin-1").split("\r\n")
    try:
        method, target, version = lines[0].split(" ", 2)
    except ValueError as e:
        raise Refused(400, "bad request line") from e
    if method.upper() == "CONNECT":
        host, port = split_hostport(target, 443)
        ur, uw = await dial(host, port)
        log(f"CONNECT {host}:{port}")
        cw.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
        await cw.drain()
        await tunnel(cr, cw, ur, uw)
        return
    u = urlsplit(target)
    if u.scheme != "http" or not u.hostname:
        raise Refused(400, "absolute http:// URLs only (use CONNECT for https)")
    port = u.port or 80
    ur, uw = await dial(u.hostname, port)
    log(f"{method} http://{u.hostname}:{port}")
    path = (u.path or "/") + (f"?{u.query}" if u.query else "")
    out = [f"{method} {path} {version}"]
    for line in lines[1:]:
        if not line:
            continue
        name = line.split(":", 1)[0].strip().lower()
        if name in ("proxy-connection", "proxy-authorization", "connection", "keep-alive"):
            continue
        out.append(line)
    out.append("Connection: close")
    uw.write(("\r\n".join(out) + "\r\n\r\n").encode("latin-1"))
    await uw.drain()
    await tunnel(cr, cw, ur, uw)


def log(msg: str) -> None:
    if os.environ.get("EGRESS_LOG", "1") == "1":
        print(f"egress: {msg}", file=sys.stderr, flush=True)


async def main() -> None:
    server = await asyncio.start_server(handle, HOST, PORT, limit=MAX_HEAD)
    print(f"egress: listening on {HOST}:{PORT}", file=sys.stderr, flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
