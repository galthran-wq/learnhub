"""The sandbox's egress proxy (apps/server/egress/proxy.py; docs/spec/14-gpu-notebooks.md §Internet in the sandbox):
only public addresses, ports 80/443, connection limits. The proxy runs in-process on a free port; "public" upstreams
are local servers with the address check widened for them only."""

import asyncio
import importlib.util
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

PATH = Path(__file__).resolve().parents[1] / "egress" / "proxy.py"


@pytest.fixture
def egress(monkeypatch):
    spec = importlib.util.spec_from_file_location("egress_proxy", PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setenv("EGRESS_LOG", "0")
    loop = asyncio.new_event_loop()
    started = threading.Event()
    box = {}

    async def run():
        box["server"] = await asyncio.start_server(mod.handle, "127.0.0.1", 0, limit=mod.MAX_HEAD)
        box["port"] = box["server"].sockets[0].getsockname()[1]
        started.set()
        async with box["server"]:
            try:
                await box["server"].serve_forever()
            except asyncio.CancelledError:
                pass

    t = threading.Thread(target=lambda: loop.run_until_complete(run()), daemon=True)
    t.start()
    started.wait(5)
    mod.port = box["port"]
    yield mod
    loop.call_soon_threadsafe(box["server"].close)


def ask(port: int, request: bytes) -> bytes:
    with socket.create_connection(("127.0.0.1", port), 5) as s:
        s.sendall(request)
        s.settimeout(10)
        out = b""
        while True:
            try:
                chunk = s.recv(65536)
            except TimeoutError:
                break
            if not chunk:
                break
            out += chunk
            if b"\r\n\r\n" in out and (out.startswith(b"HTTP/1.1 200 Connection") or b"\nhello" in out):
                break
        return out


@pytest.fixture
def upstream():
    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            body = f"hello {self.path} {self.headers.get('Proxy-Authorization', '-')}".encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv.server_address[1]
    srv.shutdown()


def test_address_checks(egress):
    ok = egress.allowed_ip
    assert ok("93.184.215.14") and ok("2606:2800:21f:cb07:6820:80da:af6b:8b2c")
    for bad in (
        "127.0.0.1",
        "10.1.2.3",
        "172.18.0.2",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "::1",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "224.0.0.1",
        "255.255.255.255",
        "not an ip",
    ):
        assert not ok(bad), bad


def test_refusals(egress):
    port = egress.port
    for target in (b"127.0.0.1:443", b"localhost:443", b"10.0.0.1:443", b"169.254.169.254:80", b"[::1]:443"):
        got = ask(port, b"CONNECT " + target + b" HTTP/1.1\r\nHost: x\r\n\r\n")
        assert got.startswith(b"HTTP/1.1 403"), (target, got)
    got = ask(port, b"CONNECT example.com:22 HTTP/1.1\r\n\r\n")
    assert got.startswith(b"HTTP/1.1 403") and b"port 22 is not allowed" in got
    got = ask(port, b"GET http://127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
    assert got.startswith(b"HTTP/1.1 403")
    assert ask(port, b"GET /relative HTTP/1.1\r\n\r\n").startswith(b"HTTP/1.1 400")
    assert ask(port, b"garbage\r\n\r\n").startswith(b"HTTP/1.1 400")


def test_tunnels_and_forwards_to_allowed_addresses(egress, upstream, monkeypatch):
    monkeypatch.setattr(egress, "allowed_ip", lambda ip: ip == "127.0.0.1")  # this test's "internet"
    monkeypatch.setattr(egress, "PORTS", {upstream})
    got = ask(egress.port, f"GET http://127.0.0.1:{upstream}/a?b=1 HTTP/1.1\r\nHost: x\r\n"
                           "Proxy-Authorization: secret\r\n\r\n".encode())  # fmt: skip
    assert got.startswith(b"HTTP/1.0 200") and got.endswith(b"hello /a?b=1 -")  # proxy headers stay here
    with socket.create_connection(("127.0.0.1", egress.port), 5) as s:
        s.sendall(f"CONNECT 127.0.0.1:{upstream} HTTP/1.1\r\n\r\n".encode())
        assert s.recv(100).startswith(b"HTTP/1.1 200 Connection established")
        s.sendall(b"GET /through HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        s.settimeout(5)
        data = b""
        while chunk := s.recv(65536):
            data += chunk
        assert data.endswith(b"hello /through -")
    # a name that resolves to an address that isn't allowed is refused as a whole
    monkeypatch.setattr(egress, "allowed_ip", lambda ip: False)
    got = ask(egress.port, f"CONNECT localhost:{upstream} HTTP/1.1\r\n\r\n".encode())
    assert got.startswith(b"HTTP/1.1 403")


def test_rate_limit(egress, monkeypatch):
    monkeypatch.setattr(egress, "MAX_PER_MINUTE", 3)
    egress.recent.clear()
    got = [ask(egress.port, b"CONNECT 10.0.0.1:443 HTTP/1.1\r\n\r\n")[:12] for _ in range(5)]
    assert got[:3] == [b"HTTP/1.1 403"] * 3 and got[3:] == [b"HTTP/1.1 429"] * 2
