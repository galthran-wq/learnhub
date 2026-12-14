# 14: GPU notebooks on RunPod

Notebooks ([13](13-notebooks-contract.md)) run in the CPU sandbox by default. A notebook that needs a GPU runs on a
RunPod pod instead: a live session ("Open on GPU"), or a `notebook_build` job that trains there. The pod runs the
**same runner code** as the sandbox (`apps/server/sandbox/runner.py` + `notebooks.py`); the api talks to it exactly
like to the sandbox runner (bearer token, same routes), only the address changes. Everything else is reused: sessions,
sync, the proxy, the notebook host, builds. Trained weights and other large results go into the blob store, so the
notebook later opens on the CPU sandbox and shows its curves and predictions without a GPU.

Code: `learnhub/gpu.py` (RunPod client, pods, spend, the notebook header), `learnhub/artifacts.py` (manifests, moving
artifacts between the blob store and runners), `learnhub/notebooks.py` (compute targets), `learnhub/tutor/nbbuild.py`
(GPU builds), `apps/server/sandbox/pod.sh` (the pod's start script), `apps/server/egress/proxy.py` (the sandbox's
internet), routes in `learnhub/main.py`.

## Compute targets

| Target | Where | Reached at | Token |
|---|---|---|---|
| `cpu` | the `sandbox` Compose service (gVisor) | `LEARNHUB_SANDBOX_URL`, sessions on `LEARNHUB_NOTEBOOK_HOST:8100+` | `LEARNHUB_SANDBOX_TOKEN` |
| `gpu` | a RunPod pod, one per GPU session or GPU job | `https://<pod>-8080.proxy.runpod.net` (runner), `https://<pod>-8100.proxy.runpod.net` (marimo) | a random token per pod |

- The api always calls the pod (api → pod), never the reverse. The pod has a public URL, so **everything on it needs
  a token**: the runner's routes its bearer token (only `GET /health` is open), marimo its own token (made by the
  runner per session, sent by the api's proxy as `Authorization: Bearer`, as for the sandbox).
- One pod serves one session or one job, then it is **terminated** (never stopped; no network volumes).
- A pod starts from `LEARNHUB_GPU_IMAGE` (`runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04`: torch 2.4.1 with
  CUDA 12.4) with no custom image: `dockerArgs` unpacks the runner code from the env (`LH_CODE`: a gzip tarball of
  `runner.py`, `notebooks.py`, `pod.sh`, base64, ~15 KB) and runs `pod.sh`, which installs the pinned packages
  (`LEARNHUB_GPU_PACKAGES`, ~20 s) and starts the runner in pod mode. Container up ~10 s, proxy reachable ~25 s, runner
  ready ~45-60 s after the deploy.
- Pod mode (`SANDBOX_POD=1`): the runner keeps its own copy of the project under `/lh/repos` (the api uploads it,
  `POST /project`), sessions and runs have no memory or address-space limit (CUDA reserves huge address space), at
  most one session, headless runs up to 12 h, and the watchdog below.
- Internet is open on pods (datasets, `pip`).

### What a pod gets

Only what the notebook needs: the project's synced `notebooks/` files ([13 §Sync rules](13-notebooks-contract.md))
and the artifacts of the notebook it runs, plus in its env `LH_TOKEN` (the runner's one-time random token),
`LH_WATCHDOG_SECONDS` and the code. `RUNPOD_API_KEY` stays in the api's env (compose gives it to the api only, never
to the sandbox or a pod). RunPod itself injects `RUNPOD_POD_ID` and a **pod-scoped** key into every pod (it can read
and terminate that pod only; `myself` is unauthorized with it); the watchdog uses those. Kernels get neither: their
env is built from scratch (`child_env`), as in the sandbox.

## The notebook header

A notebook asks for a GPU in marimo's PEP 723 script header (before `import marimo`):

```python
# /// script
# [tool.learnhub]
# gpu = "RTX A4000"            # one GPU, or a list in order of preference: ["RTX A4000", "RTX 3090"], or "any"
# ///
import marimo
```

- A name matches a RunPod GPU type whose id or display name contains it (case-insensitive): `"A4000"` →
  `NVIDIA RTX A4000`. Each wanted GPU is tried on community cloud, then secure cloud. `"any"` (or `true`) is
  `LEARNHUB_GPU_TYPES`, the default fallback list.
- No header (or no `gpu`): the notebook is a CPU notebook; it opens on the sandbox as before. Builds can still use a
  GPU (`gpu` in the job's params).
- `GET …/notebooks` lists `"gpu": ["RTX A4000"] | null` per notebook (what the header asks for).

Default `LEARNHUB_GPU_TYPES` (the community cloud is cheapest but often out of stock; secure cloud is the fallback):
`NVIDIA RTX A4000:COMMUNITY, NVIDIA RTX A4500:COMMUNITY, NVIDIA RTX A5000:COMMUNITY, NVIDIA GeForce RTX 3090:COMMUNITY,
NVIDIA RTX 4000 Ada Generation:COMMUNITY, Tesla V100-SXM2-16GB:COMMUNITY, NVIDIA GeForce RTX 3080:COMMUNITY,
NVIDIA RTX 2000 Ada Generation:SECURE, NVIDIA RTX A4000:SECURE, NVIDIA RTX A4500:SECURE, NVIDIA RTX A5000:SECURE`.
A deploy walks the list until one starts (`SUPPLY_CONSTRAINT` → the next).

## Starting a pod

1. Check: `RUNPOD_API_KEY` set (else 503 "GPUs are not set up"), the month's GPU spend under its budget (else 403).
2. `podFindAndDeployOnDemand` for each candidate (`gpuCount 1`, `volumeInGb 0`, `containerDiskInGb 30`, name
   `learnhub-<instance>-<s|j>-<hex>`, ports `8080/http,8100/http`) until one is created; its `costPerHr` is recorded.
3. Wait until the runner answers `GET /nb` with the pod's token (≤ `LEARNHUB_GPU_START_TIMEOUT`, 600 s; RunPod's proxy
   answers for the port before anything listens), then `GET /pod`: a failed package install fails the start with
   pip's last lines. Then upload the project's notebooks and the notebook's artifacts.
4. A failure anywhere terminates the pod.

**Cost** of a pod = (now or its end − its creation) × `costPerHr`, from the deploy on (RunPod bills from there). This
is what the caps and the meter use; RunPod's own bill may differ by seconds.

## Guards against a runaway bill

| Guard | Default | What happens |
|---|---|---|
| per GPU session cap | `LEARNHUB_GPU_SESSION_CAP_USD` = 2 | the session ends (`reason: "gpu cost cap ($2.00)"`), edits synced, pod terminated |
| GPU session idle | `LEARNHUB_GPU_IDLE_SECONDS` = 600 | no heartbeat and no proxied traffic: ends `idle` (CPU sessions: 15 min) |
| per job GPU cap | `LEARNHUB_GPU_JOB_CAP_USD` = 3 (`params.gpu_cap_usd`, ≤ 50) | the job fails `GPU cost cap reached ($3.01 of $3.00)`, keeping what it wrote; separate from the model cap (`cost_cap_usd`, $1) |
| monthly GPU budget | `LEARNHUB_GPU_MONTHLY_BUDGET_USD` = 20 | ended pods this month + running pods so far; at the budget, GPU options are disabled (403) and running pods are ended |
| pod watchdog | `LEARNHUB_GPU_WATCHDOG_SECONDS` = 900 | the pod terminates itself when the api hasn't called it for that long (the api calls every pod at least every 60 s) |
| orphans | at api start and every 5 min | any pod named `learnhub-<instance>-…` the api doesn't know is terminated |

- The caps are checked every 10 s by the api's pod loop, and before every model request and during every wait of a
  GPU build.
- **The watchdog** is a thread of the pod's runner: every authorized request resets it; past the limit it stops every
  marimo and run, then calls RunPod's GraphQL `podTerminate(podId: $RUNPOD_POD_ID)` with the pod-scoped key RunPod
  injects (retrying every 30 s; `runpodctl remove pod` as a second way). Verified: a pod terminated itself this way.
  A process exit alone is **not** enough: RunPod restarts the container and keeps billing (verified: the pod stayed
  `RUNNING`, the container restarted every ~25 s).
- `<instance>` is `LEARNHUB_GPU_INSTANCE` (`main` in production), so a dev or test server sharing the RunPod account
  never terminates production's pods.
- Spend is kept in `<data_dir>/gpu/spend.jsonl` (one line per pod when it ends: `{pod, name, kind, project, ref, gpu,
  cloud, cost_per_hr, created, ended, seconds, cost_usd}`) and `<data_dir>/gpu/pods.json` (the live pods, so a
  restarted api terminates them and books their cost up to then).

## Live GPU sessions

`POST /api/p/{p}/notebooks/{slug}/session` `{"client"?, "compute"?: "cpu" | "gpu"}` (default `cpu`).

- `gpu` answers at once with the session in state **`starting`** (`compute: "gpu"`, `gpu: null` until the deploy
  begins); the pod starts in the background
  and a `notebook_session` event says `running` (or `stopped` with the reason: no GPU in stock, budget, boot
  failure). `GET …/session` and the heartbeat work while starting; `…/embed` answers 409 until running.
- A running session for the notebook on the other target: 409 (`"this notebook is open on the CPU sandbox; close it
  first"`). Joining a session on the same target works as before.
- From then on it is an ordinary session ([13 §Live sessions](13-notebooks-contract.md)): the same sync (every 2 s), the
  same proxy and notebook host; the proxy's upstream is `https://<pod>-8100.proxy.runpod.net`.
- Ends: as a CPU session, plus the session cap and the 10-minute idle. At the end: a last sync, the notebook's
  artifacts are pulled into the blob store (below), the pod is terminated.
- An api restart ends GPU sessions without their last sync (edits of the last ~2 s may be lost); their pods are
  terminated as orphans.

`<Session>` gains:

```json
{"compute": "cpu | gpu", "state": "starting | running | stopped",
 "gpu": null | <Pod>}
```

`<Pod>` (sessions, jobs, `GET /api/gpu`):

```json
{"pod": "<runpod id> | null", "kind": "session | job", "project": "p", "ref": "<session or job id>",
 "gpu": "NVIDIA RTX A4000 | null", "cloud": "COMMUNITY | SECURE | null", "cost_per_hr": 0.17,
 "status": "deploying | booting | ready | ending | ended | failed", "message": "short text | null",
 "created": "<iso>", "ready": "<iso> | null", "ended": "<iso> | null", "cost_usd": 0.004, "cap_usd": 2.0}
```

### `GET /api/p/{p}/notebooks/{slug}/gpu` → 200

What "Open on GPU" would get: `{"wanted": ["RTX A4000"] | null, "available": true, "gpu": "NVIDIA RTX A4000",
"cloud": "COMMUNITY", "price_per_hr": 0.17, "reason": null | "GPU budget used ($20.00 of $20.00)" | "no GPU in
stock" | "GPUs are not set up on this server", "session_cap_usd": 2.0, "idle_seconds": 600}`. The price is the first
wanted GPU in stock (`gpuTypes.lowestPrice.stockStatus`), cached 2 min; the deploy may still land on a later one.

### `GET /api/gpu` → 200

`{"configured": bool, "enabled": bool, "reason": null | "…", "month_usd": 1.23, "budget_usd": 20.0, "pods": [<Pod>]}`.

## GPU builds (`notebook_build` with `gpu`)

`params.gpu`: `true` / `"any"` / a GPU name / a list (as the header); `params.gpu_cap_usd` (default 3). The tutor's
`start_notebook(…, gpu=…)` sets them when training needs a GPU (refused at once when GPUs are off or the budget is
used). Only `params.gpu` makes a GPU build: a rework of a GPU notebook that doesn't retrain runs on CPU. A GPU build
writes the header into the notebook (and puts it back when a rewrite drops it).

- The job starts one pod for its whole life (log `starting a GPU: NVIDIA RTX A4000 (community, $0.17/h)`, then
  `GPU ready after 52 s`), and terminates it when it ends, however it ends (log `GPU pod ended: 14 min, $0.04`).
- The agent's `run_notebook(train="off" | "smoke")` runs the notebook headless **on the pod** (≤ 15 min), with
  `LEARNHUB_TRAIN` set to `""` or `"smoke"`.
- `train_notebook(timeout_minutes)` starts the full run (`LEARNHUB_TRAIN=full`, ≤ 12 h) and **the job waits without
  the model**: the tool call is pending, no model request is made while it trains (no tokens). The wait logs the run's
  stdout tail every 30 s (`job_log`) and keeps `job.gpu` current (status, elapsed, cost, `tail`); the caps and
  cancellation are checked every 10 s. When it ends, the new artifacts are pulled into the blob store and the agent
  gets the outputs, figures and the artifact list, and goes on.
- `check_on_cpu()` runs the notebook headless on the **CPU sandbox** with its artifacts materialized and
  `LEARNHUB_TRAIN` unset: the "view anywhere" test. The job also runs it once at the end and records
  `result.cpu_ok`; the committed session json is that CPU run's (what opening on CPU shows).
- Two caps: the model's (`cost_cap_usd`, the existing $1; `job.cost_usd`) and the GPU's (`job.gpu.cap_usd`, $3;
  `job.gpu.cost_usd`). Either one ends the build (`failed`, keeping what is written).

`<Job>` gains `"gpu": null | <Pod> + {"tail": "<last ~2000 chars of the run's output>", "run": "training | test |
null"}`. `result` gains `"gpu": "NVIDIA RTX A4000"`, `"gpu_cost_usd"`, `"artifacts": ["notebooks/artifacts/<slug>/…"]`,
`"cpu_ok": bool`.

### Train once on GPU, view anywhere on CPU

The build prompt teaches this shape (and the tutor's `edit_notebook` keeps it):

```python
@app.cell
def _(mo):
    import os, json, torch
    ART = mo.notebook_dir() / "artifacts" / "gcn_cora"   # artifacts of this notebook
    ART.mkdir(parents=True, exist_ok=True)
    TRAIN = os.environ.get("LEARNHUB_TRAIN", "")         # "full" on GPU training runs, "smoke": a few steps
    device = "cuda" if torch.cuda.is_available() else "cpu"
    return ART, TRAIN, device

@app.cell
def _(ART, TRAIN, device):
    if TRAIN:                                            # runs only in training runs
        ...train on `device`, epochs = 3 if TRAIN == "smoke" else 200...
        torch.save(model.state_dict(), ART / "model.pt")
        (ART / "metrics.json").write_text(json.dumps(history))
    return

@app.cell
def _(ART):
    history = json.loads((ART / "metrics.json").read_text())   # every viewing cell loads the artifacts
    state = torch.load(ART / "model.pt", map_location="cpu")
    ...
```

## Artifacts

Large results never go into git. A notebook's artifacts are the files under **`notebooks/artifacts/<slug>/`**; they
are stored in the blob store (SeaweedFS, keyed by sha256 like PDFs) and listed in a manifest in git:

`notebooks/<slug>.artifacts.json`:

```json
{"version": 1, "notebook": "notebooks/gcn_cora.py", "updated": "<iso>",
 "files": {"notebooks/artifacts/gcn_cora/model.pt": {"sha256": "…", "size": 92211},
           "notebooks/artifacts/gcn_cora/metrics.json": {"sha256": "…", "size": 4096}}}
```

- `notebooks/artifacts/` is never synced like other notebook files and never written to the workspace (both sync
  sides skip it), so it never reaches git.
- **Materialized on start**: before a session or headless run (CPU or GPU) the api uploads the notebook's artifacts the
  runner lacks into the runner's artifact cache (content-addressed by sha256, `<data>/artifacts/<project>/<sha>`;
  chunks of 32 MB, the RunPod proxy refuses big request bodies), and the runner copies them into the copy of the
  project (`notebooks/artifacts/<slug>/…`) before marimo starts.
- **Pulled after runs and sessions**: a headless run's answer lists the files under `notebooks/artifacts/<slug>/`
  (`artifacts: [{path, sha256, size}]`); a session's are listed by `GET /nb/<id>/artifacts` when it ends. New ones are
  downloaded (32 MB ranges), checked, put in the blob store, and the manifest is rewritten: in the job's turn for
  builds and runs (`ai: …`), as your edit for sessions. A file the runner couldn't materialize stays in the manifest.
- At most `LEARNHUB_ARTIFACTS_MAX_MB` (2048) per notebook: what is beyond (largest first) is skipped and logged.
- The sandbox keeps at most `SANDBOX_ARTIFACT_CACHE_MB` (8192) of cached artifacts (least recently used go first);
  a pod's cache goes with the pod.

## Runner routes added (sandbox and pod)

Same bearer token as the other routes.

| Route | |
|---|---|
| `POST /project` `{project, files: [{path, data}], deleted: [path]}` | pod mode only: the api's copy of `notebooks/` (synced paths only) |
| `GET /pod` | pod mode only: `{setup: ok \| failed, log, python}` (pod.sh's package install) |
| `POST /artifacts/have` `{project, shas}` | `{missing: [sha]}` |
| `PUT /artifacts/<sha>?project=&offset=&size=` (raw body) | appends a chunk; the last one is checked against `sha` → `{have, done}` |
| `GET /artifacts/<sha>?project=&offset=&length=` | raw bytes of a cached artifact |
| `GET /nb/<id>/artifacts` | the session's `notebooks/artifacts/<slug>/` files `{files, skipped, missing}`, now cached |
| `POST /nb/run` `{…, env?, background?}` | `env`: `LEARNHUB_*` variables for the kernel; `background: true` → `{run}` at once |
| `GET /nb/runs/<run>?wait=<s ≤ 20>` | `{run, state: running \| done, elapsed, tail, result?}` (`result` = the `/nb/run` answer) |
| `DELETE /nb/runs/<run>` | stops it |

`/nb/run` answers carry `artifacts` and `missing`. Kernels see `LEARNHUB_COMPUTE` (`cpu` / `gpu`).

## Internet in the sandbox

The sandbox network stays `internal: true`. A small egress proxy (`egress` service, `apps/server/egress/proxy.py`,
standard library only) sits on the sandbox network and on a network with internet access; the sandbox gets
`HTTP_PROXY`/`HTTPS_PROXY=http://egress:3128` (passed on to bash commands and kernels; pip, urllib, requests and
torch/PyG dataset downloads honour them).

- It resolves the host itself and connects to the address it checked: only global unicast addresses
  (`ipaddress.is_global`), so no private, loopback, link-local, CGNAT, multicast or reserved address, nothing on the
  Docker networks (the api, SeaweedFS, the host) and no DNS-rebinding trick.
- Ports 80 and 443 only. `CONNECT` for HTTPS, absolute-URI requests for plain HTTP.
- Limits: 32 connections at once, 120 new connections a minute (both settable); a refused request gets 403 with the
  reason, an over-limit one 429.
- Raw sockets, other ports and DNS from the sandbox still go nowhere (no route).

## Web

- **Opening a GPU notebook** (its header asks for a GPU) with no session running shows a calm choice instead of
  starting: **Open (CPU)** and **Open on GPU · ~$0.17/h** (`GET …/gpu`; disabled with the reason when unavailable).
  Other notebooks open on CPU at once as before. A running session is joined on whatever it runs.
- **Starting**: "Starting a GPU…", under it `RTX A4000 · 0:32 · $0.002` and what it is doing, and Cancel, until `running`
  (~1 min; up to ~4 min when the host still has to pull the image), then the editor.
- **The meter**: a small pill in the editor's lower left corner (clear of marimo's toolbars) while on GPU:
  `GPU · RTX A4000 · $0.04`, ticking locally from `created` and `cost_per_hr`; it turns amber past 75 % of the cap.
  Its menu has the price, the cap and idle stop, and "Stop GPU".
- Ended: the reason (`gpu cost cap`, `idle`, …) and the same two buttons again.
- **Jobs panel**: a GPU job's line adds `GPU $0.12 of $3.00`; opened, it shows the pod status, elapsed time
  and the run's stdout tail above the log.

## Settings

| Env | Default | |
|---|---|---|
| `RUNPOD_API_KEY` | — | the api only; without it GPU options are off |
| `LEARNHUB_RUNPOD_API_URL` | `https://api.runpod.io/graphql` | |
| `LEARNHUB_GPU_PROXY_URL` | `https://{pod}-{port}.proxy.runpod.net` | how the api reaches a pod's port |
| `LEARNHUB_GPU_IMAGE` | `runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04` | |
| `LEARNHUB_GPU_PACKAGES` | marimo 0.26.1, torch_geometric 2.8.1, matplotlib, pandas, scikit-learn, networkx, sympy, scipy (pinned, Python 3.11 builds) | installed at boot |
| `LEARNHUB_GPU_TYPES` | see the header section | the fallback list (`<gpu type id>:<COMMUNITY\|SECURE>`, comma-separated) |
| `LEARNHUB_GPU_INSTANCE` | `main` | pod names `learnhub-<instance>-…` |
| `LEARNHUB_GPU_MONTHLY_BUDGET_USD` | 20 | |
| `LEARNHUB_GPU_JOB_CAP_USD` | 3 | per job |
| `LEARNHUB_GPU_SESSION_CAP_USD` | 2 | per session |
| `LEARNHUB_GPU_IDLE_SECONDS` | 600 | GPU sessions |
| `LEARNHUB_GPU_START_TIMEOUT` | 600 | deploy → runner ready |
| `LEARNHUB_GPU_WATCHDOG_SECONDS` | 900 | the pod's own stop |
| `LEARNHUB_GPU_RUN_TIMEOUT` | 900 | a build's test runs on the pod |
| `LEARNHUB_GPU_TRAIN_TIMEOUT` | 43200 | the longest training run |
| `LEARNHUB_ARTIFACTS_MAX_MB` | 2048 | per notebook |
| sandbox `SANDBOX_ARTIFACT_CACHE_MB` | 8192 | |
| egress `EGRESS_MAX_CONNECTIONS` / `EGRESS_MAX_PER_MINUTE` / `EGRESS_PORTS` | 32 / 120 / `80,443` | |

## Tests

- CI (no RunPod key): `tests/fake_runpod.py` is a fake RunPod GraphQL API whose "pods" run the real `pod.sh` (without
  the pip step) and the real runner in pod mode on 127.0.0.x; pytest covers deploy fallback, sessions through the
  proxy, builds with a fake model, caps, idle, the watchdog, orphans, the budget, artifacts both ways; the egress
  proxy's refusals. Playwright (same fake behind `scripts/test-server.sh`): the Open-on-GPU choice, the starting state,
  the meter, the jobs panel's GPU line.
- Live (local, `LH_LIVE_GPU=1`, real RunPod and Kimi): a GPU build of a GCN on Cora that trains on a pod, saves
  checkpoint and metrics as artifacts and ends its pod, then the notebook opens on the CPU sandbox and shows the loss
  curve; a live GPU session through the notebook host (editor, WebSocket, a cell on `cuda`); the caps, idle, watchdog
  and orphan paths with short timeouts. Every test terminates its pods in teardown and checks none are left.
