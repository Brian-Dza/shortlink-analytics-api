"""FastAPI dependency providers for database sessions, Redis, services, and auth."""

import hmac
from collections.abc import AsyncGenerator

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.exceptions import ForbiddenException, UnauthorizedException
from app.core.rate_limit import InMemoryRateLimiter, check_rate_limit, extract_client_ip
from app.core.redis import InMemoryRevocationStore, is_token_jti_revoked
from app.core.security import TokenClaims, decode_access_token_claims
from app.models.user import User
from app.repositories.click_repository import ClickRepository
from app.repositories.link_repository import LinkRepository
from app.repositories.user_repository import UserRepository
from app.services.analytics_service import AnalyticsService
from app.services.auth_service import AuthService
from app.services.link_service import LinkService

ACCESS_COOKIE_NAME = "sl_access_token"  # noqa: S105
CSRF_COOKIE_NAME = "sl_csrf_token"  # noqa: S105
CSRF_HEADER_NAME = "X-CSRF-Token"
_STATE_CHANGING_METHODS: frozenset[str] = frozenset({"POST", "PUT", "PATCH", "DELETE"})

bearer_scheme = HTTPBearer(auto_error=False)


async def get_db(request: Request) -> AsyncGenerator[AsyncSession, None]:
    """Yield a scoped async SQLAlchemy session from the app state factory."""
    session_factory = request.app.state.session_factory
    async with session_factory() as session:
        yield session


def get_redis(request: Request) -> Redis | None:
    """Return the shared async Redis client stored on application state."""
    return getattr(request.app.state, "redis", None)


def get_fallback_rate_limiter(request: Request) -> InMemoryRateLimiter | None:
    """Return the per-app in-memory fallback rate limiter."""
    return getattr(request.app.state, "fallback_rate_limiter", None)


def get_revocation_store(request: Request) -> InMemoryRevocationStore | None:
    """Return the per-app in-memory JWT revocation fallback store."""
    return getattr(request.app.state, "revoked_jtis", None)


def get_app_settings(request: Request) -> Settings:
    """Return the active Settings instance stored on application state."""
    return request.app.state.settings


def get_auth_service(
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> AuthService:
    """Build an AuthService wired with its repository and settings."""
    return AuthService(session=db, user_repo=UserRepository(db), settings=settings)


def get_link_service(
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
    redis_client: Redis | None = Depends(get_redis),
) -> LinkService:
    """Build a LinkService wired with its repository, settings, and Redis cache."""
    return LinkService(
        session=db,
        link_repo=LinkRepository(db),
        settings=settings,
        redis_client=redis_client,
    )


def get_analytics_service(db: AsyncSession = Depends(get_db)) -> AnalyticsService:
    """Build an AnalyticsService wired with link and click repositories."""
    return AnalyticsService(
        link_repo=LinkRepository(db),
        click_repo=ClickRepository(db),
    )


def _extract_request_token(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None,
) -> tuple[str | None, bool]:
    """Extract JWT from Authorization Bearer header or HttpOnly cookie with CSRF flag."""
    if credentials is not None:
        if credentials.scheme.lower() != "bearer":
            raise UnauthorizedException()
        return credentials.credentials, False

    cookie_token = request.cookies.get(ACCESS_COOKIE_NAME)
    if cookie_token:
        return cookie_token, True

    return None, False


def _enforce_csrf_if_needed(request: Request, *, used_cookie: bool) -> None:
    """Enforce double-submit CSRF validation for state-changing cookie-authenticated calls."""
    if not used_cookie or request.method.upper() not in _STATE_CHANGING_METHODS:
        return

    csrf_cookie = request.cookies.get(CSRF_COOKIE_NAME)
    csrf_header = request.headers.get(CSRF_HEADER_NAME)
    if not csrf_cookie or not csrf_header or not hmac.compare_digest(csrf_cookie, csrf_header):
        raise ForbiddenException(
            "Invalid or missing CSRF token.",
            code="CSRF_VALIDATION_FAILED",
        )


async def _validate_token_claims(
    token: str,
    *,
    settings: Settings,
    redis_client: Redis | None,
    revocation_store: InMemoryRevocationStore | None,
) -> TokenClaims:
    claims = decode_access_token_claims(token, settings)
    if claims.jti and await is_token_jti_revoked(
        redis_client,
        claims.jti,
        fallback_store=revocation_store,
    ):
        raise UnauthorizedException(
            "Access token has been revoked.",
            code="TOKEN_REVOKED",
        )
    return claims


async def get_current_token_claims(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    settings: Settings = Depends(get_app_settings),
    redis_client: Redis | None = Depends(get_redis),
    revocation_store: InMemoryRevocationStore | None = Depends(get_revocation_store),
) -> TokenClaims:
    """Require a valid, non-revoked JWT token and return its claims."""
    token, used_cookie = _extract_request_token(request, credentials)
    if token is None:
        raise UnauthorizedException()
    _enforce_csrf_if_needed(request, used_cookie=used_cookie)
    return await _validate_token_claims(
        token,
        settings=settings,
        redis_client=redis_client,
        revocation_store=revocation_store,
    )


async def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    auth_service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
    redis_client: Redis | None = Depends(get_redis),
    revocation_store: InMemoryRevocationStore | None = Depends(get_revocation_store),
) -> User:
    """Require a valid Bearer JWT or HttpOnly session cookie and return the User entity."""
    token, used_cookie = _extract_request_token(request, credentials)
    if token is None:
        raise UnauthorizedException()
    _enforce_csrf_if_needed(request, used_cookie=used_cookie)
    claims = await _validate_token_claims(
        token,
        settings=settings,
        redis_client=redis_client,
        revocation_store=revocation_store,
    )
    return await auth_service.get_user_by_id(claims.user_id)


async def get_optional_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    auth_service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
    redis_client: Redis | None = Depends(get_redis),
    revocation_store: InMemoryRevocationStore | None = Depends(get_revocation_store),
) -> User | None:
    """Resolve an authenticated user if Bearer or session cookie is supplied, else None."""
    token, used_cookie = _extract_request_token(request, credentials)
    if token is None:
        return None
    _enforce_csrf_if_needed(request, used_cookie=used_cookie)
    claims = await _validate_token_claims(
        token,
        settings=settings,
        redis_client=redis_client,
        revocation_store=revocation_store,
    )
    return await auth_service.get_user_by_id(claims.user_id)


async def enforce_create_link_rate_limit(
    request: Request,
    current_user: User | None = Depends(get_optional_current_user),
    redis_client: Redis | None = Depends(get_redis),
    fallback_limiter: InMemoryRateLimiter | None = Depends(get_fallback_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Enforce anonymous (IP) or authenticated (user) rate limits on link creation."""
    if current_user is not None:
        identifier = f"user:{current_user.id}"
        max_requests = settings.rate_limit_auth_max_requests
    else:
        identifier = f"anon:{extract_client_ip(request)}"
        max_requests = settings.rate_limit_anon_max_requests

    await check_rate_limit(
        redis_client=redis_client,
        scope="create_link",
        identifier=identifier,
        max_requests=max_requests,
        window_seconds=settings.rate_limit_window_seconds,
        fallback_limiter=fallback_limiter,
    )


async def enforce_login_rate_limit(
    request: Request,
    redis_client: Redis | None = Depends(get_redis),
    fallback_limiter: InMemoryRateLimiter | None = Depends(get_fallback_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Enforce per-IP rate limiting on login attempts."""
    await check_rate_limit(
        redis_client=redis_client,
        scope="auth_login",
        identifier=f"ip:{extract_client_ip(request)}",
        max_requests=settings.rate_limit_auth_login_max_requests,
        window_seconds=settings.rate_limit_window_seconds,
        fallback_limiter=fallback_limiter,
    )


async def enforce_register_rate_limit(
    request: Request,
    redis_client: Redis | None = Depends(get_redis),
    fallback_limiter: InMemoryRateLimiter | None = Depends(get_fallback_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Enforce per-IP rate limiting on account registrations."""
    await check_rate_limit(
        redis_client=redis_client,
        scope="auth_register",
        identifier=f"ip:{extract_client_ip(request)}",
        max_requests=settings.rate_limit_auth_register_max_requests,
        window_seconds=settings.rate_limit_window_seconds,
        fallback_limiter=fallback_limiter,
    )


async def enforce_redirect_rate_limit(
    request: Request,
    redis_client: Redis | None = Depends(get_redis),
    fallback_limiter: InMemoryRateLimiter | None = Depends(get_fallback_rate_limiter),
    settings: Settings = Depends(get_app_settings),
) -> None:
    """Enforce per-IP rate limiting on public short-link redirects."""
    await check_rate_limit(
        redis_client=redis_client,
        scope="redirect",
        identifier=f"ip:{extract_client_ip(request)}",
        max_requests=settings.rate_limit_redirect_max_requests,
        window_seconds=settings.rate_limit_window_seconds,
        fallback_limiter=fallback_limiter,
    )
