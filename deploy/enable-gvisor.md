# The `bash` sandbox (gVisor)

The tutor's `bash` tool runs commands in the `sandbox` Compose service ([0009](../docs/decisions/0009-single-vm-gvisor-sandbox.md)). The service:
- runs under gVisor (`runtime: runsc`);
- runs as uid 1000 with all capabilities dropped, a read-only root filesystem, a tmpfs `/tmp`, and memory/CPU/pids limits;
- sits on an internal network shared only with `api`, so it has no internet access;
- mounts the `repos` volume read-only and holds no secrets except the api↔runner token.

The runner (`apps/server/sandbox/runner.py`) copies the project, without `.git`, into `/tmp` and runs the command there with a timeout. On timeout it kills the process group. It sends back the files the command created, changed or deleted, and the api writes them into the AI turn's commit. So the sandbox can't write a repo, or its `.git`, directly.

## Host setup (done 2026-12-04)
runsc is registered with Docker on this host: there is a `runtimes.runsc` entry in `/etc/docker/daemon.json` pointing at `/usr/local/bin/runsc`. Verify with:
```sh
docker info --format '{{json .Runtimes}}'                 # contains "runsc"
docker run --rm --runtime=runsc busybox dmesg | head -2   # "Starting gVisor..."
```
On a host without gVisor, set `LEARNHUB_SANDBOX_RUNTIME=runc` in `.env`. That still runs the sandbox, but without gVisor's isolation.

## Configuration
- `.env` needs `LEARNHUB_SANDBOX_TOKEN`, a random string such as `openssl rand -hex 32`. Compose passes it to both `api` and `sandbox`. Without it, the tool answers "sandbox unavailable".
- The image (`apps/server/sandbox/Dockerfile`) is python:3.12-slim with numpy, pandas, scipy, scikit-learn, networkx, sympy, matplotlib, torch (CPU wheels), torch_geometric and marimo (about 2.3 GB). `deploy/deploy.sh` builds it with the rest.

## Check
```sh
docker compose exec api python -m learnhub.admin sandbox-check [PROJECT]
```
`uname -a` should show the gVisor kernel (`4.4.0` / `4.19.0-gvisor`) and `uid=1000`, followed by the project's files.
