# learnhub api + the web app. Build context: the repo root.

# The web build (apps/web): served by the api at / with SPA fallback (LEARNHUB_WEB_DIST).
FROM node:22-slim AS web
WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY apps/web/ ./
RUN npm run build

FROM python:3.12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/app/.venv PYTHONUNBUFFERED=1
COPY apps/server/pyproject.toml apps/server/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY apps/server/learnhub ./learnhub
RUN uv sync --frozen --no-dev
# the runner code a GPU pod gets in its env (learnhub/gpu.py; docs/spec/14-gpu-notebooks.md)
COPY apps/server/sandbox/runner.py apps/server/sandbox/notebooks.py apps/server/sandbox/pod.sh ./sandbox/

COPY --from=web /web/dist /app/web
ENV LEARNHUB_WEB_DIST=/app/web

RUN useradd --uid 1000 --create-home learnhub \
    && mkdir -p /data/repos /data/server \
    && chown -R learnhub:learnhub /data
USER learnhub
ENV PATH=/app/.venv/bin:$PATH \
    LEARNHUB_DATA_DIR=/data/server \
    LEARNHUB_REPOS_DIR=/data/repos

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)"
# One worker: the live channel, write locks and commit timers live in this process.
CMD ["uvicorn", "learnhub.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", \
     "--proxy-headers", "--forwarded-allow-ips", "*", "--no-server-header"]
