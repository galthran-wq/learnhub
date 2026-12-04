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
    tutor_model: str = "anthropic/claude-sonnet-5.5"
    tutor_memory_model: str = "anthropic/claude-haiku-5.5"  # memory consolidation and chat compaction
    tutor_base_url: str = "https://openrouter.ai/api/v1"
    # USD per million tokens, used only when the provider reports no cost (OpenRouter does)
    tutor_price_input: float = 2.0
    tutor_price_output: float = 10.0
    cost_cap_daily_usd: float = 5.0
    cost_cap_monthly_usd: float = 60.0
    tutor_max_requests_per_turn: int = 40
    tutor_history_messages: int = 30  # recent messages sent verbatim; older ones are compacted into a summary
    tutor_tool_timeout: float = 20.0  # client tools (navigate, highlight, …)
    memory_idle_seconds: float = 900.0  # consolidate MEMORY.md after a chat is idle this long (0 = never on idle)

    # sandbox for the `bash` tool (decision 0009): a container with the project mounted, no network, no secrets
    sandbox_runtime: str = "runsc"  # must be registered with Docker (deploy/enable-gvisor.md); runc only in tests
    sandbox_image: str = "python:3.12-slim"
    sandbox_docker_socket: str = "/var/run/docker.sock"
    sandbox_repos_volume: str | None = None  # Docker volume holding repos_dir (Compose: learnhub_repos); else bind
    sandbox_timeout: float = 60.0
    sandbox_memory_mb: int = 512
    sandbox_user: str = "1000:1000"  # the api container's user, so files written in /work belong to it


@lru_cache
def get_settings() -> Settings:
    return Settings()
