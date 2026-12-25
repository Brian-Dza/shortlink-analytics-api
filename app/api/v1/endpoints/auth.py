"""Authentication endpoints for user registration and JWT login."""

import secrets
import time

from fastapi import APIRouter, Depends, Request, Response, status
from redis.asyncio import Redis

from app.api.deps import (
    ACCESS_COOKIE_NAME,
    CSRF_COOKIE_NAME,
    enforce_login_rate_limit,
    enforce_register_rate_limit,
    get_app_settings,
    get_auth_service,
    get_current_token_claims,
    get_current_user,
    get_redis,
    get_revocation_store,
)
from app.core.config import Settings
from app.core.redis import InMemoryRevocationStore, revoke_token_jti
from app.core.security import TokenClaims
from app.models.user import User
from app.schemas.auth import LoginRequest, RegisterRequest, TokenResponse, UserResponse
from app.services.auth_service import AuthService

router = APIRouter(prefix="/auth", tags=["Auth"])


def _should_use_secure_cookie(request: Request, settings: Settings) -> bool:
    """Set Secure attribute on HTTPS deployments, production, or TLS-terminated requests."""
    forwarded_proto = request.headers.get("X-Forwarded-Proto", "").split(",", maxsplit=1)[0].strip()
    return (
        settings.app_env == "production"
        or settings.base_url.startswith("https://")
        or request.url.scheme == "https"
        or forwarded_proto.lower() == "https"
    )


@router.post(
    "/register",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(enforce_register_rate_limit)],
    summary="Register a new user account",
)
async def register_user(
    payload: RegisterRequest,
    auth_service: AuthService = Depends(get_auth_service),
) -> UserResponse:
    """Create a user account with an Argon2id hashed password."""
    user = await auth_service.register(payload)
    return UserResponse.model_validate(user)


@router.post(
    "/login",
    response_model=TokenResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(enforce_login_rate_limit)],
    summary="Authenticate and obtain a JWT access token",
)
async def login_user(
    payload: LoginRequest,
    request: Request,
    response: Response,
    auth_service: AuthService = Depends(get_auth_service),
    settings: Settings = Depends(get_app_settings),
) -> TokenResponse:
    """Verify user credentials and issue a signed Bearer JWT (plus HttpOnly cookie if opted in)."""
    token_response = await auth_service.login(payload)
    if request.headers.get("X-Auth-Mode", "").strip().lower() == "cookie":
        is_secure = _should_use_secure_cookie(request, settings)
        csrf_token = secrets.token_urlsafe(32)
        response.set_cookie(
            key=ACCESS_COOKIE_NAME,
            value=token_response.access_token,
            httponly=True,
            samesite="lax",
            secure=is_secure,
            max_age=token_response.expires_in,
            path="/",
        )
        response.set_cookie(
            key=CSRF_COOKIE_NAME,
            value=csrf_token,
            httponly=False,
            samesite="lax",
            secure=is_secure,
            max_age=token_response.expires_in,
            path="/",
        )
    return token_response


@router.get(
    "/me",
    response_model=UserResponse,
    status_code=status.HTTP_200_OK,
    summary="Return the currently authenticated user profile",
)
async def read_current_user(
    current_user: User = Depends(get_current_user),
) -> UserResponse:
    """Hydrate session identity for Bearer or HttpOnly-cookie authenticated clients."""
    return UserResponse.model_validate(current_user)


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke the active access token and clear session cookies",
)
async def logout_user(
    request: Request,
    claims: TokenClaims = Depends(get_current_token_claims),
    redis_client: Redis | None = Depends(get_redis),
    revocation_store: InMemoryRevocationStore | None = Depends(get_revocation_store),
    settings: Settings = Depends(get_app_settings),
) -> Response:
    """Revoke the active JWT jti until expiration and expire auth/CSRF cookies."""
    if claims.jti:
        remaining_ttl = max(1, claims.exp - int(time.time()))
        await revoke_token_jti(
            redis_client,
            claims.jti,
            remaining_ttl,
            fallback_store=revocation_store,
        )

    is_secure = _should_use_secure_cookie(request, settings)
    logout_response = Response(status_code=status.HTTP_204_NO_CONTENT)
    logout_response.delete_cookie(
        key=ACCESS_COOKIE_NAME,
        httponly=True,
        samesite="lax",
        secure=is_secure,
        path="/",
    )
    logout_response.delete_cookie(
        key=CSRF_COOKIE_NAME,
        httponly=False,
        samesite="lax",
        secure=is_secure,
        path="/",
    )
    return logout_response
