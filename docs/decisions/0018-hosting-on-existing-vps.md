# 0018: Host on the existing VPS with Docker Compose, behind its edge proxy
Status: accepted · Date: 2026-12-04

## Context
- The user asked to run the server on their existing VPS with Docker Compose.
- The VPS is shared: 12 cores, 125 GB RAM, 140 GB free disk (85% used). Ports 80 and 443 are already taken: 443 by a shared Caddy (`edge_caddy`, a Swarm service on network `obsnet`, config in another project's `deploy/caddy/Caddyfile`), 80 by another project's Caddy.
- Docker 29 and Compose v5 are installed; gVisor (`runsc`) is installed but not registered as a Docker runtime.

## Decision
- A Compose project `learnhub` with `api` (FastAPI; also serves the web build) and `seaweedfs`. Data on named volumes: `repos`, `blobs`, `server-data`.
- **No Caddy of our own** (0009 said Caddy; amended here). TLS and routing come from the existing edge proxy: one site block `learnhub.<domain>` → `api:8000`, with `api` attached to the proxy's network.
- **Until there's a domain,** use `learnhub.<server-ip>.sslip.io`, which resolves without DNS setup and gets a real certificate.
- `runsc` is registered as a Docker runtime for the sandbox (M9).
- CI builds the images (GitHub Actions, standard runners), and deploys on push to `main` by SSH: `docker compose pull && up -d`.

## Alternatives considered
- **Our own Caddy on other ports:** a non-standard URL, and a second certificate manager.
- **A fresh VM:** costs money for no gain; the user prefers this server.

## Consequences
- Adding the site block touches another project's Caddyfile; confirm with the user when deploying.
- Shared disk: watch usage; PDFs and git repos are small for one user.
- Backups (0009) still apply: nightly push of every workspace to a private remote and a blob sync.

## Revisit when
- The edge proxy or this server goes away.
- Disk becomes tight.
