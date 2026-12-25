"""Application configuration loaded and validated via Pydantic Settings."""

import ipaddress
from functools import lru_cache
from typing import Literal, Self
from urllib.parse import urlparse

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_ALLOWED_JWT_ALGORITHMS = Literal["HS256", "HS384", "HS512"]


class Settings(BaseSettings):
    """Strongly typed environment settings for the API."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "shortlink-analytics-api"
    app_env: Literal["development", "staging", "production", "test"] = "development"
    debug: bool = False
    base_url: str = "http://localhost:8000"
    render_external_url: str | None = None
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    enable_docs: bool | None = None

    database_url: str
    db_pool_size: int = Field(default=10, ge=1, le=100)
    db_max_overflow: int = Field(default=20, ge=0, le=100)
    db_pool_recycle: int = Field(default=1800, ge=60)

    redis_url: str
    link_cache_ttl_seconds: int = Field(default=86400, ge=60)

    jwt_secret_key: SecretStr = Field(..., min_length=32)
    jwt_algorithm: _ALLOWED_JWT_ALGORITHMS = "HS256"
    jwt_access_token_expire_minutes: int = Field(default=60, ge=5, le=1440)

    ip_hash_salt: SecretStr = Field(..., min_length=16)

    trusted_proxy_ips: str = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"
    cors_allowed_origins: str = ""
    max_request_body_bytes: int = Field(default=65536, ge=1024, le=1048576)

    rate_limit_window_seconds: int = Field(default=60, ge=1)
    rate_limit_anon_max_requests: int = Field(default=10, ge=1)
    rate_limit_auth_max_requests: int = Field(default=30, ge=1)
    rate_limit_auth_login_max_requests: int = Field(default=10, ge=1)
    rate_limit_auth_register_max_requests: int = Field(default=5, ge=1)
    rate_limit_redirect_max_requests: int = Field(default=120, ge=1)

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: str) -> str:
        """Normalize PaaS PostgreSQL URLs to use the asyncpg driver."""
        if value.startswith("postgres://"):
            return f"postgresql+asyncpg://{value.removeprefix('postgres://')}"
        if value.startswith("postgresql://"):
            return f"postgresql+asyncpg://{value.removeprefix('postgresql://')}"
        if not value.startswith("postgresql+asyncpg://"):
            raise ValueError("database_url must start with 'postgresql+asyncpg://'")
        return value

    @field_validator("trusted_proxy_ips")
    @classmethod
    def validate_trusted_proxy_ips(cls, value: str) -> str:
        """Ensure every configured trusted proxy entry is a valid IP or CIDR network."""
        for raw_entry in value.split(","):
            entry = raw_entry.strip()
            if entry:
                ipaddress.ip_network(entry, strict=False)
        return value

    @model_validator(mode="after")
    def apply_render_external_url(self) -> Self:
        """Adopt Render's external URL automatically when base_url is left at default."""
        if self.render_external_url and self.base_url == "http://localhost:8000":
            self.base_url = self.render_external_url.rstrip("/")
        return self

    @model_validator(mode="after")
    def validate_production_security(self) -> Self:
        """Reject unsafe debug flags or placeholder secrets in production."""
        if self.app_env != "production":
            return self
        if self.debug:
            raise ValueError("debug must be False when app_env is 'production'")
        if "change_me" in self.jwt_secret_key.get_secret_value().lower():
            raise ValueError("jwt_secret_key must not use a placeholder value in production")
        if "change_me" in self.ip_hash_salt.get_secret_value().lower():
            raise ValueError("ip_hash_salt must not use a placeholder value in production")
        return self

    @field_validator("redis_url")
    @classmethod
    def validate_redis_url(cls, value: str) -> str:
        """Ensure Redis connection strings use redis:// or rediss://."""
        if not value.startswith(("redis://", "rediss://")):
            raise ValueError("redis_url must start with 'redis://' or 'rediss://'")
        return value

    @property
    def docs_enabled(self) -> bool:
        """Expose OpenAPI docs outside production unless explicitly overridden."""
        if self.enable_docs is not None:
            return self.enable_docs
        return self.app_env != "production"

    @property
    def trusted_proxy_networks(
        self,
    ) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
        """Parse trusted proxy CIDRs into immutable network objects."""
        networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
        for raw_entry in self.trusted_proxy_ips.split(","):
            entry = raw_entry.strip()
            if entry:
                networks.append(ipaddress.ip_network(entry, strict=False))
        return tuple(networks)

    @property
    def cors_origins_list(self) -> list[str]:
        """Parse configured CORS allowed origins into a clean list."""
        return [origin.strip() for origin in self.cors_allowed_origins.split(",") if origin.strip()]

    @property
    def base_host(self) -> str:
        """Return the normalized lowercase hostname for self-redirect loop prevention."""
        parsed = urlparse(self.base_url)
        if not parsed.hostname:
            raise ValueError("base_url must contain a valid hostname")
        return parsed.hostname.lower()


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return a cached Settings instance loaded from environment variables."""
    return Settings()  # type: ignore[call-arg]
