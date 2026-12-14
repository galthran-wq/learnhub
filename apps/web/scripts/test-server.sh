#!/usr/bin/env bash
# The real API for the Playwright tests (and local runs), serving the built web app from dist/.
# Fresh data on every start unless LH_TEST_DATA is set. Test-only credentials: see tests/env.ts.
# Notebooks: the notebook host is the same api on a second port (LH_NB_PORT, default LH_PORT+1000; learnhub/devserve.py),
# and the sandbox runner (apps/server/sandbox/runner.py) runs as a local process with the dev environment's marimo.
set -euo pipefail
web="$(cd "$(dirname "$0")/.." && pwd)"
data="${LH_TEST_DATA:-$(mktemp -d -t lh-test-XXXXXX)}"
mkdir -p "$data"
port="${LH_PORT:-8931}"
nb_port="${LH_NB_PORT:-$((port + 1000))}"
sbx_port="${LH_SANDBOX_PORT:-$((port + 1001))}"
export LEARNHUB_DATA_DIR="$data/server" LEARNHUB_REPOS_DIR="$data/repos"
export LEARNHUB_BLOB_BACKEND=fs LEARNHUB_BLOB_DIR="$data/blobs"
export LEARNHUB_COOKIE_SECURE=false LEARNHUB_COMMIT_QUIET_SECONDS=0
export LEARNHUB_WEB_DIST="$web/dist"
export LEARNHUB_BOOTSTRAP_PASSWORD="playwright test password"
export LEARNHUB_BOOTSTRAP_TOTP_SECRET="JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
export LEARNHUB_LOGIN_MAX_FAILURES_PER_IP=50 LEARNHUB_LOGIN_MAX_FAILURES_TOTAL=100
export LEARNHUB_NOTEBOOK_ORIGIN="http://127.0.0.1:$nb_port"
token="test-sandbox-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
export LEARNHUB_SANDBOX_URL="http://127.0.0.1:$sbx_port" LEARNHUB_SANDBOX_TOKEN="$token" LEARNHUB_NOTEBOOK_HOST=127.0.0.1
cd "$web/../server"
mkdir -p "$data/sandbox" "$data/sandbox-tmp" "$LEARNHUB_REPOS_DIR"
nbs="${LH_NB_SESSION_PORT:-$((port + 1100))}"
if [ -n "${LH_SANDBOX_IMAGE:-}" ]; then
  # opt-in: the sandbox from its image (as deployed; under gVisor when Docker has runsc), the runner on $sbx_port and
  # six session ports from $nbs, all on 127.0.0.1 only (e.g. LH_SANDBOX_IMAGE=learnhub-sandbox:pytest)
  rt=runc; docker info --format '{{range $k, $v := .Runtimes}}{{$k}} {{end}}' | grep -qw runsc && rt=runsc
  sbx="lh-sbx-test-$port"
  docker rm -f "$sbx" >/dev/null 2>&1 || true
  docker run -d --rm --name "$sbx" --runtime="$rt" --user "$(id -u):$(id -g)" --read-only \
    --tmpfs /tmp:size=512m,mode=1777 --tmpfs /data:size=2g,mode=1777 --cap-drop ALL \
    --security-opt no-new-privileges:true --memory 6g --pids-limit 1024 \
    -e LEARNHUB_SANDBOX_TOKEN="$token" -e SANDBOX_NB_PORT_MIN="$nbs" -v "$LEARNHUB_REPOS_DIR:/repos:ro" \
    -p "127.0.0.1:$sbx_port:8080" -p "127.0.0.1:$nbs-$((nbs + 5)):$nbs-$((nbs + 5))" "$LH_SANDBOX_IMAGE" >/dev/null
  stop_runner="docker rm -f $sbx"
else
  SANDBOX_REPOS="$LEARNHUB_REPOS_DIR" SANDBOX_TMP="$data/sandbox-tmp" SANDBOX_PORT="$sbx_port" SANDBOX_DATA="$data/sandbox" \
    SANDBOX_NB_HOST=127.0.0.1 SANDBOX_NB_PORT_MIN="$nbs" \
    uv run --frozen python -I sandbox/runner.py 2>"$data/sandbox.log" &
  stop_runner="kill $!"
fi
# GPU notebooks (docs/spec/14-gpu-notebooks.md): a fake RunPod whose pods run the real runner on 127.0.0.N (Linux).
# LH_REAL_RUNPOD_ENV_FILE=<env file with RUNPOD_API_KEY>: real RunPod pods instead (tests/gpu-live.spec.ts; costs money)
fake_rp=""
if [ -n "${LH_REAL_RUNPOD_ENV_FILE:-}" ]; then
  RUNPOD_API_KEY="$(grep '^RUNPOD_API_KEY=' "$LH_REAL_RUNPOD_ENV_FILE" | cut -d= -f2-)"
  export RUNPOD_API_KEY LEARNHUB_GPU_INSTANCE=webtest-live
else
  rp_port="${LH_RUNPOD_PORT:-$((port + 1002))}"
  uv run --frozen python -I tests/fake_runpod.py --port "$rp_port" --data "$data/runpod" 2>"$data/runpod.log" &
  fake_rp=$!
  export RUNPOD_API_KEY=fake-runpod-account-key LEARNHUB_RUNPOD_API_URL="http://127.0.0.1:$rp_port/graphql"
  export LEARNHUB_GPU_PROXY_URL="http://{pod}:{port}" LEARNHUB_GPU_INSTANCE=webtest
  export LEARNHUB_GPU_RUNNER_PORT="$((port + 1200))" LEARNHUB_GPU_SESSION_PORT="$((port + 1201))"
  export LEARNHUB_GPU_TYPES="NVIDIA RTX A4000:COMMUNITY,NVIDIA RTX A5000:COMMUNITY"
fi
uv run --frozen python -m learnhub.devserve --host 127.0.0.1 --port "$port" --port "$nb_port" --log-level warning &
api=$!
# a TERM to this script (Playwright, tutor-mermaid.spec.ts) stops all of them
trap 'kill $api 2>/dev/null || true; [ -z "$fake_rp" ] || kill $fake_rp 2>/dev/null || true; $stop_runner >/dev/null 2>&1 || true' EXIT INT TERM
wait $api
