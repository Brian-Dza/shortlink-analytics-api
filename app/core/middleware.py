"""Pure ASGI security headers and request body size limit middlewares."""

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.config import Settings
from app.core.exceptions import _error_json_response

_DOCS_PATHS: frozenset[str] = frozenset({"/docs", "/redoc", "/openapi.json"})

_STRICT_CSP = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' data:; "
    "connect-src 'self'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'; "
    "object-src 'none'"
)

_DOCS_CSP = (
    "default-src 'self'; "
    "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "img-src 'self' data: https://fastapi.tiangolo.com; "
    "font-src 'self' https://cdn.jsdelivr.net; "
    "frame-ancestors 'none'; "
    "object-src 'none'"
)

_PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"


class RequestSizeLimitMiddleware:
    """Reject HTTP request bodies exceeding max_body_bytes with standardized 413 JSON."""

    def __init__(self, app: ASGIApp, *, max_body_bytes: int) -> None:
        self._app = app
        self._max_body_bytes = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        content_length_raw = headers.get("content-length")
        if content_length_raw is not None:
            try:
                content_length = int(content_length_raw)
            except ValueError:
                response = _error_json_response(
                    status_code=400,
                    code="BAD_REQUEST",
                    message="Invalid Content-Length header.",
                )
                await response(scope, receive, send)
                return

            if content_length < 0:
                response = _error_json_response(
                    status_code=400,
                    code="BAD_REQUEST",
                    message="Invalid Content-Length header.",
                )
                await response(scope, receive, send)
                return

            if content_length > self._max_body_bytes:
                response = _error_json_response(
                    status_code=413,
                    code="PAYLOAD_TOO_LARGE",
                    message="Request body exceeds maximum allowed size.",
                )
                await response(scope, receive, send)
                return

        method = scope.get("method", "GET").upper()
        if method not in {"POST", "PUT", "PATCH"}:
            await self._app(scope, receive, send)
            return

        # Buffer bounded chunks before handing off so chunked/spoofed bodies still return 413.
        body_parts: list[bytes] = []
        total_bytes = 0
        more_body = True
        while more_body:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            total_bytes += len(chunk)
            if total_bytes > self._max_body_bytes:
                response = _error_json_response(
                    status_code=413,
                    code="PAYLOAD_TOO_LARGE",
                    message="Request body exceeds maximum allowed size.",
                )
                await response(scope, receive, send)
                return
            body_parts.append(chunk)
            more_body = bool(message.get("more_body", False))

        buffered_body = b"".join(body_parts)
        sent = False

        async def replay_receive() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": buffered_body, "more_body": False}
            return await receive()

        await self._app(scope, replay_receive, send)


class SecurityHeadersMiddleware:
    """Attach defense-in-depth HTTP security headers and strict CSP to all responses."""

    def __init__(self, app: ASGIApp, *, settings: Settings) -> None:
        self._app = app
        self._send_hsts = settings.app_env == "production" or settings.base_url.startswith(
            "https://"
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        path = scope.get("path", "")
        is_docs_path = path in _DOCS_PATHS
        is_api_path = path.startswith("/api/")

        async def send_with_security_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["X-Content-Type-Options"] = "nosniff"
                headers["X-Frame-Options"] = "DENY"
                headers["Permissions-Policy"] = _PERMISSIONS_POLICY
                headers["Cross-Origin-Opener-Policy"] = "same-origin"
                headers["Cross-Origin-Resource-Policy"] = "same-origin"
                headers["Content-Security-Policy"] = _DOCS_CSP if is_docs_path else _STRICT_CSP

                if "referrer-policy" not in headers:
                    headers["Referrer-Policy"] = "strict-origin-when-cross-origin"

                if self._send_hsts and "strict-transport-security" not in headers:
                    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"

                if is_api_path:
                    if "cache-control" not in headers:
                        headers["Cache-Control"] = "no-store"
                    if "pragma" not in headers:
                        headers["Pragma"] = "no-cache"

            await send(message)

        await self._app(scope, receive, send_with_security_headers)
