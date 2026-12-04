# apps/server: learnhub API

FastAPI (Python 3.12, uv). Projects are git repos; the server is their only writer ([0020](../../docs/decisions/0020-server-api-and-sync.md)). Login per [0019](../../docs/decisions/0019-single-user-login.md); hosting per [0018](../../docs/decisions/0018-hosting-on-existing-vps.md).

## Run and test
```sh
cd apps/server
uv sync
uv run pytest                      # LEARNHUB_TEST_S3_ENDPOINT=http://127.0.0.1:8333 also runs the S3 store tests
uv run ruff check . && uv run ruff format --check .
LEARNHUB_DATA_DIR=/tmp/lh/server LEARNHUB_REPOS_DIR=/tmp/lh/repos LEARNHUB_BLOB_BACKEND=fs LEARNHUB_BLOB_DIR=/tmp/lh/blobs \
  LEARNHUB_COOKIE_SECURE=false uv run uvicorn learnhub.main:create_app --factory --port 8000
uv run python -m learnhub.admin set-password      # or totp-setup (prints an otpauth:// URI), sessions, revoke ID
```
Settings are env vars `LEARNHUB_<NAME>` (see `learnhub/config.py`); `OPENROUTER_API_KEY` is read as is. Run one worker only: the live channel, write locks and commit timers live in the process.

## Deploy (the VPS)
`compose.yaml` at the repo root: `caddy` (443 only, Let's Encrypt via TLS-ALPN), `api`, `seaweedfs`; volumes `repos`, `blobs`, `server-data`, `caddy-data`. Secrets in `.env` next to it (`deploy/env.example`). `deploy/deploy.sh` pulls the tracked branch and runs `docker compose up -d --build`. Admin commands: `docker compose exec api python -m learnhub.admin …`.

## API
Base `https://learnhub.5.9.39.154.sslip.io`. Everything under `/api` needs a session except `/api/health`, `/api/auth/login` and `/api/auth/device`; `/` and other non-API paths serve the web build (app routes fall back to `index.html`).

**Auth.** A session is either the `lh_session` cookie (HttpOnly, Secure, SameSite=Lax, 30 days, sliding) or `Authorization: Bearer <token>`. A device token also works as the `lh_session` cookie (iPad web views). Writes with an `Origin` header from another site get 403.

| Method and path | Body | Result |
|---|---|---|
| `POST /api/auth/login` | `{password, totp, name?}` | sets the cookie; `{session}` |
| `POST /api/auth/device` | `{password, totp, name?}` | `{token, session}` (device token, sliding 180 days; no cookie) |
| `POST /api/auth/logout` | | revokes the current session, clears the cookie |
| `GET /api/auth/me` | | `{session}` or 401 |
| `GET /api/auth/sessions` | | `[{id, kind: browser\|device, name, created, last_seen, expires, ip, user_agent, current}]` |
| `DELETE /api/auth/sessions/{id}` | | revoke |

Wrong password or code: 401. Each TOTP code works once. 5 failures from one IP in 15 min → 429 with `Retry-After`; 20 failures from anywhere → everything locked for 15 min.

**Projects.**
| | | |
|---|---|---|
| `GET /api/projects` | | `[{id, title}]` |
| `POST /api/projects` | `{title, id?}` | 201 `{id, title, head}`; `id` defaults to a slug of the title; creates the git repo with `PROJECT.md`, `MEMORY.md`, `.gitattributes` |

**Files** (`{p}` = project id). ETag = git blob sha of the current content (`git hash-object`), sent quoted; bare or quoted values are accepted.
| | | |
|---|---|---|
| `GET /api/p/{p}/tree?prefix=` | | `[{path, sha, size}]` (sorted; no `.git`) |
| `GET /api/p/{p}/file/{path}` | | bytes + `ETag`; `If-None-Match` → 304 |
| `PUT /api/p/{p}/file/{path}` | raw bytes; `If-Match: <sha>` to replace, `If-None-Match: *` to create | 200/201 `{path, sha}`; stale → **412 with the current bytes as the body**, `ETag` = current sha, `X-Exists: 1\|0`; no precondition → 428 |
| `DELETE /api/p/{p}/file/{path}` | `If-Match: <sha>` | 204; 412 as above; 404 if missing |
| `POST /api/p/{p}/records/{file}` | `{op, id, record?}` or `{ops: [...]}` | `{path, sha, results: [{op, id, record} \| {op, id, deleted}]}` |

- Records only for `annotations/<name>.jsonl` and `collections/<name>.jsonl`. Ops apply in order, all or nothing. `add` appends (or replaces a record with the same id, so outbox retries are safe); `update` merges the given keys shallowly into the record (404 if missing); `delete` removes it (no error if already gone). One record per line, `id` first.
- Send `X-Device: <name>` on writes to have it echoed in `file_changed`.
- Paths are relative, no `..`, nothing under `.git` (400).

**Sources and blobs.**
| | | |
|---|---|---|
| `POST /api/p/{p}/sources` | multipart `file` (PDF), optional `title`, `id` | 202 `source.json` with `status: processing`; same PDF again → 200 with `existing: true`; not a PDF → 415 |
| `GET /api/p/{p}/sources` | | `[source.json without sizes]` |
| `GET /api/p/{p}/sources/{id}` | | `source.json` (shape in [02 §Source](../../docs/spec/02-workspace-and-formats.md)) |
| `GET /api/blobs/{sha256}` | | PDF bytes; `Cache-Control: private, max-age=31536000, immutable`; `Range` → 206 |

Extraction writes `sources/<id>/pages/0001.txt …` and fills `pages`, `sizes`, `toc`, then `status: ready` (or `error`), and sends `source_status`.

**Git.**
| | | |
|---|---|---|
| `GET /api/p/{p}/history?limit=50&path=` | | `{pending: [paths], commits: [{commit, author: you\|ai, at, message, files}]}` |
| `POST /api/p/{p}/undo` | `{commit}` | reverts it as a new commit `undo: <message> (<short sha>)`; 409 if later changes conflict; 400 for the first commit |
| `POST /api/p/{p}/commit` | | commits your pending edits now: `{commit}` (or `null`) |

Your edits become one `you: …` commit after 60 s of quiet (`LEARNHUB_COMMIT_QUIET_SECONDS`; 0 = every write). An AI turn is one `ai: …` commit, from server code:
```python
async with workspace.ai_turn("highlighted 2 passages") as turn:
    await turn.records("annotations/sicp.jsonl", [{"op": "add", "id": "ann_…", "record": {...}}])
    await turn.put("notes/ch3.md", b"...")
# turn.commit is the commit sha (None if nothing changed)
```

**Live channel:** `wss://…/api/p/{p}/ws`, authenticated by the cookie, `Authorization: Bearer`, or `?token=`. Closes with 4401 (no session), 4403 (foreign Origin), 4404 (no project). Every message is `{id, type, payload}`; a request (non-empty `id`) gets exactly one reply `{id, ok: true, result}` or `{id, ok: false, error: {code, message}}`; events have `id: ""`.

Client → server requests:
| type | payload | result |
|---|---|---|
| `hello` | `{device, kind?}` | `{connection, project, devices}`; call first; `device` is the name others route to |
| `view_state` | anything (`{source, page, …}`) | `{}`; stored on the connection, shown in `devices` |
| `devices` | | `[{connection, device, kind, view_state, connected_at}]` (also `GET /api/p/{p}/devices`) |
| `route` | `{to: device or connection, type, payload, timeout?}` | the target's `result`; errors `no_reader` ("no reader connected"), `timeout` |
| `ping` | | `{pong: true}` |

Server → client events: `file_changed {path, sha (null if deleted), by: you|ai|undo, device?, ops? (record ops)}`, `commit {commit, message, author, files}`, `source_status {id, status, pages?, error?}`, `presence {devices}`.

Server → client requests (client tools, used from M5): `{id: "srv_…", type, payload}`; the client must reply `{id, ok, result}` / `{id, ok: false, error}`. Server code calls `hub.request(project, device, type, payload, timeout)`; new client → server types are added with `hub.on(type, handler)`.
