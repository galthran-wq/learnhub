# 13: Notebooks and background jobs: the server contract

Notebooks are [marimo](https://marimo.io) notebooks in the project workspace. A live editor runs in the sandbox and is
reached only through the api; background jobs run long work without the learner. This page is the contract the tutor
tools (`apps/server/learnhub/tutor`) and the web app (`apps/web`) build against. Code: `learnhub/notebooks.py`
(sessions, sync, outputs, headless runs), `learnhub/nbproxy.py` (the proxy), `learnhub/jobs.py` (jobs),
`apps/server/sandbox/notebooks.py` (the sandbox side), routes in `learnhub/main.py`.

All REST routes need the login (cookie or `Authorization: Bearer <device token>`), like every `/api/p/<project>/…`
route. Errors are `{"detail": "<message>"}` with the status given.

## Files in the workspace

| Path | What | In git |
|---|---|---|
| `notebooks/<slug>.py` | the notebook (marimo's plain-Python format) | yes |
| `notebooks/__marimo__/session/<slug>.py.json` | the outputs of its last run (editor session or headless run) | yes |
| `notebooks/<anything else>` | data files a notebook keeps next to it (synced with sessions too) | yes |
| `mo.persistent_cache` data | on the sandbox's `sandbox-data` volume, `/data/cache/<project>/<slug>/` | **no** |

- **slug**: `^[a-z0-9][a-z0-9_-]{0,62}$`. Prefer `_` over `-` (a notebook is also a Python module). A slug equal to a
  package name (`torch`, `pandas`, `numpy`, `marimo`, …) would shadow that package inside the kernel (`notebooks/` is
  on its import path): `POST …/notebooks` refuses it (an explicit slug) or appends `_notebook` (one from the title).
- In every sandbox copy `notebooks/__marimo__/cache` is a symlink to the cache volume, so caches persist across
  sessions and headless runs of the same notebook and never reach the workspace or git.
- The session json is kept only when ≤ 5 MB: larger ones first have single outputs / console texts over 512 KB
  replaced by `"text/plain": "[output not kept: <mimetype>, <n> bytes]"`; if still too large the file is not synced
  (`skipped` in sync results). Any other synced file over 10 MB is skipped the same way.
- Commit messages: edits from the editor are your edits, committed after the quiet period as `you: notebook <slug>`
  (the `.py` and its session json share that label). Tutor/job writes are `ai: …` (their turn's summary). Creating
  one is `you: new notebook <slug>`.

### Session json (marimo 0.26.1)

```json
{"version": "1", "metadata": {"marimo_version": "0.26.1", "script_metadata_hash": null},
 "cells": [{"id": "Hbol", "code_hash": "<md5 of the cell code>",
            "outputs": [{"type": "data", "data": {"<mimetype>": "<value>"}}
                        | {"type": "error", "ename": "ZeroDivisionError", "evalue": "division by zero",
                           "traceback": ["<html>"]}],
            "console": [{"type": "stream", "name": "stdout|stderr", "text": "…", "mimetype": "text/plain"
                         | "application/vnd.marimo+traceback"}]}]}
```

`cells` are in the notebook's cell order (match by position; `code_hash` changes when the cell's code changes, so a
cell whose hash no longer matches has stale outputs). Images appear as `image/png` (a `data:` URL), inside
`application/vnd.marimo+mimebundle` (a JSON string of `{mimetype: data URL}`, matplotlib figures), or as
`<img src="data:…">` inside `text/html`. Don't parse it yourself: use `parse_session` / `read_outputs` below.

Parsed form (`parse_session(doc)`, `read_outputs(ws, slug)["cells"]`, `GET …/outputs`):

```json
{"index": 1, "id": "MJUe", "code_hash": "…", "status": "ok | error | empty",
 "outputs": [{"kind": "text|markdown|html|image|json", "mimetype": "image/png", "text": "…", "html": "…",
              "data": "<bytes in Python; base64 in REST>"}],
 "errors": [{"name": "ZeroDivisionError", "message": "division by zero", "traceback": "<plain text>"}],
 "console": [{"stream": "stdout", "text": "hello\n"}]}
```

`text` is present for every kind but `image` (markdown/html are given as plain text, plus the original `html`);
`data` only for `image`.

## REST: notebooks

### `GET /api/p/{p}/notebooks` → 200

```json
[{"notebook": "graph_intro", "path": "notebooks/graph_intro.py", "title": "Graph intro", "sha": "<git sha>",
  "updated": "2026-12-12T10:00:00Z", "outputs": true, "outputs_updated": "2026-12-12T10:01:00Z",
  "session": <Session> | null}]
```

`title`: `marimo.App(app_title=…)`, else the first `# heading` in the file, else the slug.

### `POST /api/p/{p}/notebooks` `{"title": "Graph intro", "notebook"?: "graph_intro"}` → 201

`{"notebook": "graph_intro", "path": "notebooks/graph_intro.py", "title": "Graph intro", "commit": "<sha>"}`.
Without `notebook` the slug comes from the title (made unique with `_2`, `_3`, …). 409 when an explicit slug exists,
400 for a bad or shadowing slug. The file is a two-cell template (`import marimo as mo`, a `# title` markdown cell).

### `GET /api/p/{p}/notebooks/{slug}/outputs` → 200 | 404

`{"path": "notebooks/__marimo__/session/<slug>.py.json", "updated": "<iso>", "marimo_version": "0.26.1",
"cells": [<parsed cell>]}`; image `data` is base64. 404: no such notebook, or it never ran.

### `POST /api/p/{p}/notebooks/{slug}/run` → 202 `<Job>`

Queues a headless run as a background job of kind `notebook_run` (below), titled `Run notebook <slug>`.

## Live sessions

A session = one `marimo edit` server for one notebook, in a private writable copy of the project (without `.git`) in
the sandbox. One running session per notebook: a second tab or device gets the same one.

- Opening does **not** run anything (`runtime.auto_instantiate = false`); the last stored outputs show until a cell
  runs (marimo restores them when every cell's code still matches). A cell change marks dependants stale instead of
  running them (`runtime.on_cell_change = lazy`); a file changed on disk (a tutor edit) reloads and marks stale
  (`--watch`, `runtime.watcher_on_save = lazy`). The editor autosaves 1 s after typing.
- Internet through the sandbox's egress proxy only (HTTP and HTTPS to public addresses, ports 80/443; nothing private
  or internal: [14 §Internet in the sandbox](14-gpu-notebooks.md)), enough for dataset downloads. Packages: numpy,
  pandas, scipy, scikit-learn, networkx, sympy, matplotlib, torch (CPU), torch_geometric (no compiled extras), marimo;
  no installs. A notebook that needs a GPU runs on a RunPod pod instead ([14](14-gpu-notebooks.md)).
- Memory: 2 GB per session (the marimo server and its kernel together, resident memory as the sandbox counts it,
  checked every second); above it the session is stopped (`reason` starts with `memory limit`). Each process also
  has an 8 GB address-space limit, so one huge allocation raises `MemoryError` in the cell instead. Under gVisor
  resident memory includes library pages: a kernel that imported torch, pandas and scikit-learn already counts
  ~0.9 GB.
- At most 3 sessions run at once (sandbox-wide): a 4th start is 429.
- Ends: the last tab leaves (`DELETE`), 15 minutes without heartbeat and without proxied traffic (`idle`), the memory
  limit, marimo exiting, the sandbox restarting (`the sandbox restarted`: edits since the last sync are lost), an api
  restart (on start the api writes unsynced edits of sessions left in the sandbox into the workspace, then stops
  them). Every end but the sandbox restart syncs the last edits first.

### `<Session>`

```json
{"session": "<32 hex>", "project": "p", "notebook": "graph_intro", "path": "notebooks/graph_intro.py",
 "url": "/api/p/p/nb/<session>/", "state": "running | stopped", "reason": null | "stopped" | "idle" |
 "memory limit: …" | "marimo exited (code 1)" | "the sandbox restarted",
 "started": "<iso>", "last_seen": "<iso>", "idle_timeout_seconds": 900, "clients": 1,
 "conflicts": [<Conflict>]}
```

The session's marimo token never leaves the api.

### `POST /api/p/{p}/notebooks/{slug}/session` `{"client"?: "<tab id>"}` → 200 `<Session>`

Starts the session, or returns the running one (and registers `client`). Takes a few seconds on a cold start.
Errors: 400 bad slug, 404 no notebook, 429 too many sessions, 503 sandbox unavailable (no token, unreachable),
502 the sandbox failed to start marimo (message has marimo's log tail).

### `POST /api/p/{p}/notebooks/{slug}/session/heartbeat` `{"client"?: "<tab id>"}` → 200 `<Session>` | 404

Every 30 s while the tab is open (also when hidden: a running cell should not be stopped as idle). 404 = no running
session any more (show the reason from the `notebook_session` event; offer to start again).

### `DELETE /api/p/{p}/notebooks/{slug}/session?client=<tab id>&force=false` → 200 `<Session>` | 404

The tab closed. The session stops (after a final sync) unless another client sent a heartbeat in the last 90 s;
`state` in the answer says which. `force=true` stops it regardless.

### `GET /api/p/{p}/notebooks/{slug}/session` → 200 `<Session>` | 404

### `POST /api/p/{p}/notebooks/{slug}/session/sync` → 200 `<SyncResult>` | 404

Sync now (the api also syncs every 2 s on its own).

```json
{"session": "<id>", "notebook": "graph_intro",
 "written": ["notebooks/graph_intro.py"], "pushed": [], "conflicts": [<Conflict>],
 "skipped": [{"path": "…", "sha": "…", "reason": "too large (…)"}]}
```

`written`: editor → workspace. `pushed`: workspace → editor. `<Conflict>`:
`{"path": "notebooks/x.py", "at": "<iso>", "kept": "editor", "discarded_sha": "<git blob sha> | null",
"message": "…"}`; the discarded version is stored as a git blob (`Notebooks.discarded(ws, sha)` reads it).

### `POST /api/p/{p}/notebooks/{slug}/session/embed` → 200 | 404 | 503

`{"url": "https://nb.<host>/api/p/{p}/nb/{session}/?token=<one-time>", "origin": "https://nb.<host>",
"session": "<id>", "expires_in": 60}`: the link the web puts in the iframe. Needs the login and a running session
(404 otherwise); 503 when the server has no notebook host (`LEARNHUB_NOTEBOOK_ORIGIN`). Ask for a fresh one every time
the iframe is (re)created: the token works once, within 60 s.

### The notebook host

The editor and every notebook output (HTML, widgets, script) run on **their own origin**,
`LEARNHUB_NOTEBOOK_ORIGIN` (production: `https://nb.learnhub.5.9.39.154.sslip.io`, a Caddy site block proxying to
the same api), never on the app's. Code: `learnhub/nbhost.py`.

- **Routing.** On the notebook host only `/api/p/{p}/nb/{session}…` (HTTP and WebSocket) is answered; every other
  path is 404 (WebSocket: closed 4404), including `/`, `/api/health`, `/api/auth/*`. On the app's host the proxy paths
  are 404. Without a notebook origin the proxy is off everywhere. The split is by the `Host` header (Caddy passes it on).
- **The app's cookie** (`lh_session`) is host-only (no `Domain`): browsers never send it to the notebook host, and the
  notebook host ignores it (and `Authorization`) anyway.
- **Capability.** `…/session/embed` mints a token signed by the api (HMAC, a key made at start), bound to the project,
  the notebook session and the learner's login session, valid 60 s and **once**. The iframe's first request
  `GET <origin>/api/p/{p}/nb/{session}/?token=…` redeems it: 303 to the same URL without `token` (other query
  parameters kept) with `Set-Cookie: lh_nb=<signed>; Path=/api/p/{p}/nb/{session}/; HttpOnly; SameSite=Lax`
  (+ `Secure`), host-only. Every later request (assets, marimo's api, the WebSocket) carries that cookie; it is valid
  for that project and session only (checked, not just by its path), while the login session lives (logout or
  revoking the device ends it), at most 12 h. A wrong, used, expired or foreign token: 401 (JSON
  `{"detail": "this notebook link has expired: open the notebook again in learnhub"}`).
- **Framing.** Responses on the notebook host carry `Content-Security-Policy: frame-ancestors <the app's origin>`
  (`LEARNHUB_APP_ORIGIN`, else the `Origin` of the embed request), `X-Content-Type-Options: nosniff`. The web embeds
  `<iframe sandbox="allow-scripts allow-same-origin allow-downloads allow-popups allow-forms allow-modals">`, never
  `allow-top-navigation`. `allow-same-origin` is safe here: the frame's origin is the notebook host, not the app, so
  it can't reach the app's DOM, storage or cookies; marimo needs it for its own api calls, WebSocket and storage.
- **Same site.** `nb.<host>` and `<host>` must be the same site (same registrable domain) so the `lh_nb` cookie is a
  first-party cookie in the iframe: Safari and WKWebView block third-party cookies in frames. `sslip.io` is not on
  the public suffix list, so `nb.learnhub.5.9.39.154.sslip.io` and `learnhub.5.9.39.154.sslip.io` are one site. A
  move to another domain must keep the notebook host a subdomain of the app's registrable domain.
- **Local runs and tests.** The notebook host is the same api on a second port (another port is another origin and
  the same site): `python -m learnhub.devserve --port 8931 --port 9931` with
  `LEARNHUB_NOTEBOOK_ORIGIN=http://127.0.0.1:9931` (`apps/web/scripts/test-server.sh` does this and also starts the
  sandbox runner locally, or with `LH_SANDBOX_IMAGE=<tag>` the sandbox image in Docker, ports on 127.0.0.1 only). pytest
  uses `https://nb.testserver` (`conftest.nb_open`).

### The proxy: `/api/p/{p}/nb/{session}/…` (notebook host only)

Every method (GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS) and WebSocket upgrades under that prefix go to the
session's marimo server, which runs with `--base-url /api/p/{p}/nb/{session}`, so paths are forwarded unchanged
(`Session.url` is that path; on the notebook host). The proxy needs the `lh_nb` cookie above, accepts a WebSocket only
with no `Origin` or the notebook host's, adds marimo's own bearer token, and passes on neither the browser's `Cookie`,
`Authorization`, `Origin` nor `Referer` (nor cookies marimo set earlier); it drops marimo's `Set-Cookie`. The editor
page (`…/{session}/`) gets a small stylesheet that hides marimo's "Missing packages → Install" alert (nothing can be
installed; only the preinstalled packages exist) and the file name / sandbox path in its header. Errors: 401 no or bad
notebook cookie, 404 no such session (or another project's; also every path on the wrong host), 410 ended, 502 marimo
unreachable; WebSocket closes 4401 / 4403 / 4404 / 1011.

Proxied traffic (HTTP and WebSocket messages) counts as activity for the idle timeout.

### Sync rules

Synced paths: everything under `notebooks/` except `__marimo__/cache/`, `__pycache__/`, `.ipynb_checkpoints/` and
`artifacts/` (a notebook's large results: blob store plus a manifest, [14 §Artifacts](14-gpu-notebooks.md)).
Files a notebook writes elsewhere in its copy stay in the sandbox and are lost when the session ends.

- Editor changed a file, workspace didn't → written into the workspace (your edit, quiet-period commit).
- Except a session json from the editor with no output at all (marimo writes one when the editor opens without
  running anything, and when it shuts down): it never replaces stored outputs, so the last outputs keep showing.
- Workspace changed (a tutor edit, an undo, a job) and the editor didn't → pushed into the session; marimo reloads
  the notebook.
- Both changed since the last sync → **the editor wins**: its version is written into the workspace, the workspace
  version is kept as a git blob and reported as a `<Conflict>` (in the sync result, the `notebook_sync` event and
  `Session.conflicts`). The runner also refuses to overwrite a file the editor changed after the api last looked
  (the next round then writes the editor's version).

## Live channel events (project WebSocket, `{"id": "", "type", "payload"}`)

| type | payload | when |
|---|---|---|
| `notebook_session` | `{"session": <Session>}` | a session started (state `running`) or ended (`stopped`, with `reason`) |
| `notebook_sync` | `{"session", "notebook", "written", "pushed", "conflicts", "skipped"}` | a sync round moved something |
| `job` | `{"job": <Job>}` | a job was created or changed (status, progress, cost, result, log count) |
| `job_log` | `{"job_id": "job_…", "line": <LogLine>}` | a job logged a line |

Writes also send the usual `file_changed` and `commit` events.

## Background jobs

A job runs a registered handler without the learner. Records and logs are plain files under
`<data_dir>/jobs/<project>/` (`/data/server/jobs/…` in production, not in git): `<id>.json` and `<id>.log.jsonl`.

### `<Job>`

```json
{"id": "job_018c3f2a1b2c9f3e2a", "project": "p", "kind": "notebook_run", "title": "Run notebook graph_intro",
 "status": "queued | running | done | failed | cancelled", "chat_id": "c_…" | null, "params": {…},
 "created": "<iso>", "started": "<iso>" | null, "finished": "<iso>" | null,
 "cost_usd": 0.0, "cost_cap_usd": 1.0, "progress": "short text" | null,
 "result": {"paths": ["notebooks/…"], …}, "error": "message" | null, "log_lines": 5}
```

`<LogLine>`: `{"n": 3, "t": "<iso>", "level": "info | error", "msg": "…"}` (`n` counts from 1 per job).

- Ids sort by creation time. At most 2 jobs run per project; the rest stay `queued` and start in creation order.
- A restart of the api ends every `queued` and `running` job as `failed` with `error: "server restarted"` (and logs
  `failed: server restarted`).
- `failed` jobs carry `error`: `"cost cap reached ($1.02 of $1.00)"`, `"<ExceptionType>: <message>"`, … .
- A job's log always starts `queued: <title>`, `started`, and ends with `done`, `cancelled`, or `failed: <error>`.

### REST

| Route | Answer |
|---|---|
| `GET /api/p/{p}/jobs?status=<status>&limit=50` | 200 `[<Job>]`, newest first (`limit` ≤ 500) |
| `POST /api/p/{p}/jobs` `{"kind", "title"?, "params"?: {}, "chat_id"?, "cost_cap_usd"?: 0..50}` | 201 `<Job>`; 400 unknown kind |
| `GET /api/p/{p}/jobs/{id}` | 200 `<Job>`; 404 |
| `GET /api/p/{p}/jobs/{id}/log?after=0&tail=200` | 200 `{"job_id", "status", "lines": [<LogLine>], "last": <n of the last line>}` |
| `POST /api/p/{p}/jobs/{id}/cancel` | 200 `<Job>` (now `cancelled`, or unchanged when it had already ended); 404 |

Log streaming: `GET …/log?tail=200` for the start, then append `job_log` events whose `line.n > last`; after a
reconnect, `GET …/log?after=<last n seen>` fills the gap (`after` > 0 returns every later line, up to 5000).

### Handler interface (Python)

```python
from learnhub.jobs import JobContext, JobCancelled, CostCapExceeded

async def build_notebook(ctx: JobContext, params: dict) -> dict | None:
    await ctx.log("planning")                       # a log line (+ job_log event); level="error" for problems
    await ctx.set_progress("writing cells")         # short status shown on the job card (None clears it)
    ctx.check_cancelled()                           # raises JobCancelled once the job was cancelled
    await ctx.add_cost(0.12)                        # count spend; raises CostCapExceeded at the cap -> failed
    ctx.remaining_usd()                             # budget left (inf without a cap)
    async with ctx.turn("built notebook graph_intro") as turn:   # one `ai: …` commit
        await turn.put("notebooks/graph_intro.py", src.encode())
    await ctx.set_result(paths=["notebooks/graph_intro.py"])     # merged into job.result
    return {"paths": [...]}                         # also merged into job.result; status -> done

# registration, once at startup (State.__init__ in main.py registers notebook_run the same way):
state.jobs.register("notebook_build", build_notebook)
# starting one (a tutor tool, a route):
job = await state.jobs.submit(project, "notebook_build", "Build notebook: graph intro", {"topic": "…"},
                              chat_id=chat_id, cost_cap_usd=1.0)   # -> Job (job.public() is the JSON above)
```

- `ctx.job` is the `Job` (mutable; persisted by the ctx methods), `ctx.state` the api's `State` (`workspace(p)`,
  `notebooks`, `tutor`, `hub`, `jobs`), `ctx.ws` the project's `Workspace`.
- Cancellation cancels the handler's task: `asyncio.CancelledError` is raised at its next `await`; `ctx.cancelled`
  is also set first. Writes already made in a `ctx.turn()` are still committed (the turn's commit is shielded).
  Don't swallow `CancelledError`.
- Any other exception ends the job `failed` with `"<Type>: <message>"`.
- `add_cost` only counts against the job's own cap. Model runs must still go into the cost ledger
  (`state.tutor.ledger.add({...,"kind": "job", "job": ctx.job.id})`) and respect the daily/monthly caps
  (`state.tutor.ledger.check()`), like chat turns.
- The default cap is `LEARNHUB_JOB_COST_CAP_USD` (1.0); concurrency `LEARNHUB_JOBS_PER_PROJECT` (2).

### Built-in kind `notebook_run`

`params: {"notebook": "<slug>", "timeout"?: <s, ≤ 300>}`. Runs the notebook headless on the workspace's current
files, writes its session json in one `ai: ran notebook <slug>` commit, pushes it to an open editor, logs marimo's
output and one `error` line per failing cell (`cell <index>: <Name>: <message>`).
`result: {"paths": ["notebooks/__marimo__/session/<slug>.py.json"], "exit_code": 0 | 1, "errors": <failing cells>}`.
A failing cell does not fail the job (its outputs are the point); a timeout or the memory limit does.

## Python API for the tutor (stage 2)

```python
from learnhub.notebooks import (NotebookError, SandboxDown, notebook_path, session_json_path, read_outputs,
                                parse_session)
nb = state.notebooks

run = await nb.run(project, slug, timeout=None)  # headless, ≤ notebook_run_timeout (300 s); writes nothing
# -> {"ok": bool, "exit_code": int, "timed_out": bool, "killed": str | None, "output": str (marimo's log),
#     "files": {path: bytes} (changed under notebooks/: the session json), "deleted": [...], "skipped": [...],
#     "session": <session json dict> | None, "cells": [<parsed cell>]}
paths = await nb.write_run(turn, run)          # write its session json into a workspace turn
out = read_outputs(ws, slug)                    # stored outputs: {"path", "updated", "marimo_version", "cells"} | None
results = await nb.sync_project(project, slug)  # after writing notebooks/<slug>.py in a turn: push it to an open
                                                # editor now -> [<SyncResult>] ([] when no session is open)
nb.find(project, slug)                          # the running NbSession or None (is the learner editing it?)
await nb.discarded(ws, conflict["discarded_sha"])  # the version a conflict replaced (bytes) or None
await nb.create(ws, title, slug=None)          # same as POST …/notebooks
```

- A headless run copies the project's working tree, so files written in an open turn (not yet committed) are used.
- Errors: `NotebookError(status, message)` (404 no notebook, 400 bad slug, 503 busy); `SandboxDown` (a
  `NotebookError` with status 503) when the sandbox has no token or can't be reached.
- Images for a vision model: `for c in run["cells"]: for o in c["outputs"]: if o["kind"] == "image": o["data"]`
  (bytes, `o["mimetype"]`: `image/png`, `image/svg+xml`, …).
- Edits while the learner has the editor open: write the file in the turn, then `sync_project`. If the result has a
  conflict for the path, the learner's version won and yours is in `discarded_sha`: tell the learner, don't retry
  blindly.

## Sandbox runner routes (internal; the api is the only client)

`Authorization: Bearer $LEARNHUB_SANDBOX_TOKEN`. Documented in `apps/server/sandbox/runner.py`: `GET /nb`,
`POST /nb/start`, `GET /nb/<id>`, `POST /nb/<id>/touch`, `GET /nb/<id>/changes`, `POST /nb/<id>/ack`,
`POST /nb/<id>/files`, `DELETE /nb/<id>`, `POST /nb/run`, and the artifact and pod routes of
[14](14-gpu-notebooks.md). Sessions listen on ports 8100+ of the `sandbox` service on
the internal network; data on the `sandbox-data` volume (`/data/sessions`, `/data/runs`, `/data/cache`).

## Settings

| Env | Default | |
|---|---|---|
| `LEARNHUB_NOTEBOOK_IDLE_SECONDS` | 900 | idle timeout of a session |
| `LEARNHUB_NOTEBOOK_SYNC_SECONDS` | 2 | sync interval |
| `LEARNHUB_NOTEBOOK_RUN_TIMEOUT` | 300 | headless runs |
| `LEARNHUB_NOTEBOOK_HOST` | host of `LEARNHUB_SANDBOX_URL` | where session ports are reached (internal) |
| `LEARNHUB_NOTEBOOK_ORIGIN` | "" (no proxy) | the notebook host's public origin, e.g. `https://nb.learnhub.5.9.39.154.sslip.io` |
| `LEARNHUB_APP_ORIGIN` | the embed request's `Origin` | the only origin allowed to frame the editor |
| `LEARNHUB_JOBS_PER_PROJECT` | 2 | running jobs per project |
| `LEARNHUB_JOB_COST_CAP_USD` | 1.0 | default cap per job |
| `LEARNHUB_NOTEBOOK_BUILD_MAX_REQUESTS` | 60 | model requests per `notebook_build` |
| `LEARNHUB_NOTEBOOK_BUILD_MAX_RUNS` | 12 | headless runs per `notebook_build` |
| GPU, artifacts, egress | | see [14 §Settings](14-gpu-notebooks.md) |
| sandbox `SANDBOX_NB_MEMORY_MB` | 2048 | per session (and per headless run) |
| sandbox `SANDBOX_NB_MAX_SESSIONS` | 3 | sessions at once |
| sandbox `SANDBOX_NB_ADDRESS_SPACE_MB` | 8192 | RLIMIT_AS per process |
| sandbox `SANDBOX_NB_IDLE_SECONDS` | 1800 | the sandbox's own safety net when the api stops touching a session |

## Stage 2: the tutor and notebook builds

Code: `learnhub/tutor/nbtools.py` (the tutor's tools), `learnhub/tutor/nbbuild.py` (the `notebook_build` job),
`learnhub/tutor/nbcommon.py` (cards, links, notes, outputs for the model), `learnhub/nbcells.py` (reading and
editing cells without marimo).

### Links

A notebook is linked like a note: **`lh://notebook/notebooks/<slug>.py`** (the full workspace path after
`lh://notebook/`). The tutor writes these in answers (`[Karate centrality](lh://notebook/notebooks/karate.py)`); job
cards and tool results carry them as `link`. A parser should also accept `lh://notebook/<slug>.py` and
`lh://notebook/<slug>` (the server's `slug_of` does). Clicking one opens the notebook (starts or joins its session).

### Job kind `notebook_build`

`params: {"notebook": "<slug>", "path": "notebooks/<slug>.py", "title", "goal", "context": "<chat excerpt + the
tutor's notes>", "model": "<the chat's model id>", "rework": bool}`. Started by the tutor's `start_notebook` (with
`chat_id` = the chat), or `POST …/jobs` with that kind. Title `Build notebook: <title>`.

An AI agent (the chat's model, else the default tutor model) writes the notebook, runs it headless in the sandbox,
reads every cell's status, outputs and errors and sees the figures as images (a model without image input gets them
described by `LEARNHUB_TUTOR_VISION_MODEL`), fixes and reruns until it runs cleanly or a limit hits:

- the job's cost cap (`cost_cap_usd`, default `LEARNHUB_JOB_COST_CAP_USD` = $1): every model response is added to the
  job (`cost_usd` grows while it runs) and to the cost ledger (`costs.jsonl`, `kind: "job"`, `job: <id>`,
  `chat: <chat id>`); the daily/monthly caps are checked before every request (over them: the job fails with
  `CostCapReached: Daily cost cap reached …`);
- `LEARNHUB_NOTEBOOK_BUILD_MAX_REQUESTS` (60) model requests (then it ends `done` with `ok: false` if it still fails);
- `LEARNHUB_NOTEBOOK_BUILD_MAX_RUNS` (12) headless runs.

Everything goes into one workspace turn, committed `ai: notebook <slug>` when the job ends however it ends: the
notebook and the session json of its last run (so a cancelled or capped build keeps what it wrote; a capped build
gets a last headless run first, which costs nothing). An open editor gets the file by the normal sync.

Log lines (`job_log`), in order: `queued: …`, `started`, `building notebooks/<slug>.py with <model>` (or
`reworking`), `writing the notebook (7 cells)`, `replaced cell 3 (of 7)` / `inserted a cell after cell 2 (of 8)` /
`deleted cell 4 (of 6)`, `running the notebook (run 2)`, `error in cell 3: NameError: name 'G' is not defined,
fixing` (level `error`; the root cause only, not marimo's "Ancestor raised" echoes), `ran cleanly`,
`notebooks/<slug>.py: runs cleanly, 2 run(s)`, `done` | `stopped at the cost cap; keeping what is written` +
`failed: cost cap reached ($1.02 of $1.00)` | `cancelled`. `progress`: `planning`, `writing 7 cells`,
`editing: replaced cell 3`, `running (run 2)`.

`result` (set at the start, completed at the end):

```json
{"paths": ["notebooks/karate.py", "notebooks/__marimo__/session/karate.py.json"],
 "notebook": "notebooks/karate.py", "link": "lh://notebook/notebooks/karate.py", "title": "Karate centrality",
 "model": "moonshotai/kimi-k3.1-pro", "ok": true, "errors": [], "runs": 2,
 "summary": "2-4 sentences: what the notebook shows"}
```

`errors` (when `ok` is false): `[{"cell": 3, "name": "NameError", "message": "…"}]`. A cancelled or failed job has
the first five keys (`ok` etc. are missing).

### Chat records

Tool calls in an assistant message (`tools: [{name, args, status, summary?, offset?, ref?, card?}]`, as stored in
`chats/<id>.jsonl`, sent live in `chat_tool` and returned by `GET …/chats/{id}`) carry a `card` for two tools:

`start_notebook` → a **job card**:

```json
{"type": "job", "job_id": "job_018c3f2a1b2c9f3e2a", "kind": "notebook_build", "title": "Build notebook: Karate
 centrality", "status": "queued | running | done | failed | cancelled", "progress": "running (run 2)" | null,
 "cost_usd": 0.04, "cost_cap_usd": 1.0, "error": null | "cost cap reached ($1.02 of $1.00)",
 "created": "<iso>", "finished": "<iso>" | null,
 "notebook": "notebooks/karate.py", "link": "lh://notebook/notebooks/karate.py", "ok": true}
```

`ok` appears once the build has ended `done` (false: it still has failing cells). The stored card is a snapshot;
`GET …/chats/{id}` returns every job card refreshed from the job as it is now, and the next turn of the chat stores
the refreshed card. Live: update the card from `job` events with the same `job_id` (same fields: `status`,
`progress`, `cost_usd`, `error`, `result.ok`; `job_log` for a log view). `job_card` in nbcommon.py builds it.

`edit_notebook` → a **notebook card**:

```json
{"type": "notebook", "path": "notebooks/karate.py", "link": "lh://notebook/notebooks/karate.py",
 "edits": ["replaced cell 3", "inserted a cell after cell 3"], "applied": true, "ok": true}
```

`applied: false`: the learner's open editor changed the notebook at the same moment; their version was kept and the
change is not in the file (the answer says so). `ok` (present when it ran after the edit): the notebook ran cleanly.

Every notebook tool's record also has `ref: {"path": "notebooks/<slug>.py"}`.

User messages may carry **`job_notes`**: `[{"job_id", "status", "text"}]`, the jobs started in this chat that ended
before this message (each told to the tutor once, in this message's context). The web may ignore them or show a
small "build finished" divider; the job card already shows the outcome.

### The open notebook in the tutor's context

`get_view_state` (and the `view_state` the web reports) may carry **`notebook: {"path": "notebooks/<slug>.py",
"cell"?: <0-based index in file order> | "<marimo cell id>"}`** when the learner has a notebook open (alongside or
instead of `source`/`page`). The tutor then gets the notebook's path, title, cell count and, with `cell`, that cell's
code, status, text output, errors and figure count; "this cell" means it. Cell indices are the order of the cells in
the file, which is also the order of `cells` in `GET …/outputs` (so `cell` = the index of the cell whose output
the learner looks at; a marimo cell id is matched against the stored outputs' `id`). The web app sends only `path`
(the editor is on the notebook host, so the app can't see the learner's cell; see stage 3); `cell` is for clients that
can; without it the tutor gets the notebook's path, title and cell count. `chat_send` may carry the same
`notebook: {"path"}` (the focused tab's, stored on the user message); it is used when the view state has no
notebook (e.g. the device didn't answer `get_view_state` in time).

### Tutor tools

| Tool | Does |
|---|---|
| `start_notebook(goal, title, notebook?, context?)` | submits `notebook_build` for a new notebook (slug from the title, unique; never a package name) or a rework of `notebook`; returns `{job_id, status, notebook, link, cost_cap_usd}`; the job card |
| `list_jobs(status?)`, `job_status(job_id)`, `cancel_job(job_id)` | the project's jobs; status adds the result and the last 15 log lines |
| `read_notebook(path, run=false)` | cells: number, kind, code, status (`ok`/`error`/`empty`/`not run`), `stale` (code changed since the stored outputs), text outputs, errors with tracebacks, console, figure count; `run=true` runs it first |
| `view_notebook_output(path, cell)` | the cell's figures (PNG/JPEG, up to 4) as images for the model |
| `edit_notebook(path, edits? \| source?, run=true)` | `edits: [{op: replace\|insert_after\|delete, cell, code?}]` (cell bodies; indices before the edits) or a whole file; written in the chat turn, pushed to an open editor at once (`sync_project`), then run headless; reports a conflict with the open editor instead of retrying |

Before reading or editing, the tools pull an open editor's latest edits into the workspace.

## Stage 3: the web app

Code: `apps/web/src/lib/notebooks.ts` (api, jobs store, logs), `components/NotebookView.tsx` (the tab),
`components/JobsPanel.tsx`, `components/chat/NotebookCards.tsx` (job and notebook cards), Home's Notebooks section.

- **Tab and route.** A notebook is a tab of kind `notebook` (`{kind: "notebook", path: "notebooks/<slug>.py"}`), route
  `/p/{p}/notebooks/<slug>`, opened by Home, ⌘K, `lh://notebook/…` links (all three forms) and chat cards. Opening it
  calls `POST …/session {client: <tab id>}`, then `…/session/embed`, and loads the iframe; marimo shows the stored
  outputs stale until a cell runs. The tab heartbeats every 30 s (also hidden), stays mounted when another tab is
  shown (the editor keeps its state), and `DELETE …/session?client=<tab id>` when it closes (or the workspace goes
  away). Reloading the page does not leave (the session's 15-minute idle stop cleans up); the reloaded tab rejoins.
  A `notebook_session` event with `state: stopped` shows the reason and "Open again"; 429 says three are open.
- **Chat context.** With a notebook tab focused, `chat_send` carries `notebook: {"path"}`; `view_state` and
  `get_view_state` carry `notebook: {"path"}` (focused tab, else one on screen). `cell` is not sent: the editor is
  on another origin and the web can't see which cell the learner looks at.
- **Cards.** A tool record's `card` with `type: "job"` renders as a job card (title, status, progress, elapsed,
  cost, Log, Cancel), live from `job` events by `job_id` (the job is fetched once if the store lacks it); when `done`
  with a `notebook` it becomes an attachment that opens the notebook (`ok: false`: "Built, but some cells still
  fail"). `type: "notebook"` renders as an attachment with the edits; `applied: false` says the learner's open edits
  were kept. `job_notes` on user messages are ignored.
- **Jobs.** ⌘K "Jobs" and a spinner with a count in the tab bar (only while something is queued or running) open the
  jobs panel: the latest 30 jobs, each opens to its log (`tail=200`, then `job_log`, refilled after a reconnect) with
  Cancel and, for a finished notebook job, Open notebook.
- **GPU notebooks** ([14 §Web](14-gpu-notebooks.md)): a notebook whose header asks for a GPU opens on a choice
  ("Open (CPU)", "Open on GPU · ~$X/h") unless a session already runs; a GPU session shows "Starting a GPU…" with time
  and cost, then the editor with a small cost meter; the jobs panel shows a GPU job's GPU, spend, pod and output.
- **iPad.** The iframe scrolls and takes touch by itself. While it has the focus (`document.activeElement` is the
  iframe) the app counts as typing for `lib/keyboard.ts` and ends above the keyboard. Keys typed inside the editor
  never reach the app (⌘K, ⌘J work after tapping outside it; the shell's forwarded tab keys always work).
