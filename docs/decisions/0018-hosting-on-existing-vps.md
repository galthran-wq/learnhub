# 0018: Host on the existing VPS with Docker Compose, behind its edge proxy
Status: proposed (not yet discussed) · Date: 2026-12-04

## Context
- The user asked to run the server on their existing VPS with Docker Compose.
- The VPS is shared: 12 cores, 125 GB RAM, 140 GB free disk (85% used). Ports 80 and 443 are already taken by the user's other projects: 443 by `edge_caddy`, a Docker Swarm service from the `binancenew` deploy (`deploy/caddy/Caddyfile`, network `obsnet`, currently only Grafana with a self-signed `tls internal` cert); 80 by distillcourse's Caddy.
- Docker 29 and Compose v5 are installed; gVisor (`runsc`) is installed but not registered as a Docker runtime.

## Decision
- A Compose project `learnhub` with `api` (FastAPI; also serves the web build) and `seaweedfs`. Data on named volumes: `repos`, `blobs`, `server-data`.
- **No Caddy of our own** (0009 said Caddy; amended here). TLS and routing come from the existing edge proxy: one site block `learnhub.5.9.39.154.sslip.io` → `api:8000`, with `api` attached to the proxy's network.
- **A real certificate** (Let's Encrypt via the TLS-ALPN challenge on 443, since port 80 belongs to another service), not `tls internal`: the iPad app and Safari won't trust a self-signed certificate.
- `runsc` is registered as a Docker runtime for the sandbox (M9).
- CI builds the images (GitHub Actions, standard runners), and deploys on push to `main` by SSH: `docker compose pull && up -d`.

## Alternatives considered
- **Our own Caddy on other ports:** a non-standard URL, and a second certificate manager.
- **A fresh VM:** costs money for no gain; the user prefers this server.

## Consequences
- Adding the site block touches the `binancenew` deploy's Caddyfile (confirmed with the user before deploying); a reload must not disturb Grafana.
- Shared disk: watch usage; PDFs and git repos are small for one user.
- Backups (0009) still apply: nightly push of every workspace to a private remote and a blob sync.

## Revisit when
- The edge proxy or this server goes away.
- Disk becomes tight.
