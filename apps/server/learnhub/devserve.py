"""Local runs and the web tests: one api process listening on two ports, the app's and the notebook host's.

In production Caddy gives the notebook host its own hostname (deploy/Caddyfile); locally a second port is a second
origin (another port is another origin for scripts and the same site for cookies, like nb.<host> next to <host>):

    LEARNHUB_NOTEBOOK_ORIGIN=http://127.0.0.1:9931 python -m learnhub.devserve --port 8931 --port 9931
"""

from __future__ import annotations

import argparse
import socket

import uvicorn


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, action="append", required=True, help="repeat: the app's port, then more")
    ap.add_argument("--log-level", default="warning")
    a = ap.parse_args()
    socks = []
    for port in a.port:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((a.host, port))
        s.set_inheritable(True)
        socks.append(s)
    config = uvicorn.Config("learnhub.main:create_app", factory=True, log_level=a.log_level)
    uvicorn.Server(config).run(sockets=socks)


if __name__ == "__main__":
    main()
