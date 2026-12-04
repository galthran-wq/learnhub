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

    # LLM (used from M5 on)
    openrouter_api_key: str | None = Field(
        default=None, validation_alias=AliasChoices("OPENROUTER_API_KEY", "LEARNHUB_OPENROUTER_API_KEY")
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
