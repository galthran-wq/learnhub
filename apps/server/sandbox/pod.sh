#!/usr/bin/env bash
# A learnhub GPU pod (docs/spec/14-gpu-notebooks.md). RunPod's dockerArgs unpack LH_CODE (this file, runner.py and
# notebooks.py) into $LH_ROOT/code and exec this: install the pinned packages, then run the sandbox runner in pod mode.
# Everything on the pod needs a token: the runner's (LH_TOKEN, made by the api for this pod only) and marimo's (made by
# the runner per session). The watchdog in runner.py terminates the pod when the api stops calling it.
set -u
R="${LH_ROOT:-/lh}"
mkdir -p "$R/repos" "$R/data" "$R/tmp"
if [ "${LH_PIP:-1}" = 1 ] && [ -n "${LH_PACKAGES:-}" ]; then
  # shellcheck disable=SC2086  # a list of requirement specifiers
  if python3 -m pip install -q --no-cache-dir --disable-pip-version-check $LH_PACKAGES >"$R/setup.log" 2>&1; then
    echo ok >"$R/setup.status"
  else
    echo failed >"$R/setup.status"
  fi
else
  echo ok >"$R/setup.status"
fi
export SANDBOX_POD=1 SANDBOX_REPOS="$R/repos" SANDBOX_DATA="$R/data" SANDBOX_TMP="$R/tmp" \
  SANDBOX_HOST="${LH_HOST:-0.0.0.0}" SANDBOX_NB_HOST="${LH_HOST:-0.0.0.0}" \
  SANDBOX_PORT="${LH_RUNNER_PORT:-8080}" SANDBOX_NB_PORT_MIN="${LH_SESSION_PORT:-8100}" SANDBOX_NB_MAX_SESSIONS=1 \
  SANDBOX_NB_MEMORY_MB=0 SANDBOX_NB_ADDRESS_SPACE_MB=0 SANDBOX_RUN_TIMEOUT_MAX=43200 \
  SANDBOX_COMPUTE=gpu SANDBOX_THREADS="$(nproc 2>/dev/null || echo 4)" \
  SANDBOX_WATCHDOG_SECONDS="${LH_WATCHDOG_SECONDS:-900}" \
  SANDBOX_KERNEL_ENV="PATH,LD_LIBRARY_PATH,CUDA_HOME,CUDA_VERSION,NVIDIA_VISIBLE_DEVICES,NVIDIA_DRIVER_CAPABILITIES" \
  SANDBOX_POD_SETUP="$R/setup" LEARNHUB_SANDBOX_TOKEN="${LH_TOKEN:-}"
unset LH_TOKEN LH_CODE
exec python3 -I "$R/code/runner.py"
