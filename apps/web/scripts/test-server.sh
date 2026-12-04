#!/usr/bin/env bash
# The real API for the Playwright tests (and local runs), serving the built web app from dist/.
# Fresh data on every start unless LH_TEST_DATA is set. Test-only credentials: see tests/env.ts.
set -euo pipefail
web="$(cd "$(dirname "$0")/.." && pwd)"
data="${LH_TEST_DATA:-$(mktemp -d -t lh-test-XXXXXX)}"
mkdir -p "$data"
export LEARNHUB_DATA_DIR="$data/server" LEARNHUB_REPOS_DIR="$data/repos"
export LEARNHUB_BLOB_BACKEND=fs LEARNHUB_BLOB_DIR="$data/blobs"
export LEARNHUB_COOKIE_SECURE=false LEARNHUB_COMMIT_QUIET_SECONDS=0
export LEARNHUB_WEB_DIST="$web/dist"
export LEARNHUB_BOOTSTRAP_PASSWORD="playwright test password"
export LEARNHUB_BOOTSTRAP_TOTP_SECRET="JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
export LEARNHUB_LOGIN_MAX_FAILURES_PER_IP=50 LEARNHUB_LOGIN_MAX_FAILURES_TOTAL=100
cd "$web/../server"
exec uv run --frozen uvicorn learnhub.main:create_app --factory --host 127.0.0.1 --port "${LH_PORT:-8931}" --log-level warning
