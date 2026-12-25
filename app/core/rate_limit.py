"""Distributed atomic rate limiting backed by Redis Lua scripting."""

import ipaddress
import logging
import math
import time

from fastapi import Request
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.exceptions import RateLimitExceededException

logger = logging.getLogger(__name__)

_DEFAULT_TRUSTED_NETWORKS: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = (
    ipaddress.ip_network("127.0.0.1/32"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
)

# Atomic fixed-window counter: increments key, sets expiration on first hit,
# recovers missing TTL if needed, and returns {current_count, ttl_seconds}.
_FIXED_WINDOW_LUA = """
local current = redis.call("INCR", KEYS[1])
if current == 1 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
    redis.call("EXPIRE", KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
end
return {current, ttl}
"""


class InMemoryRateLimiter:
    """Bounded per-process fixed-window fallback limiter used when Redis is unavailable."""

    def __init__(self, *, max_keys: int = 10_000) -> None:
        self._max_keys = max_keys
        self._buckets: dict[str, tuple[int, float]] = {}

    def _evict_expired(self, now: float) -> None:
        expired_keys = [k for k, (_, expires_at) in self._buckets.items() if now >= expires_at]
        for expired_key in expired_keys:
            del self._buckets[expired_key]

    def increment(self, key: str, window_seconds: int) -> tuple[int, int]:
        """Increment a rate-limit bucket and return (current_count, ttl_seconds)."""
        now = time.monotonic()
        entry = self._buckets.get(key)
        if entry is not None and now >= entry[1]:
            del self._buckets[key]
            entry = None

        if entry is None:
            if len(self._buckets) >= self._max_keys:
                self._evict_expired(now)
            if len(self._buckets) >= self._max_keys:
                oldest_key = min(self._buckets, key=lambda k: self._buckets[k][1])
                del self._buckets[oldest_key]
            current = 1
            expires_at = now + window_seconds
        else:
            current = entry[0] + 1
            expires_at = entry[1]

        self._buckets[key] = (current, expires_at)
        ttl_remaining = max(1, math.ceil(expires_at - now))
        return current, ttl_remaining


def _parse_ip(raw_value: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    try:
        return ipaddress.ip_address(raw_value.strip())
    except ValueError:
        return None


def _is_trusted_proxy(
    ip: ipaddress.IPv4Address | ipaddress.IPv6Address,
    trusted_networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...],
) -> bool:
    return any(ip in network for network in trusted_networks)


def _get_trusted_networks(
    request: Request,
) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    app_state = getattr(request.app, "state", None)
    settings = getattr(app_state, "settings", None)
    networks = getattr(settings, "trusted_proxy_networks", None)
    if networks is not None:
        return networks
    return _DEFAULT_TRUSTED_NETWORKS


def extract_client_ip(request: Request) -> str:
    """Extract client IP safely by trusting X-Forwarded-For only from configured proxies."""
    raw_peer = request.client.host.strip() if request.client and request.client.host else ""
    if not raw_peer:
        return "unknown"

    peer_ip = _parse_ip(raw_peer)
    if peer_ip is None:
        return raw_peer

    trusted_networks = _get_trusted_networks(request)
    if not _is_trusted_proxy(peer_ip, trusted_networks):
        return str(peer_ip)

    forwarded_for = request.headers.get("X-Forwarded-For")
    if not forwarded_for:
        return str(peer_ip)

    # Walk right-to-left to stop at the first hop not belonging to our trusted proxies.
    valid_hops: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    for raw_hop in forwarded_for.split(","):
        parsed = _parse_ip(raw_hop)
        if parsed is not None:
            valid_hops.append(parsed)

    if not valid_hops:
        return str(peer_ip)

    for hop in reversed(valid_hops):
        if not _is_trusted_proxy(hop, trusted_networks):
            return str(hop)

    return str(valid_hops[0])


async def check_rate_limit(
    *,
    redis_client: Redis | None,
    scope: str,
    identifier: str,
    max_requests: int,
    window_seconds: int,
    fallback_limiter: InMemoryRateLimiter | None = None,
) -> None:
    """Enforce a distributed Redis fixed-window rate limit with in-memory fallback."""
    key = f"ratelimit:{scope}:{identifier}"
    if redis_client is None:
        logger.warning("Redis client unavailable; using fallback rate limiter for key %s", key)
        if fallback_limiter is not None:
            current_count, ttl_seconds = fallback_limiter.increment(key, window_seconds)
            if current_count > max_requests:
                raise RateLimitExceededException(retry_after=ttl_seconds)
        return

    try:
        result = await redis_client.eval(_FIXED_WINDOW_LUA, 1, key, window_seconds)  # type: ignore[misc]
    except (RedisError, OSError, TimeoutError) as exc:
        logger.warning(
            "Redis rate limiter unavailable (fallback active) for key %s: %s",
            key,
            type(exc).__name__,
        )
        if fallback_limiter is not None:
            current_count, ttl_seconds = fallback_limiter.increment(key, window_seconds)
            if current_count > max_requests:
                raise RateLimitExceededException(retry_after=ttl_seconds) from None
        return

    current_count = int(result[0])
    ttl_seconds = int(result[1])
    if current_count > max_requests:
        raise RateLimitExceededException(retry_after=max(1, ttl_seconds))
