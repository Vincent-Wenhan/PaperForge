"""Configuration loader. Reads from environment / .env file."""

from __future__ import annotations

import os
from pathlib import Path

from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # LLM Provider
    LLM_PROVIDER: str = "mock"
    LLM_API_KEY: str = ""
    LLM_BASE_URL: str = ""
    LLM_MODEL: str = "gpt-4o-mini"

    # Anthropic
    ANTHROPIC_API_KEY: str = ""

    # Sub-agent models (empty → falls back to LLM_MODEL)
    ORCHESTRATOR_MODEL: str = ""
    PARSER_MODEL: str = ""
    COMPOSER_MODEL: str = ""
    PLANNER_MODEL: str = ""
    GENERATOR_MODEL: str = ""
    VERIFIER_MODEL: str = ""

    # Server
    API_HOST: str = "127.0.0.1"
    API_PORT: int = 8000
    CORS_ORIGINS: str = "http://localhost:3000,http://127.0.0.1:3000"

    # Sandbox
    MAX_SANDBOXES: int = 3
    SANDBOX_IMAGE: str = "node:22-alpine"
    SANDBOX_MEM_LIMIT: str = "1g"
    SANDBOX_CPU_QUOTA: int = 50000
    SANDBOX_PIDS_LIMIT: int = 128
    SANDBOX_RUN_AS_USER: str = Field(default_factory=lambda: (
        f"{os.getuid()}:{os.getgid()}" if hasattr(os, "getuid") and os.getuid() else "node"
    ))
    # Preview origin for produced apps; must differ from the main app origin
    # so user apps never share an origin with the host.
    PREVIEW_ORIGIN: str = "http://localhost"
    # Generated apps ship with mock adapters, so the container is created
    # with its network disabled by default. Operators flip this on only after
    # opting into real API integration.
    PREVIEW_ALLOW_NETWORK: bool = False

    # Scheduler
    WORKER_LEASE_SECONDS: int = 300
    WORKER_HEARTBEAT_SECONDS: int = 30
    WORKER_ID: str = "worker-default"

    # Storage
    DATA_DIR: str = "./data"
    DB_PATH: str = "./data/paperforge.db"


_settings: Settings | None = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings


def reset_settings() -> None:
    global _settings
    _settings = None


class Config(BaseModel):
    """Resolved configuration used inside paperforge modules."""

    LLM_PROVIDER: str
    ANTHROPIC_API_KEY: str = ""
    LLM_API_KEY: str
    LLM_BASE_URL: str
    LLM_MODEL: str
    ORCHESTRATOR_MODEL: str
    PARSER_MODEL: str
    COMPOSER_MODEL: str
    PLANNER_MODEL: str
    GENERATOR_MODEL: str
    VERIFIER_MODEL: str
    MAX_SANDBOXES: int
    SANDBOX_IMAGE: str
    SANDBOX_MEM_LIMIT: str
    SANDBOX_CPU_QUOTA: int
    SANDBOX_PIDS_LIMIT: int
    SANDBOX_RUN_AS_USER: str
    PREVIEW_ORIGIN: str
    PREVIEW_ALLOW_NETWORK: bool
    WORKER_LEASE_SECONDS: int
    WORKER_HEARTBEAT_SECONDS: int
    WORKER_ID: str
    DATA_DIR: Path
    DB_PATH: Path
    CORS_ORIGINS: list[str]


def load_config() -> Config:
    s = get_settings()

    def model_or_default(v: str) -> str:
        return v or s.LLM_MODEL

    data_dir = Path(s.DATA_DIR).resolve()
    db_path = Path(s.DB_PATH).resolve()
    return Config(
        LLM_PROVIDER=s.LLM_PROVIDER,
        ANTHROPIC_API_KEY=s.ANTHROPIC_API_KEY,
        LLM_API_KEY=s.LLM_API_KEY,
        LLM_BASE_URL=s.LLM_BASE_URL,
        LLM_MODEL=s.LLM_MODEL,
        ORCHESTRATOR_MODEL=model_or_default(s.ORCHESTRATOR_MODEL),
        PARSER_MODEL=model_or_default(s.PARSER_MODEL),
        COMPOSER_MODEL=model_or_default(s.COMPOSER_MODEL),
        PLANNER_MODEL=model_or_default(s.PLANNER_MODEL),
        GENERATOR_MODEL=model_or_default(s.GENERATOR_MODEL),
        VERIFIER_MODEL=model_or_default(s.VERIFIER_MODEL),
        MAX_SANDBOXES=s.MAX_SANDBOXES,
        SANDBOX_IMAGE=s.SANDBOX_IMAGE,
        SANDBOX_MEM_LIMIT=s.SANDBOX_MEM_LIMIT,
        SANDBOX_CPU_QUOTA=s.SANDBOX_CPU_QUOTA,
        SANDBOX_PIDS_LIMIT=s.SANDBOX_PIDS_LIMIT,
        SANDBOX_RUN_AS_USER=s.SANDBOX_RUN_AS_USER,
        PREVIEW_ORIGIN=s.PREVIEW_ORIGIN,
        PREVIEW_ALLOW_NETWORK=s.PREVIEW_ALLOW_NETWORK,
        WORKER_LEASE_SECONDS=s.WORKER_LEASE_SECONDS,
        WORKER_HEARTBEAT_SECONDS=s.WORKER_HEARTBEAT_SECONDS,
        WORKER_ID=s.WORKER_ID,
        DATA_DIR=data_dir,
        DB_PATH=db_path,
        CORS_ORIGINS=[o.strip() for o in s.CORS_ORIGINS.split(",") if o.strip()],
    )


_config: Config | None = None


def get_config() -> Config:
    global _config
    if _config is None:
        _config = load_config()
    return _config


def reset_config() -> None:
    global _config
    _config = None
