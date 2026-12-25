"""Security regression tests covering SEC-01 through SEC-10 remediations."""

import re
import uuid
from collections.abc import Awaitable, Callable

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr, ValidationError
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import select

from app.api.deps import ACCESS_COOKIE_NAME, CSRF_COOKIE_NAME, CSRF_HEADER_NAME
from app.core.config import Settings
from app.main import create_app
from app.models.click_event import ClickEvent
from app.repositories.link_repository import LinkRepository
from app.services.analytics_service import normalize_referer, parse_user_agent


class _DownRedis:
    """Stub Redis client simulating an outage."""

    async def ping(self) -> bool:
        raise RedisConnectionError("down")

    async def get(self, _key: str) -> str | None:
        raise RedisConnectionError("down")

    async def set(self, _key: str, _value: str, ex: int | None = None) -> bool:
        raise RedisConnectionError("down")

    async def delete(self, _key: str) -> int:
        raise RedisConnectionError("down")

    async def eval(
        self,
        _script: str,
        _numkeys: int,
        _key: str,
        _window: int,
    ) -> list[int]:
        raise RedisConnectionError("down")

    async def aclose(self) -> None:
        return None


async def test_sec01_xff_spoofing_ignored_from_untrusted_peer(
    app: FastAPI,
    db_engine: object,
    test_settings: Settings,
) -> None:
    """Untrusted peers cannot bypass IP rate limits by rotating X-Forwarded-For."""
    from app.core.database import create_session_factory

    untrusted_transport = ASGITransport(app=app, client=("198.51.100.77", 54321))
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=untrusted_transport, base_url="http://testserver") as raw_client,
    ):
        app.state.db_engine = db_engine
        app.state.session_factory = create_session_factory(db_engine)  # type: ignore[arg-type]
        app.state.redis = _DownRedis()
        for idx in range(test_settings.rate_limit_anon_max_requests):
            resp = await raw_client.post(
                "/api/v1/links",
                headers={"X-Forwarded-For": f"203.0.113.{idx + 1}"},
                json={"original_url": f"https://example.com/spoof/{idx}"},
            )
            assert resp.status_code == 201

        blocked = await raw_client.post(
            "/api/v1/links",
            headers={"X-Forwarded-For": "203.0.113.250"},
            json={"original_url": "https://example.com/spoof/blocked"},
        )
        assert blocked.status_code == 429
        assert blocked.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"


async def test_sec01_xff_trusted_proxy_uses_rightmost_untrusted_and_ignores_invalid(
    client: AsyncClient,
    test_settings: Settings,
) -> None:
    """Behind a trusted proxy, rightmost untrusted IP wins and invalid hops are ignored."""
    for idx in range(test_settings.rate_limit_anon_max_requests):
        resp = await client.post(
            "/api/v1/links",
            headers={"X-Forwarded-For": f"198.51.100.{idx + 1}, 203.0.113.44, not-an-ip, 10.0.0.2"},
            json={"original_url": f"https://example.com/chain/{idx}"},
        )
        assert resp.status_code == 201

    blocked = await client.post(
        "/api/v1/links",
        headers={"X-Forwarded-For": "198.51.100.250, 203.0.113.44, 10.0.0.9"},
        json={"original_url": "https://example.com/chain/blocked"},
    )
    assert blocked.status_code == 429


async def test_sec02_auth_endpoints_enforce_rate_limits(
    client: AsyncClient,
    test_settings: Settings,
) -> None:
    """POST /register and POST /login enforce per-IP rate limits with 429 + Retry-After."""
    for idx in range(test_settings.rate_limit_auth_register_max_requests):
        reg = await client.post(
            "/api/v1/auth/register",
            headers={"X-Forwarded-For": "203.0.113.70"},
            json={"email": f"rl{idx}@example.com", "password": "ValidPassword1!"},
        )
        assert reg.status_code == 201

    reg_blocked = await client.post(
        "/api/v1/auth/register",
        headers={"X-Forwarded-For": "203.0.113.70"},
        json={"email": "rl-extra@example.com", "password": "ValidPassword1!"},
    )
    assert reg_blocked.status_code == 429
    assert reg_blocked.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"
    assert int(reg_blocked.headers["Retry-After"]) >= 1

    for _ in range(test_settings.rate_limit_auth_login_max_requests):
        login = await client.post(
            "/api/v1/auth/login",
            headers={"X-Forwarded-For": "203.0.113.71"},
            json={"email": "nobody@example.com", "password": "WrongPassword1!"},
        )
        assert login.status_code == 401

    login_blocked = await client.post(
        "/api/v1/auth/login",
        headers={"X-Forwarded-For": "203.0.113.71"},
        json={"email": "nobody@example.com", "password": "WrongPassword1!"},
    )
    assert login_blocked.status_code == 429
    assert login_blocked.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"
    assert int(login_blocked.headers["Retry-After"]) >= 1


async def test_sec03_security_headers_and_strict_csp(client: AsyncClient) -> None:
    """Responses include hardened headers and strict CSP without unsafe-inline on /."""
    ui_resp = await client.get("/")
    assert ui_resp.status_code == 200
    assert ui_resp.headers["X-Content-Type-Options"] == "nosniff"
    assert ui_resp.headers["X-Frame-Options"] == "DENY"
    assert ui_resp.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert "camera=()" in ui_resp.headers["Permissions-Policy"]
    assert ui_resp.headers["Cross-Origin-Opener-Policy"] == "same-origin"
    csp = ui_resp.headers["Content-Security-Policy"]
    assert "script-src 'self'" in csp
    assert "'unsafe-inline'" not in csp

    api_resp = await client.get("/api/v1/links")
    assert api_resp.status_code == 401
    assert api_resp.headers["Cache-Control"] == "no-store"
    assert api_resp.headers["Pragma"] == "no-cache"


async def test_sec04_cookie_auth_csrf_and_jti_revocation_flow(client: AsyncClient) -> None:
    """Cookie login sets HttpOnly JWT + CSRF, enforces CSRF on writes, and revokes jti."""
    reg = await client.post(
        "/api/v1/auth/register",
        json={"email": "cookie@example.com", "password": "StrongPassword123!"},
    )
    assert reg.status_code == 201

    login = await client.post(
        "/api/v1/auth/login",
        headers={"X-Auth-Mode": "cookie"},
        json={"email": "cookie@example.com", "password": "StrongPassword123!"},
    )
    assert login.status_code == 200
    raw_token = login.json()["access_token"]
    set_cookies = login.headers.get_list("set-cookie")
    access_cookie_header = next(h for h in set_cookies if h.startswith(f"{ACCESS_COOKIE_NAME}="))
    assert "httponly" in access_cookie_header.lower()
    assert "samesite=lax" in access_cookie_header.lower()
    csrf_token = client.cookies.get(CSRF_COOKIE_NAME)
    assert csrf_token

    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["email"] == "cookie@example.com"

    no_csrf = await client.post(
        "/api/v1/links",
        json={"original_url": "https://example.com/csrf-blocked"},
    )
    assert no_csrf.status_code == 403
    assert no_csrf.json()["error"]["code"] == "CSRF_VALIDATION_FAILED"

    with_csrf = await client.post(
        "/api/v1/links",
        headers={CSRF_HEADER_NAME: csrf_token},
        json={"original_url": "https://example.com/csrf-allowed"},
    )
    assert with_csrf.status_code == 201

    logout = await client.post("/api/v1/auth/logout", headers={CSRF_HEADER_NAME: csrf_token})
    assert logout.status_code == 204

    reused_bearer = await client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {raw_token}"},
    )
    assert reused_bearer.status_code == 401
    assert reused_bearer.json()["error"]["code"] == "TOKEN_REVOKED"


@pytest.mark.parametrize(
    ("bad_url", "expected_code"),
    [
        ("http://169.254.169.254/latest/meta-data/", "PRIVATE_URL_NOT_ALLOWED"),
        ("http://127.0.0.1:8000/secret", "PRIVATE_URL_NOT_ALLOWED"),
        ("http://10.0.0.1/internal", "PRIVATE_URL_NOT_ALLOWED"),
        ("http://[::1]/admin", "PRIVATE_URL_NOT_ALLOWED"),
        ("http://localhost/health", "PRIVATE_URL_NOT_ALLOWED"),
        ("https://service.internal/metrics", "PRIVATE_URL_NOT_ALLOWED"),
        ("https://user:pass@example.com/path", "INVALID_URL"),
        ("http://testserver./already-short", "REDIRECT_LOOP_NOT_ALLOWED"),
        ("https://example.com/bad\r\nheader", "INVALID_URL"),
    ],
)
async def test_sec05_url_validation_blocks_ssrf_creds_and_dot_loops(
    client: AsyncClient,
    bad_url: str,
    expected_code: str,
) -> None:
    """Private/metadata hosts, embedded credentials, control chars, and dot-loops return 400."""
    resp = await client.post("/api/v1/links", json={"original_url": bad_url})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == expected_code


@pytest.mark.parametrize("alias", ["admin", "login", "logout", "register", "dashboard", "assets"])
async def test_sec05_expanded_reserved_aliases_blocked(client: AsyncClient, alias: str) -> None:
    """Security-sensitive application paths cannot be registered as custom aliases."""
    resp = await client.post(
        "/api/v1/links",
        json={"original_url": "https://example.com/safe", "custom_alias": alias},
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "RESERVED_ALIAS"


async def test_sec05_redirect_sets_privacy_and_noindex_headers(client: AsyncClient) -> None:
    """HTTP 307 redirects prevent referrer leaks and search-engine indexing."""
    created = await client.post(
        "/api/v1/links",
        json={"original_url": "https://example.com/privacy", "custom_alias": "privhdr"},
    )
    assert created.status_code == 201

    redirect_resp = await client.get("/privhdr", follow_redirects=False)
    assert redirect_resp.status_code == 307
    assert redirect_resp.headers["Cache-Control"] == "no-store"
    assert redirect_resp.headers["Referrer-Policy"] == "no-referrer"
    assert redirect_resp.headers["X-Robots-Tag"] == "noindex, nofollow"


async def test_sec06_redirect_rate_limit_and_redis_fallback(
    app: FastAPI,
    client: AsyncClient,
    test_settings: Settings,
) -> None:
    """Redirect route enforces rate limit both via Redis and via in-memory fallback."""
    created = await client.post(
        "/api/v1/links",
        json={"original_url": "https://example.com/rl-redir", "custom_alias": "rlredir"},
    )
    assert created.status_code == 201

    app.state.redis = _DownRedis()
    for _ in range(test_settings.rate_limit_redirect_max_requests):
        resp = await client.get(
            "/rlredir",
            headers={"X-Forwarded-For": "203.0.113.88"},
            follow_redirects=False,
        )
        assert resp.status_code == 307

    blocked = await client.get(
        "/rlredir",
        headers={"X-Forwarded-For": "203.0.113.88"},
        follow_redirects=False,
    )
    assert blocked.status_code == 429
    assert blocked.json()["error"]["code"] == "RATE_LIMIT_EXCEEDED"


@pytest.mark.parametrize("weak_password", ["aaaaaaaa", "12345678", "ALLUPPER1", "alllower1"])
async def test_sec07_register_rejects_weak_passwords(
    client: AsyncClient,
    weak_password: str,
) -> None:
    """Registration enforces uppercase, lowercase, and digit complexity."""
    resp = await client.post(
        "/api/v1/auth/register",
        json={"email": "weak@example.com", "password": weak_password},
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_sec08_body_size_limit_and_telemetry_sanitization(
    app: FastAPI,
    client: AsyncClient,
    auth_user_factory: Callable[[str, str], Awaitable[tuple[dict[str, str], dict[str, object]]]],
) -> None:
    """Oversized request bodies return 413 and unsafe Referer/huge User-Agent are sanitized."""
    oversized = '{"original_url":"https://example.com/' + ("a" * 70_000) + '"}'
    resp = await client.post(
        "/api/v1/links",
        content=oversized,
        headers={"Content-Type": "application/json"},
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"

    assert normalize_referer("javascript:alert(1)") is None
    assert normalize_referer("data:text/html,hi") is None
    assert normalize_referer("not a url at all") is None
    assert normalize_referer("https://GitHub.COM/owner/repo") == "github.com"

    huge_ua = "Mozilla/5.0 " + ("X" * 20_000)
    browser, os_name, device = parse_user_agent(huge_ua)
    assert len(browser) <= 50
    assert len(os_name) <= 50
    assert device

    headers, _ = await auth_user_factory("tele@example.com", "StrongPass123!")
    created = await client.post(
        "/api/v1/links",
        headers=headers,
        json={"original_url": "https://example.com/telemetry", "custom_alias": "tele01"},
    )
    assert created.status_code == 201
    link_id = uuid.UUID(created.json()["id"])

    redir = await client.get(
        "/tele01",
        headers={"Referer": "javascript:alert(1)", "User-Agent": huge_ua},
        follow_redirects=False,
    )
    assert redir.status_code == 307

    async with app.state.session_factory() as session:
        event = (
            await session.execute(select(ClickEvent).where(ClickEvent.link_id == link_id))
        ).scalar_one()
    assert event.referer is None


async def test_sec09_production_settings_validation_and_docs_gating(
    db_engine: object,
) -> None:
    """Production settings reject unsafe flags/secrets/algorithms and disable docs by default."""
    from app.core.database import create_session_factory

    base_kwargs: dict[str, object] = {
        "_env_file": None,
        "app_env": "production",
        "database_url": "postgresql+asyncpg://user:pass@localhost:5432/db",
        "redis_url": "redis://localhost:6379/0",
        "jwt_secret_key": SecretStr("s" * 40),
        "ip_hash_salt": SecretStr("t" * 24),
    }

    with pytest.raises(ValidationError):
        Settings(**{**base_kwargs, "debug": True})  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        Settings(
            **{
                **base_kwargs,
                "jwt_secret_key": SecretStr("CHANGE_ME_super_secret_key_with_32_plus_chars"),
            }
        )  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        Settings(**{**base_kwargs, "jwt_algorithm": "none"})  # type: ignore[arg-type]

    prod_settings = Settings(**base_kwargs)  # type: ignore[arg-type]
    assert prod_settings.docs_enabled is False

    prod_app = create_app(settings=prod_settings)
    assert prod_app.docs_url is None
    assert prod_app.redoc_url is None
    assert prod_app.openapi_url is None

    transport = ASGITransport(app=prod_app)
    async with (
        prod_app.router.lifespan_context(prod_app),
        AsyncClient(transport=transport, base_url="https://sho.rt") as prod_client,
    ):
        prod_app.state.db_engine = db_engine
        prod_app.state.session_factory = create_session_factory(db_engine)  # type: ignore[arg-type]
        prod_app.state.redis = _DownRedis()
        docs_resp = await prod_client.get("/docs")
        assert docs_resp.status_code == 404
        assert docs_resp.headers["Strict-Transport-Security"].startswith("max-age=31536000")

        ui_resp = await prod_client.get("/")
        assert ui_resp.status_code == 200
        assert 'data-docs="false"' in ui_resp.text


async def test_sec10_malformed_short_code_short_circuits_lookup(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Invalid or oversized short codes return 404 before querying PostgreSQL."""

    async def fail_if_called(self: object, short_code: str) -> None:
        raise AssertionError(f"Database should not be queried for invalid code: {short_code}")

    monkeypatch.setattr(LinkRepository, "get_by_short_code", fail_if_called)

    for bad_code in ["too-long-short-code-exceeds-16", "bad$code", "has.dot"]:
        resp = await client.get(f"/{bad_code}", follow_redirects=False)
        assert resp.status_code == 404
        assert resp.json()["error"]["code"] == "LINK_NOT_FOUND"
    assert re.match(r"^[A-Za-z0-9_-]{1,16}$", "valid_Code-1")
