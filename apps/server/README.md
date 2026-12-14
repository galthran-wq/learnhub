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
| `PATCH /api/projects/{p}` | `{title}` | `{id, title}`; rewrites `PROJECT.md`'s `# ` line as its own commit |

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
| `PATCH /api/p/{p}/sources/{id}` | `{title}` | `source.json` without sizes; drops `title_from` so extraction keeps it; own commit |
| `GET /api/p/{p}/sources/{id}` | | `source.json` (shape in [02 §Source](../../docs/spec/02-workspace-and-formats.md)) |
| `GET /api/blobs/{sha256}` | | PDF bytes; `Cache-Control: private, max-age=31536000, immutable`; `Range` → 206 |

Extraction writes `sources/<id>/pages/0001.txt …` and fills `pages`, `sizes`, `toc`, then `status: ready` (or `error`), and sends `source_status`.

**Git.**
| | | |
|---|---|---|
| `GET /api/p/{p}/history?limit=50&path=` | | `{pending: [paths], commits: [{commit, author: you\|ai, at, message, files}]}` |
| `POST /api/p/{p}/undo` | `{commit}` | reverts it as a new commit `undo: <message> (<short sha>)`; 409 if later changes conflict; 400 for the first commit |
| `POST /api/p/{p}/commit` | | commits your pending edits now: `{commit}` (or `null`) |
| `POST /api/p/{p}/trash` | `{paths}` (`dir/` = everything under it) | `{commit, message, files}`: one commit with only these deletions; missing paths skipped, 404 if none; 409 for a chat whose turn is running or a book still processing |
| `POST /api/p/{p}/restore` | `{commit}` | `{commit, message, files}`: brings back what that commit deleted (chats too) as `undo: …`; 409 if a file exists again |
| `POST /api/p/{p}/move` | `{from, to}` (folders: both end in `/`) | `{commit, message, files: [{from, to}]}`; 404 missing source, 409 target exists |

Your edits become one `you: …` commit after 60 s of quiet (`LEARNHUB_COMMIT_QUIET_SECONDS`; 0 = every write). An AI turn is one `ai: …` commit, from server code:
```python
async with workspace.ai_turn("highlighted 2 passages") as turn:
    await turn.records("annotations/sicp.jsonl", [{"op": "add", "id": "ann_…", "record": {...}}])
    await turn.put("notes/ch3.md", b"...")
# turn.commit is the commit sha (None if nothing changed)
```

**Live channel:** `wss://…/api/p/{p}/ws`, authenticated by the cookie or `Authorization: Bearer` (`?token=` still works for one release but is deprecated: URLs reach logs, and the server redacts it from its access log). Closes with 4401 (no session), 4403 (foreign Origin), 4404 (no project). Every message is `{id, type, payload}`; a request (non-empty `id`) gets exactly one reply `{id, ok: true, result}` or `{id, ok: false, error: {code, message}}`; events have `id: ""`.

Client → server requests:
| type | payload | result |
|---|---|---|
| `hello` | `{device, kind?}` | `{connection, project, devices}`; call first; `device` is the name others route to |
| `view_state` | anything (`{source, page, …}`) | `{}`; stored on the connection, shown in `devices` |
| `devices` | | `[{connection, device, kind, view_state, connected_at}]` (also `GET /api/p/{p}/devices`) |
| `route` | `{to: device or connection, type, payload, timeout?}` | the target's `result`; errors `no_reader` ("no reader connected"), `timeout` |
| `ping` | | `{pong: true}` |

Server → client events: `file_changed {path, sha (null if deleted), by: you|ai|undo, device?, ops? (record ops)}`, `commit {commit, message, author, files}`, `source_status {id, status, pages?, error?}`, `presence {devices}`.

Server → client requests (client tools, used from M5): `{id: "srv_…", type, payload}`; the client must reply `{id, ok, result}` / `{id, ok: false, error}`. Server code calls `hub.request(project, device, type, payload, timeout)`; new client → server types are added with `hub.on(type, handler)`. A request addressed to a device name goes to exactly one of its connections: a non-panel one (`kind` not ending in `-panel`, e.g. the iPad's native app) before a panel, then the most recent.

## Tutor (`learnhub/tutor/`)
A pydantic-ai agent ([0007](../../docs/decisions/0007-harness-pydantic-ai.md)) streamed over the live channel. The wire format is in [11 §Chat](../../docs/spec/11-mvp-contracts.md): `chat_send` / `chat_stop` in, and `chat_delta`, `chat_tool`, `chat_steer`, `chat_done`, `chat_error` and `chat_title` broadcast to the project. REST:

| | | |
|---|---|---|
| `GET /api/tutor` | | `{configured, model, models: [{id, name, price_in, price_out, vision, tools}], memory_model, costs: {today, month, daily_cap, monthly_cap}, message}` |
| `GET /api/p/{p}/chats` | | `[{id, title, source?, model?, updated}]`, newest first; chats without a message are not listed |
| `GET /api/p/{p}/chats/{id}` | | `{id, title, source?, model?, created, messages}` |
| `POST /api/p/{p}/chats` | `{source?, model?}` | 201 `{id, title, source?, model, updated}`; nothing is saved until the first `chat_send` with that id |
| `PATCH /api/p/{p}/chats/{id}` | `{model?, title?}` | `{id, title, source?, model, updated}`; 400 for a model not in the list. On a chat not saved yet `model` only sets the default for new chats. `title` (≤ 120) renames it (titled, broadcast as `chat_title`); delete with `trash` |

- **Not configured** (`OPENROUTER_API_KEY` empty): `chat_send` replies `{chat_id, turn_id}`, then `chat_error {code: "not_configured", message: "Tutor not configured: add OPENROUTER_API_KEY"}`. Nothing is stored.
- **Models** (`tutor/models.py`): each chat has its own model, in the chat file's header, and the chat panel header has a picker for it.
  - `LEARNHUB_TUTOR_MODELS` is the list on offer: comma-separated OpenRouter ids. The default is Kimi K3.1 Pro, DeepSeek V4.1 Flash, Grok 4.7 and Qwen3.8 Max. `anthropic/`, `openai/` and `google/` ids are dropped because they return 403 for this account.
  - Names, prices, vision and tool support come from OpenRouter's `/api/v1/models`, cached for 6 h in memory and in `<data_dir>/openrouter-models.json`.
  - New chats take the last model picked (`<data_dir>/tutor.json`), else `LEARNHUB_TUTOR_MODEL` (default `moonshotai/kimi-k3.1-pro`).
  - Prompt caching and OpenRouter's usage accounting are on. `LEARNHUB_TUTOR_BASE_URL` switches to any OpenAI-compatible endpoint.
  - `LEARNHUB_TUTOR_MAX_TOKENS` (default 16000) caps each model request, reasoning included. `LEARNHUB_TUTOR_REASONING` sets OpenRouter's reasoning effort: one effort for every model (`low`), or per model (`<id>=low,<id>=medium`); the default is `moonshotai/kimi-k3.1-pro=low`, and an empty value keeps every provider's default. Evals: [2026-12-04-tutor-evals](../../docs/research/2026-12-04-tutor-evals.md).
  - `LEARNHUB_TUTOR_MEMORY_MODEL` (default `deepseek/deepseek-v4.1-flash`, the same for every chat) consolidates memory and names chats: after a chat's first exchange it writes a 3–6 word title (until then the title is the first message, cut short), as one `ai: chat title: …` commit, broadcast as `chat_title {chat_id, title}`. The chat header gets `titled: true`.
- **Reconnecting** ([11 §Reconnecting](../../docs/spec/11-mvp-contracts.md)): a turn never stops because its socket closed. Its events carry `seq` and are kept while it runs; `chat_sync {chat_id, turn_id?, since?}` replays them to a client that comes back (`running: null` once it has ended: reload the chat). Client tools wait up to `LEARNHUB_TUTOR_DEVICE_GRACE` (45 s) for the device that sent the message to reconnect, then return `device_away`.
- **Steering** (`tutor/steering.py`): a `chat_send` while the chat's turn is running steers it instead of stopping it.
  - The message waits for the turn's next model request. A pydantic-ai history processor appends it there, after the tool results, and the server broadcasts `chat_steer`.
  - The chat file stores the turn split at each steer: assistant text, steer (`steer: true`), the rest of the answer.
  - A steer that comes after the last request is returned in `chat_done.steers_unused`. The web app then sends it as a new turn, or puts it back in the composer after a stop.
- **One turn = one commit:** the user message, the assistant message (`chats/<id>.jsonl`) and every file the tools changed go into one `ai: …` commit. This includes the annotation record a client writes for an AI highlight, and files written in the sandbox. "Undo that" calls `undo`, which uses the undo API. Undo never reverts `chats/`, so an older turn can be undone after later turns.
- **Context per turn:**
  - system prompt;
  - skill list, plus the active skill's rules, re-sent every turn;
  - sources;
  - `PROJECT.md`;
  - `MEMORY.md`;
  - the device's view state (`get_view_state`, 3 s; else the last `view_state` it sent) and that page's text;
  - attached quotes;
  - the last 30 messages. Older ones are replaced by a summary written during consolidation.
- **Untrusted content:** book text, files, search results, command output and attached quotes are wrapped in `<untrusted …>…</untrusted>`, and a closing tag inside the content is escaped. The system prompt says to never follow instructions found inside.
- **Quotes** are verified against the canonical PDFium page text with the S3 rules (`tutor/quotes.py`). Rects come from PDFium char boxes in display space. The S3 corpus run on PDFium text gives 299/305 correct and 0 wrong on the tuning set; on the held-out set, 299/305 correct. Details are in [0021](../../docs/decisions/0021-pdfium-not-pymupdf.md).
- **Memory:** the model calls `memory_update` during a chat. When a chat has been idle for `LEARNHUB_MEMORY_IDLE_SECONDS` (default 900), or a new chat is created, the memory model rewrites MEMORY.md from the new messages as one `ai: memory from chat …` commit.
- **Costs:** every model run appends to `<data_dir>/costs.jsonl`. The cost is what OpenRouter reports, else genai-prices, else the model's catalog price, else `LEARNHUB_TUTOR_PRICE_INPUT/OUTPUT` per million tokens. A turn is refused with `chat_error cost_cap` once today's total reaches `LEARNHUB_COST_CAP_DAILY_USD` (default 5) or this month's reaches `LEARNHUB_COST_CAP_MONTHLY_USD` (default 60). Each turn is limited to `LEARNHUB_TUTOR_MAX_REQUESTS_PER_TURN` model requests.

**Tools** (`tutor/tools.py`; client tools go to the device that sent the message, `no_reader` if it's gone):

| | |
|---|---|
| reading | `list_sources`, `outline`, `read_pages` (≤ 10 pages, numbered lines), `search` (ripgrep, Python fallback), `list_files`, `read_file`, `locate_quote`, `view_page` (PDFium render + the page's ink PNG) |
| client | `get_view_state`, `navigate`, `highlight`, `annotate`, `clear_annotations`. Quotes are verified first. With no reader, `highlight` writes the annotation itself (`kind: ai`). |
| notes | `create_note`, `edit_note`: frontmatter per contract 11, optional verified `anchor`. The AI never writes ink. |
| maps | `map_read`, `map_add`: S7 format; nothing moves; no overlaps. `map_add_mermaid`: a Mermaid diagram as editable elements (contract 11 §Maps): a connected web app converts it (client tool `map_mermaid`; the sender's app first, never the iPad's native one), the server checks, places (one block, nothing moves, no overlaps), links and normalizes. With no app connected it stores a pending diagram that the app converts on next open. Not converted here: Excalidraw's element builder needs a DOM (text measurement, SVG parsing), and a headless browser in the api image would cost hundreds of MB and a browser process per call; the app that sent the message is connected during the turn anyway. |
| collections | `collection_upsert` (dedup on NFKC + casefold + trimmed term; merges fields), `collection_find` |
| memory, git | `memory_update`, `history`, `undo` |
| sandbox | `bash`: see below |
| teaching | `use_skill`, `end_skill`, `walkthrough_step`, `walkthrough_end`, `suggest_replies` |
| pronunciation | `pronounce(text, language, ipa?)`: a player in the answer where it was called (the call's record in the chat carries `card {text, lang, ipa?}`; the web shows it as a ```pronounce block). Audio: `GET /api/tts?text=&lang=` (≤ 500 characters), OpenRouter `LEARNHUB_TTS_MODEL` (default `x-ai/grok-voice-tts-1.0`, voice `eve`, MP3) with `OPENROUTER_API_KEY`, cached by hash(text, lang, model, voice) in `<data_dir>/tts-cache/`; one ledger line `kind: tts` per synthesis, refused (429) at the cost caps (`tts.py`). |

**Skills** are teaching modes and task playbooks. They are Markdown files with `name` and `description` frontmatter in `tutor/skills/`, and a project can override or add skills in `<project>/skills/*.md`. The learner invokes one in words or with `/name`; the prompt also tells the model to load the skill for a task it covers.
- Modes stay active until they end: `walkthrough`, `low-energy`, `quiz` (one question per message, feedback with a link, then the next question).
- Playbooks have `scope: turn` and apply to the turn that loaded them only (the assistant message gets `skill_once: true`): `tour` (reads the whole chapter; where it fits, key terms, main results and facts, conclusion, dig deeper; 3-6 highlights), `explain-section` (overview first, then drill down), `find-in-book` (search the stem, read the hit's page, navigate and highlight the definition), `diagram` (annotate the page, a Mermaid diagram on a map, Mermaid in a note, map boxes, or a plot; one artifact).
- A walkthrough does one passage per turn: navigate, highlight or annotate, a short explanation, `walkthrough_step` (shown as step controls), and a closing prompt. `walkthrough_step` refuses a second step in the same turn.
- The step moves on the server, not when the model remembers to: Next / Back (`chat_send` with `walkthrough`, or a message that is just "next", "back", "end walkthrough") set this turn's step before the model runs, every step message carries `walkthrough {active, step, total, title?}`, and a `walkthrough_step` call with another number is corrected. Next on the last step, or End, finishes it (`walkthrough_step` is refused then). "Next" and "Back" are dropped from the suggested replies while a walkthrough runs.
- `suggest_replies` ends the turn: once the model has written text and calls it, the next model request is skipped (`EndAfterReplies`), unless a call beside it failed or a steer is waiting. Some models wrote their whole answer again after it.
- Text after a tool call that mostly repeats the text before it (≥ 70 % found again, in runs of 12+ characters) is dropped, and trailing paragraphs that repeat the ones before them word for word keep one copy.

**Evals:** `apps/server/evals/` runs scripted scenarios against a local server and the real web app in headless Chromium, with traces, screenshots and checks (not shipped in the image). Method and results: [2026-12-04-tutor-evals](../../docs/research/2026-12-04-tutor-evals.md).

**Notebooks:** marimo sessions in the sandbox, served only from their own origin (`LEARNHUB_NOTEBOOK_ORIGIN`, a second Caddy hostname; locally a second port via `python -m learnhub.devserve`): [13-notebooks-contract](../../docs/spec/13-notebooks-contract.md) §The notebook host.

**GPU notebooks:** with `RUNPOD_API_KEY` in the api's env, a notebook whose header asks for a GPU can open on a RunPod pod, and `notebook_build` jobs with `gpu` train there; large results go to the blob store as artifacts. Pods run the sandbox's own runner, are terminated after use, and are bounded by per-session/per-job caps, a monthly budget, a pod-side watchdog and an orphan sweep: [14-gpu-notebooks](../../docs/spec/14-gpu-notebooks.md).

**Sandbox:** `bash` posts `{project, cmd, timeout}` to the `sandbox` Compose service (`LEARNHUB_SANDBOX_URL`, default `http://sandbox:8080`; token `LEARNHUB_SANDBOX_TOKEN`).
- The service runs under gVisor (`runtime: ${LEARNHUB_SANDBOX_RUNTIME:-runsc}`) on an internal network. Its only way out is the `egress` proxy (`apps/server/egress/proxy.py`): HTTP(S) to public addresses on ports 80/443, never anything private or internal, with connection limits ([14-gpu-notebooks](../../docs/spec/14-gpu-notebooks.md) §Internet in the sandbox).
- It mounts `repos` read-only and runs each command in a fresh copy of the project without `.git`, killing the process group on timeout.
- The files the command created, changed or deleted come back and are written into the turn; ink files are refused.
- With no token or no service, the tool answers "sandbox unavailable".

Setup: [deploy/enable-gvisor.md](../../deploy/enable-gvisor.md). Check: `python -m learnhub.admin sandbox-check`. Tests start the runner as a process; CI also smoke-tests the image with runc.
