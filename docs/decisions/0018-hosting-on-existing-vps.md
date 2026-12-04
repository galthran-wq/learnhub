# 0018: Host on the existing VPS with Docker Compose and our own Caddy on 443
Status: accepted · Date: 2026-12-04

## Context
- The user asked to run the server on their existing VPS with Docker Compose.
- The VPS is shared: 12 cores, 125 GB RAM, 140 GB free disk (85% used). Port 80 belongs to distillcourse's Caddy (plain HTTP, answers every hostname). Port 443 was held by the old `binancenew` Swarm deploy; the user had it removed on 2026-12-04 (stacks removed, volumes kept), so **443 is free**.
- Docker 29 and Compose v5 are installed; gVisor (`runsc`) is installed but not registered as a Docker runtime.

## Decision
- A Compose project `learnhub` with `api` (FastAPI; also serves the web build) and `seaweedfs`. Data on named volumes: `repos`, `blobs`, `server-data`.
- **A `caddy` service in our Compose project, bound to 443 only**: `learnhub.5.9.39.154.sslip.io` → `api:8000` (as 0009 said).
- **A real certificate** from Let's Encrypt via the TLS-ALPN challenge on 443 (port 80 belongs to distillcourse, so no HTTP challenge and no http→https redirect), not `tls internal`: the iPad app and Safari won't trust a self-signed certificate.
- `runsc` is registered as a Docker runtime for the sandbox (M9).
- CI builds the images (GitHub Actions, standard runners), and deploys on push to `main` by SSH: `docker compose pull && up -d`.

## Alternatives considered
- **A site block in the binancenew edge Caddy:** that deploy is gone.
- **Our own Caddy on another port:** a non-standard URL; unnecessary now that 443 is free.
- **A fresh VM:** costs money for no gain; the user prefers this server.

## Consequences
- `http://learnhub…` lands on distillcourse (it answers any hostname on 80); always use https.
- Shared disk: watch usage; PDFs and git repos are small for one user.
- Backups (0009) still apply: nightly push of every workspace to a private remote and a blob sync.

## Revisit when
- This server goes away, or another project needs 443 (then put one shared proxy in front).
- Disk becomes tight.
