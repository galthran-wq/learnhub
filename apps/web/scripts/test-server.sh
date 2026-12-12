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
SANDBOX_REPOS="$LEARNHUB_REPOS_DIR" SANDBOX_TMP="$data/sandbox-tmp" SANDBOX_PORT="$sbx_port" SANDBOX_DATA="$data/sandbox" \
  SANDBOX_NB_HOST=127.0.0.1 SANDBOX_NB_PORT_MIN="${LH_NB_SESSION_PORT:-$((port + 1100))}" \
  uv run --frozen python -I sandbox/runner.py 2>"$data/sandbox.log" &
runner=$!
uv run --frozen python -m learnhub.devserve --host 127.0.0.1 --port "$port" --port "$nb_port" --log-level warning &
api=$!
# a TERM to this script (Playwright, tutor-mermaid.spec.ts) stops both
trap 'kill $api $runner 2>/dev/null || true' EXIT INT TERM
wait $api
