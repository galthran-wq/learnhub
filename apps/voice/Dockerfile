# learnhub voice worker (spike S9). Build context: the repo root.
FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/app/.venv PYTHONUNBUFFERED=1 \
    HF_HOME=/app/hf
COPY apps/voice/pyproject.toml apps/voice/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY apps/voice/lhvoice ./lhvoice
COPY apps/voice/sim ./sim
RUN uv sync --frozen --no-dev
# the Silero VAD and turn-detector model files, baked into the image
RUN /app/.venv/bin/python -m lhvoice.worker download-files

RUN useradd --uid 1000 --create-home learnhub && mkdir -p /data/voice-logs /app/hf && chown -R learnhub /data /app/hf
USER learnhub
ENV PATH=/app/.venv/bin:$PATH LEARNHUB_VOICE_CONFIG=/config/voice.yaml
CMD ["python", "-m", "lhvoice.worker", "start"]
