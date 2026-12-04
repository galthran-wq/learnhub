# Enable the `bash` sandbox (gVisor)

The tutor's `bash` tool runs each command in a short-lived container under gVisor's `runsc` runtime ([0009](../docs/decisions/0009-single-vm-gvisor-sandbox.md)), with:
- the project mounted at `/work`, and its `.git` read-only;
- no network and no environment (so no secrets);
- all capabilities dropped and a read-only root filesystem;
- memory, CPU, process and time limits.

Until the steps below are done, the tool answers "sandbox unavailable" and runs nothing. The rest of the tutor works without it.

These steps change the host's Docker setup, which other projects on this VPS share. **Do them only with the owner's go-ahead.** Step 2 needs a daemon reload. A reload doesn't restart containers; a restart (only if the reload doesn't pick the runtime up) does.

## 1. Install runsc
```sh
curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" \
  | sudo tee /etc/apt/sources.list.d/gvisor.list
sudo apt-get update && sudo apt-get install -y runsc
runsc --version
```

## 2. Register the runtime with Docker
There is no `/etc/docker/daemon.json` on this host today (checked 2026-12-04). If one exists when you do this, back it up and merge the `runtimes` key into it rather than replacing the file.
```sh
sudo cp -a /etc/docker/daemon.json /etc/docker/daemon.json.bak 2>/dev/null || true
sudo tee /etc/docker/daemon.json >/dev/null <<'EOF'
{
  "runtimes": {
    "runsc": { "path": "/usr/bin/runsc" }
  }
}
EOF
sudo systemctl reload docker        # SIGHUP: re-reads "runtimes" without restarting containers
```
`sudo runsc install` writes the same entry, but it rewrites the file itself. Write it by hand so other keys stay as they are.

If `docker info` (step 3) doesn't list `runsc` after the reload, restart the daemon instead. **This restarts every container on the host** unless `"live-restore": true` is set:
```sh
sudo systemctl restart docker
```

## 3. Verify the runtime
```sh
docker info --format '{{json .Runtimes}}'           # must contain "runsc"
docker run --rm --runtime=runsc busybox dmesg | head -3   # gVisor's own boot messages ("Starting gVisor...")
docker run --rm --runtime=runsc --network=none busybox uname -a
```

## 4. Let learnhub's api start sandbox containers
The api reaches Docker through its socket. Add this to the `api` service in `compose.yaml`; it is not committed by default. Use the GID of the host's `docker` group (`getent group docker`; it is 988 on this host):
```yaml
    volumes:
      - repos:/data/repos
      - server-data:/data/server
      - /var/run/docker.sock:/var/run/docker.sock
    group_add:
      - "988"
```
`LEARNHUB_SANDBOX_REPOS_VOLUME=learnhub_repos` is already set in `compose.yaml`, so the sandbox mounts the project as a subpath of the `repos` volume. This needs Docker 26 or newer; the host runs 29.5.

**The socket gives the api root-equivalent control of Docker.** The api is the trusted component and holds no user-supplied code, but if you want a narrower grant, put a Docker socket proxy between them that allows only these endpoints: `GET /info`, `GET /images/*/json`, `POST /images/create`, `POST /containers/create|start|wait|kill`, `GET /containers/*/logs`, `DELETE /containers/*`. Then set `LEARNHUB_SANDBOX_DOCKER_SOCKET` to the proxy's socket.

## 5. A sandbox image with plotting libraries (optional)
The default image is `python:3.12-slim`: Python only. For plots and diagrams, build a richer image once on the host:
```sh
docker build -t learnhub-sandbox:1 - <<'EOF'
FROM python:3.12-slim
RUN pip install --no-cache-dir numpy matplotlib sympy && useradd -u 1000 -m sandbox
EOF
```
Then set `LEARNHUB_SANDBOX_IMAGE=learnhub-sandbox:1` in `.env`.

## 6. Redeploy and check
```sh
deploy/deploy.sh
docker compose exec api python -m learnhub.admin sandbox-check
```
The output should show the gVisor kernel in `uname -a`, `uid=1000` and the project's files. In the chat, "run `python3 -c 'print(2**100)'` in the sandbox" should come back with the number.

## Undo
Remove the socket and `group_add` lines from `compose.yaml` and redeploy. To remove gVisor too, delete the `runsc` entry from `/etc/docker/daemon.json`, run `sudo systemctl reload docker`, then `sudo apt-get remove runsc`.
