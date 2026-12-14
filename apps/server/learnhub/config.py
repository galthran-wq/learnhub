"""Typed settings. Every field can be set from the environment as LEARNHUB_<NAME> (or the alias shown)."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="LEARNHUB_", env_file=None, extra="ignore")

    # storage
    data_dir: Path = Path("/data/server")  # account, sessions (plain files)
    repos_dir: Path = Path("/data/repos")  # one git repo per project
    web_dist: Path | None = None  # web build served at /; None = the bundled placeholder page

    # git
    commit_quiet_seconds: float = 60.0  # your edits are committed after this much quiet (0 = immediately)

    # auth
    cookie_name: str = "lh_session"
    cookie_secure: bool = True
    session_days: int = 30  # browser sessions, sliding
    device_days: int = 180  # device tokens (iPad), sliding
    login_max_failures_per_ip: int = 5  # within login_window_seconds, then 429 for that IP
    login_max_failures_total: int = 20  # within login_window_seconds from anywhere, then a global lockout
    login_window_seconds: int = 900
    lockout_seconds: int = 900
    # first start only: create the account from these when no account file exists
    bootstrap_password: str | None = None
    bootstrap_totp_secret: str | None = None

    # blobs (PDF bytes, keyed by sha256)
    blob_backend: Literal["s3", "fs"] = "s3"
    blob_dir: Path = Path("/data/blobs")  # fs backend (tests, local dev)
    s3_endpoint: str = "http://seaweedfs:8333"
    s3_bucket: str = "learnhub"
    s3_region: str = "us-east-1"
    s3_access_key: str = ""
    s3_secret_key: str = ""

    max_upload_mb: int = 1024

    # tutor (decision 0007): OpenRouter by default; any OpenAI-compatible endpoint via tutor_base_url
    openrouter_api_key: str | None = Field(
        default=None, validation_alias=AliasChoices("OPENROUTER_API_KEY", "LEARNHUB_OPENROUTER_API_KEY")
    )
    # other providers, by a prefix on the model id (tutor/providers.py): `venice:<id>` runs on Venice
    venice_api_key: str | None = Field(
        default=None, validation_alias=AliasChoices("VENICE_API_KEY", "LEARNHUB_VENICE_API_KEY")
    )
    venice_base_url: str = "https://api.venice.ai/api/v1"
    tutor_model: str = "moonshotai/kimi-k3.1-pro"  # the default for new chats until the learner picks another
    # the models the learner can pick from: OpenRouter ids (anthropic/, openai/ and google/ are never offered there:
    # 403) and prefixed ids of other providers (venice:claude-opus-5-5)
    tutor_models: str = (
        "moonshotai/kimi-k3.1-pro,deepseek/deepseek-v4.1-flash,x-ai/grok-4.7,qwen/qwen3.8-max-0902,"
        "venice:claude-opus-5-5,venice:claude-sonnet-5-5"
    )
    tutor_memory_model: str = "deepseek/deepseek-v4.1-flash"  # memory consolidation and chat compaction (global)
    # describes page images for a tutor model without image input (view_page)
    tutor_vision_model: str = "deepseek/deepseek-v4.1-flash"
    tutor_base_url: str = "https://openrouter.ai/api/v1"
    # USD per million tokens, used only when the provider reports no cost (OpenRouter does)
    tutor_price_input: float = 2.0
    tutor_price_output: float = 10.0
    cost_cap_daily_usd: float = 5.0
    cost_cap_monthly_usd: float = 60.0
    tutor_max_requests_per_turn: int = 40
    tutor_max_tokens: int = 16000  # per model request, reasoning included (8000 ran out mid-thinking)
    # OpenRouter reasoning effort: "" (the provider's default), one effort for every model ("low"), or per model
    # ("moonshotai/kimi-k3.1-pro=low,deepseek/deepseek-v4.1-flash=medium"); efforts: minimal, low, medium, high
    tutor_reasoning: str = "moonshotai/kimi-k3.1-pro=low"  # evals: same quality, about half the turn time
    tutor_history_messages: int = 30  # recent messages sent verbatim; older ones are compacted into a summary
    tutor_tool_timeout: float = 20.0  # client tools (navigate, highlight, …)
    memory_idle_seconds: float = 900.0  # consolidate the memory after a chat is idle this long (0 = never on idle)
    # book guide (decision 0024): one call per chapter, then a synthesis; a hard budget per book
    tutor_guide_model: str = "venice:claude-opus-5-5"
    guide_budget_usd: float = 5.0
    guide_chunk_tokens: int = 40_000  # the most book text in one call; longer chapters split at sections
    guide_figures: bool = True  # include up to ~15 figure pages per book as images
    guide_auto: bool = True  # build the guide when a book finishes processing
    guide_min_pages: int = 20  # shorter PDFs (a handout) get no automatic guide and no automatic intake
    tutor_intake: bool = True  # the intake on the first chat about a book with no recorded goals
    # seconds a client tool waits for the learner's device to come back (an iPad app in the background), once per turn
    tutor_device_grace: float = 45.0

    # sandbox for the `bash` tool (decision 0009): the `sandbox` Compose service (gVisor), see tutor/sandbox.py
    sandbox_url: str = "http://sandbox:8080"
    sandbox_token: str | None = None  # LEARNHUB_SANDBOX_TOKEN, shared with the sandbox service
    sandbox_timeout: float = 60.0

    # notebooks (notebooks.py): marimo sessions in the sandbox service, reached through the api's proxy
    notebook_host: str = ""  # where session ports are reached; "" = the host of sandbox_url
    # the notebook host (nbhost.py): the editor and notebook outputs are served only from this origin, never the app's,
    # e.g. https://nb.learnhub.5.9.39.154.sslip.io ("" = no notebook proxy at all). Local runs: the api on a second port
    notebook_origin: str = ""
    # the app's own origin, the only one allowed to frame the editor; "" = the Origin of the request that opened it
    app_origin: str = ""
    notebook_idle_seconds: float = 900.0  # no heartbeat and no proxied traffic for this long: the session stops
    notebook_sync_seconds: float = 2.0  # editor <-> workspace sync interval
    notebook_run_timeout: float = 300.0  # headless runs (CPU)

    # GPU notebooks on RunPod (gpu.py, docs/spec/14-gpu-notebooks.md): without the key GPU options are off
    runpod_api_key: str | None = Field(
        default=None, validation_alias=AliasChoices("RUNPOD_API_KEY", "LEARNHUB_RUNPOD_API_KEY")
    )
    runpod_api_url: str = "https://api.runpod.io/graphql"
    gpu_proxy_url: str = "https://{pod}-{port}.proxy.runpod.net"  # a pod's HTTP port, as the api reaches it
    gpu_image: str = "runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04"
    # installed when a pod boots (~20 s); torch with CUDA comes with the image
    gpu_packages: str = (
        "marimo==0.26.1 torch_geometric==2.8.1 matplotlib==3.11.2 pandas==3.1.2 scikit-learn==1.9.1 networkx==3.6.1 "
        "sympy==1.14.0 scipy==1.17.1"
    )
    # the fallback list, in order: <RunPod gpu type id>:<COMMUNITY|SECURE> (community is cheapest, often out of stock)
    gpu_types: str = (
        "NVIDIA RTX A4000:COMMUNITY,NVIDIA RTX A4500:COMMUNITY,NVIDIA RTX A5000:COMMUNITY,"
        "NVIDIA GeForce RTX 3090:COMMUNITY,NVIDIA RTX 4000 Ada Generation:COMMUNITY,Tesla V100-SXM2-16GB:COMMUNITY,"
        "NVIDIA GeForce RTX 3080:COMMUNITY,NVIDIA RTX 2000 Ada Generation:SECURE,NVIDIA RTX A4000:SECURE,"
        "NVIDIA RTX A4500:SECURE,NVIDIA RTX A5000:SECURE"
    )
    gpu_instance: str = "main"  # pods are named learnhub-<instance>-…; orphan cleanup touches only its own
    gpu_runner_port: int = 8080
    gpu_session_port: int = 8100
    gpu_container_disk_gb: int = 30
    gpu_monthly_budget_usd: float = 20.0
    gpu_job_cap_usd: float = 3.0
    gpu_session_cap_usd: float = 2.0
    gpu_idle_seconds: float = 600.0  # GPU sessions (CPU ones: notebook_idle_seconds)
    gpu_start_timeout: float = 600.0  # deploy -> the runner answers
    gpu_watchdog_seconds: float = 900.0  # the pod terminates itself when the api hasn't called it for this long
    gpu_run_timeout: float = 900.0  # a GPU build's test runs
    gpu_train_timeout: float = 43200.0  # the longest training run
    gpu_loop_seconds: float = 10.0  # caps and pod pings
    gpu_orphan_seconds: float = 300.0  # orphan sweep interval
    artifacts_max_mb: int = 2048  # per notebook

    # background jobs (jobs.py)
    jobs_per_project: int = 2  # running at once; the rest wait
    job_cost_cap_usd: float = 1.0  # default cap per job
    # notebook builds (tutor/nbbuild.py): limits besides the job's cost cap
    notebook_build_max_requests: int = 60  # model requests per build
    notebook_build_max_runs: int = 12  # headless runs per build

    # voice (spike S9): a self-hosted LiveKit server and the voice worker (apps/voice), see voice.py
    livekit_url: str = ""  # what browsers connect to, e.g. wss://lk.<host>; empty = voice off
    livekit_api_key: str = ""
    livekit_api_secret: str = ""
    voice_agent_name: str = "learnhub-voice"  # the worker's LiveKit agent name (explicit dispatch)
    voice_worker_token: str = ""  # the worker's own WebSocket token (it connects like a device)
    voice_config: Path | None = None  # the worker's voice.yaml: the server-side defaults behind the voice settings
    elevenlabs_api_key: str = Field(
        default="", validation_alias=AliasChoices("ELEVENLABS_API_KEY", "LEARNHUB_ELEVENLABS_API_KEY")
    )  # only to list the TTS voices in the settings page; the worker synthesises with its own copy
    voice_gate_max_hold: float = 4.0  # seconds a visual client tool of a voice turn may wait for its sentence

    # pronunciation players (tts.py): OpenRouter TTS with the OpenRouter key, cached in <data_dir>/tts-cache
    tts_model: str = "x-ai/grok-voice-tts-1.0"  # multilingual, detects the language itself
    tts_voice: str = "eve"
    tts_base_url: str = "https://openrouter.ai/api/v1"


@lru_cache
def get_settings() -> Settings:
    return Settings()
