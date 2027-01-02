"""Decoupled FastAPI/Starlette middleware with fail-open Redis and per-route bulkhead."""

from __future__ import annotations

import asyncio
import collections
import hashlib
import hmac
import json
import logging
import os
import secrets
import time
import uuid
from datetime import datetime, timezone
from typing import Any, TypeVar

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from ais_guard.config import AISGuardConfig
from ais_guard.detectors import (
    detect_path_traversal,
    detect_prompt_injection,
    normalize_route,
    resolve_effective_ip,
    sanitize_edge_request_id,
    sanitize_trace_id,
    scrub_payload,
)
from ais_guard.lua import eval_hot_path_lua

logger = logging.getLogger("ais_guard")

T = TypeVar("T")

EMITTED_VECTORS: tuple[str, ...] = (
    "prompt_injection_suspected",
    "path_traversal",
    "low_and_slow_suspected",
    "volumetric_burst",
    "kill_switch_active",
    "ip_volumetric_burst",
    "daily_quota",
    "enumeration_404",
)


def is_excluded_path(path: str, excluded_paths: tuple[str, ...]) -> bool:
    """Return True if request path matches any configured exclusion rule."""
    normalized = path or "/"
    for raw_pattern in excluded_paths:
        pattern = raw_pattern.strip()
        if not pattern:
            continue
        if pattern.endswith("/"):
            if normalized.startswith(pattern) or normalized == pattern.rstrip("/"):
                return True
        elif normalized == pattern or normalized.startswith(f"{pattern}/"):
            return True
    return False


_EPHEMERAL_HASH_SECRET: bytes | None = None
_EPHEMERAL_SECRET_WARNED = False


def _resolve_hash_secret(secret: str | bytes | None = None) -> bytes:
    """Return HMAC key from argument, AIS_HASH_SECRET env var, or a per-process CSPRNG fallback."""
    global _EPHEMERAL_HASH_SECRET, _EPHEMERAL_SECRET_WARNED
    if secret:
        return secret if isinstance(secret, bytes) else secret.encode("utf-8", errors="ignore")
    env_secret = os.getenv("AIS_HASH_SECRET", "").strip()
    if env_secret:
        return env_secret.encode("utf-8", errors="ignore")
    if _EPHEMERAL_HASH_SECRET is None:
        _EPHEMERAL_HASH_SECRET = secrets.token_bytes(32)
        if not _EPHEMERAL_SECRET_WARNED:
            _EPHEMERAL_SECRET_WARNED = True
            logger.warning(
                "ais_guard AIS_HASH_SECRET no configurado; usando secreto HMAC efímero por proceso."
            )
    return _EPHEMERAL_HASH_SECRET


def _hash_ip(effective_ip: str, secret: str | bytes | None = None) -> str:
    raw = (effective_ip or "unknown").strip() or "unknown"
    key = _resolve_hash_secret(secret)
    digest = hmac.new(key, raw.encode("utf-8", errors="ignore"), hashlib.sha256).hexdigest()[:16]
    return f"ip:{digest}"


def _is_expensive_route(path: str, prefixes: tuple[str, ...]) -> bool:
    normalized = path or "/"
    for raw_prefix in prefixes:
        prefix = raw_prefix.strip()
        if not prefix:
            continue
        if normalized == prefix or normalized.startswith(f"{prefix}/") or normalized.startswith(prefix):
            return True
    return False


class InMemoryRateLimiter:
    """Lightweight bounded sliding-window fallback limiter when Redis is unavailable."""

    def __init__(self, *, max_keys: int = 2048) -> None:
        self._max_keys = max(16, int(max_keys))
        self._buckets: dict[str, collections.deque[float]] = {}

    def allow(self, key: str, *, limit: int, window_s: int) -> tuple[bool, int]:
        now = time.monotonic()
        window = max(1, int(window_s))
        cutoff = now - window
        bucket = self._buckets.get(key)
        if bucket is None:
            if len(self._buckets) >= self._max_keys:
                # Evict oldest inserted key to keep memory strictly bounded.
                oldest_key = next(iter(self._buckets))
                self._buckets.pop(oldest_key, None)
            bucket = collections.deque()
            self._buckets[key] = bucket

        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

        if len(bucket) >= max(1, int(limit)):
            retry_after = max(1, int(window - (now - bucket[0])) + 1)
            return False, retry_after

        bucket.append(now)
        return True, 0

    def reset(self) -> None:
        self._buckets.clear()


def _extract_subject(request: Request, effective_ip: str, cookie_names: tuple[str, ...]) -> str:
    """Derive a stable, non-secret subject identifier (hashed session/auth or IP)."""
    auth_header = request.headers.get("authorization", "").strip()
    if auth_header:
        digest = hashlib.sha256(auth_header.encode("utf-8", errors="ignore")).hexdigest()[:16]
        return f"auth:{digest}"
    for cookie_name in cookie_names:
        val = request.cookies.get(cookie_name)
        if val:
            digest = hashlib.sha256(val.encode("utf-8", errors="ignore")).hexdigest()[:16]
            return f"sid:{digest}"
    return f"ip:{effective_ip}"


class AISGuardMiddleware(BaseHTTPMiddleware):
    """Drop-in hot-path defense middleware with off/shadow/enforce, fail-open, and bulkhead."""

    def __init__(
        self,
        app: Any,
        config: AISGuardConfig | None = None,
        redis_client: Any | None = None,
    ) -> None:
        super().__init__(app)
        self.config = config if config is not None else AISGuardConfig.from_env()
        self._external_redis = redis_client
        self._lazy_redis: Any | None = None
        self._missing_redis_warned = False
        self._local_limiter = InMemoryRateLimiter()

    def _apply_local_fallback(
        self,
        request: Request,
        *,
        path: str,
        route: str,
        subject: str,
        trace_id: str,
        is_shadow: bool,
    ) -> Response | None:
        """Apply conservative local fallback protection on expensive routes when Redis is unavailable."""
        cfg = self.config
        if not cfg.local_fallback_enabled:
            return None
        if not _is_expensive_route(path, cfg.expensive_route_prefixes):
            return None
        if cfg.mode == "enforce" and cfg.local_fallback_fail_closed_expensive:
            return self._fail_closed_response(trace_id)

        allowed, retry_after = self._local_limiter.allow(
            f"{route}:{subject}",
            limit=cfg.local_fallback_rl_limit,
            window_s=cfg.local_fallback_rl_window_s,
        )
        if allowed:
            return None

        would = "local_fallback_rate_limit"
        request.state.would_action = would
        if is_shadow:
            return None
        request.state.ais_action = would
        return JSONResponse(
            status_code=429,
            content={"detail": "Local fallback rate limit exceeded while security backend is unavailable."},
            headers={
                "X-AIS-Action": would,
                "X-Trace-Id": trace_id,
                "Retry-After": str(max(1, retry_after)),
            },
        )

    def _get_redis(self) -> Any:
        if self._external_redis is not None:
            return self._external_redis
        if self._lazy_redis is None:
            import redis.asyncio as aioredis

            self._lazy_redis = aioredis.from_url(
                self.config.redis_url,
                decode_responses=True,
                socket_connect_timeout=self.config.redis_timeout_s,
                socket_timeout=self.config.redis_timeout_s,
            )
        return self._lazy_redis

    async def _redis_op(
        self,
        request: Request,
        op_fn: Any,
        *,
        op_name: str,
        default: T,
    ) -> tuple[T, bool]:
        """Run a Redis operation with strict timeout and fail-open handling.

        Accepts either an awaitable or a zero-arg callable returning an awaitable,
        so even synchronous errors (e.g. pipeline() on a broken client) fail open.
        Returns (result, failed_flag).
        """
        try:
            coro = op_fn() if callable(op_fn) else op_fn
            result = await asyncio.wait_for(coro, timeout=self.config.redis_timeout_s)
            return result, False
        except Exception as exc:
            logger.warning(
                "ais_guard Redis failure (app_id=%s op=%s fail_open=%s): %s: %r",
                self.config.app_id,
                op_name,
                self.config.fail_open,
                type(exc).__name__,
                exc,
            )
            request.state.ais_fail_open_triggered = True
            return default, True

    async def _publish_event(
        self,
        request: Request,
        redis: Any,
        *,
        trace_id: str,
        vector: str,
        action: str,
        would_action: str,
        effective_ip: str,
        subject: str,
        path: str,
        route: str,
        status_code: int,
        untrusted_payload: str = "",
        edge_request_id: str = "",
    ) -> None:
        event_ip = (
            _hash_ip(effective_ip, secret=self.config.hash_secret)
            if self.config.hash_ip_in_events
            else (effective_ip or "unknown")
        )
        event_subject = (
            _hash_ip(effective_ip, secret=self.config.hash_secret)
            if (self.config.hash_ip_in_events and subject.startswith("ip:"))
            else subject
        )
        event = {
            "event_id": str(uuid.uuid4()),
            "app_id": self.config.app_id,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "trace_id": trace_id,
            "edge_request_id": edge_request_id,
            "deploy_sha": self.config.deploy_sha,
            "vector": vector,
            "action": action,
            "would_action": would_action,
            "effective_ip": event_ip,
            "user_id": event_subject,
            "path": scrub_payload(path, max_len=256),
            "route": scrub_payload(route, max_len=256),
            "status_code": str(status_code),
            "telemetry_trust": "untrusted_input",
            "untrusted_payload": scrub_payload(untrusted_payload, max_len=512),
        }
        await self._redis_op(
            request,
            lambda: redis.xadd(
                self.config.events_stream_key,
                event,
                maxlen=self.config.events_maxlen,
                approximate=True,
            ),
            op_name="xadd_event",
            default=None,
        )

    async def _check_sliding_window(
        self,
        redis: Any,
        *,
        key: str,
        window_s: int,
        limit: int,
    ) -> tuple[bool, int]:
        now = time.time()
        cutoff = now - max(1, window_s)
        member = f"{int(now * 1000)}:{uuid.uuid4().hex}"
        pipe = redis.pipeline(transaction=True)
        pipe.zremrangebyscore(key, 0, cutoff)
        pipe.zadd(key, {member: now})
        pipe.zcard(key)
        pipe.expire(key, max(2, window_s + 2))
        results = await pipe.execute()
        count = int(results[2])
        return (count <= limit, count)

    async def _record_404(
        self,
        redis: Any,
        *,
        key: str,
        window_s: int,
    ) -> int:
        now = time.time()
        cutoff = now - max(1, window_s)
        member = f"{int(now * 1000)}:{uuid.uuid4().hex}"
        pipe = redis.pipeline(transaction=True)
        pipe.zremrangebyscore(key, 0, cutoff)
        pipe.zadd(key, {member: now})
        pipe.zcard(key)
        pipe.expire(key, max(5, window_s + 5))
        results = await pipe.execute()
        return int(results[2])

    def _fail_closed_response(self, trace_id: str | None = None) -> Response:
        headers = {"X-AIS-Action": "fail_closed"}
        if trace_id:
            headers["X-Trace-Id"] = trace_id
        return JSONResponse(
            status_code=503,
            content={"detail": "Security backend unavailable."},
            headers=headers,
        )

    async def dispatch(self, request: Request, call_next) -> Response:
        cfg = self.config
        path = request.url.path

        raw_trace_header = request.headers.get("x-trace-id")
        if raw_trace_header is None:
            raw_trace_header = request.headers.get("x-correlation-id")
        trace_id, sanitized = sanitize_trace_id(raw_trace_header)
        edge_request_id = (
            sanitize_edge_request_id(request.headers.get(cfg.edge_request_id_header))
            if cfg.edge_request_id_header
            else ""
        )
        request.state.trace_id = trace_id
        request.state.trace_id_sanitized = sanitized
        request.state.edge_request_id = edge_request_id

        # Fast-path bypass when disabled or path is excluded.
        if cfg.mode == "off" or is_excluded_path(path, cfg.excluded_paths):
            request.state.ais_mode = cfg.mode
            request.state.ais_action = "allow"
            request.state.would_action = "allow"
            response = await call_next(request)
            response.headers["X-Trace-Id"] = trace_id
            return response

        client_host = request.client.host if request.client else None
        effective_ip = resolve_effective_ip(
            client_host=client_host,
            x_forwarded_for=request.headers.get("x-forwarded-for"),
            trust_proxy_headers=cfg.trust_proxy_headers,
        )
        route = normalize_route(path)
        subject = _extract_subject(request, effective_ip, cfg.session_cookie_names)
        is_shadow = cfg.mode == "shadow"

        request.state.effective_ip = effective_ip
        request.state.ais_app_id = cfg.app_id
        request.state.ais_mode = cfg.mode
        request.state.ais_action = "allow"
        request.state.would_action = "allow"
        request.state.ais_fail_open_triggered = False
        request.state.suspected_prompt_injection = False

        if self._external_redis is None and not (cfg.redis_url or "").strip():
            if not self._missing_redis_warned:
                self._missing_redis_warned = True
                logger.warning(
                    "ais_guard AIS_REDIS_URL no configurada (app_id=%s mode=%s fail_open=%s); "
                    "omitiendo conexión TCP a Redis.",
                    cfg.app_id,
                    cfg.mode,
                    cfg.fail_open,
                )
            request.state.ais_fail_open_triggered = True
            if cfg.mode == "enforce" and not cfg.fail_open:
                return self._fail_closed_response(trace_id)
            fallback_resp = self._apply_local_fallback(
                request,
                path=path,
                route=route,
                subject=subject,
                trace_id=trace_id,
                is_shadow=is_shadow,
            )
            if fallback_resp is not None:
                return fallback_resp
            response = await call_next(request)
            response.headers["X-Trace-Id"] = trace_id
            return response

        try:
            redis = self._get_redis()
        except Exception as exc:
            logger.warning(
                "ais_guard Redis init failure (app_id=%s fail_open=%s): %s",
                cfg.app_id,
                cfg.fail_open,
                exc,
            )
            request.state.ais_fail_open_triggered = True
            if cfg.fail_open:
                fallback_resp = self._apply_local_fallback(
                    request,
                    path=path,
                    route=route,
                    subject=subject,
                    trace_id=trace_id,
                    is_shadow=is_shadow,
                )
                if fallback_resp is not None:
                    return fallback_resp
                response = await call_next(request)
                response.headers["X-Trace-Id"] = trace_id
                return response
            return self._fail_closed_response(trace_id)
        query_params = dict(request.query_params)
        user_agent = request.headers.get("user-agent")
        untrusted_sample = json.dumps(
            {"query": query_params, "user_agent": user_agent},
            ensure_ascii=False,
        )

        # 1. Inert prompt-injection tagging (never blocks).
        if detect_prompt_injection(query_params, user_agent):
            request.state.suspected_prompt_injection = True
            _, failed = await self._redis_op(
                request,
                self._publish_event(
                    request,
                    redis,
                    trace_id=trace_id,
                    vector="prompt_injection_suspected",
                    action="allow",
                    would_action="tag_only",
                    effective_ip=effective_ip,
                    subject=subject,
                    path=path,
                    route=route,
                    status_code=0,
                    untrusted_payload=untrusted_sample,
                    edge_request_id=edge_request_id,
                ),
                op_name="tag_prompt_injection",
                default=None,
            )
            if failed and not cfg.fail_open:
                return self._fail_closed_response(trace_id)

        # 2. Declarative WAF-lite path traversal check on configured query parameters.
        has_traversal = any(
            detect_path_traversal(query_params.get(param))
            for param in cfg.waf_query_params
        )
        if has_traversal:
            would = "waf_block"
            request.state.would_action = would
            action = "allow" if is_shadow else would
            status_for_event = 200 if is_shadow else 403
            await self._publish_event(
                request,
                redis,
                trace_id=trace_id,
                vector="path_traversal",
                action=action,
                would_action=would,
                effective_ip=effective_ip,
                subject=subject,
                path=path,
                route=route,
                status_code=status_for_event,
                untrusted_payload=untrusted_sample,
                edge_request_id=edge_request_id,
            )
            if not is_shadow:
                request.state.ais_action = would
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Blocked by WAF-lite path traversal rule."},
                    headers={"X-AIS-Action": would, "X-Trace-Id": trace_id},
                )

        # 3. Kill switch, secondary IP bucket, bulkhead/RL, daily quota & low-and-slow.
        if cfg.bulkhead_enabled:
            rl_key = f"ais:bh:{cfg.app_id}:{route}:{subject}"
            ban_key = f"ais:bh:ban:{cfg.app_id}:{route}:{subject}"
        else:
            rl_key = f"ais:rl:{cfg.app_id}:{subject}"
            ban_key = f"ais:rl:ban:{cfg.app_id}:{subject}"

        if cfg.lua_atomic_enabled:
            ks_key = f"ais:killswitch:{cfg.app_id}"
            ip_rl_key = f"ais:iprl:{cfg.app_id}:{effective_ip}"
            ip_ban_key = f"ais:iprl:ban:{cfg.app_id}:{effective_ip}"
            daily_key = f"ais:daily:{cfg.app_id}:{subject}"
            slow_key = f"ais:slow:{cfg.app_id}:{subject}"
            slow_alerted_key = f"ais:slow:alerted:{cfg.app_id}:{subject}"
            is_write_method = request.method.upper() in cfg.killswitch_methods
            is_ks_exempt = is_excluded_path(path, cfg.killswitch_exempt_paths)
            now_ms = int(time.time() * 1000)
            nonce = uuid.uuid4().hex[:12]

            keys = (
                ks_key,
                ip_rl_key,
                ip_ban_key,
                rl_key,
                ban_key,
                daily_key,
                slow_key,
                slow_alerted_key,
            )
            args = (
                now_ms,
                nonce,
                1 if is_shadow else 0,
                1 if cfg.killswitch_enabled else 0,
                1 if is_write_method else 0,
                1 if is_ks_exempt else 0,
                1 if cfg.ip_rl_limit > 0 else 0,
                cfg.ip_rl_window_s,
                cfg.ip_rl_limit,
                cfg.ip_rl_ban_ttl_s,
                cfg.rl_window_s,
                cfg.rl_limit,
                cfg.bulkhead_ttl_s,
                1 if cfg.bulkhead_enabled else 0,
                1 if cfg.daily_req_limit > 0 else 0,
                cfg.daily_req_limit,
                cfg.daily_window_s,
                1 if cfg.slow_enabled else 0,
                cfg.slow_window_s,
                cfg.slow_threshold,
                cfg.slow_cooldown_s,
            )
            lua_res, lua_failed = await self._redis_op(
                request,
                lambda: eval_hot_path_lua(redis, keys, args),
                op_name="lua_hot_path",
                default=(1, "allow", "allow", 0, 0),
            )
            if lua_failed:
                if not cfg.fail_open:
                    return self._fail_closed_response(trace_id)
                fallback_resp = self._apply_local_fallback(
                    request,
                    path=path,
                    route=route,
                    subject=subject,
                    trace_id=trace_id,
                    is_shadow=is_shadow,
                )
                if fallback_resp is not None:
                    return fallback_resp

            allowed_flag, action, would_action, emit_slow, retry_after = lua_res

            if emit_slow == 1:
                await self._publish_event(
                    request,
                    redis,
                    trace_id=trace_id,
                    vector="low_and_slow_suspected",
                    action="allow",
                    would_action="slow_throttle_flag",
                    effective_ip=effective_ip,
                    subject=subject,
                    path=path,
                    route=route,
                    status_code=200,
                    untrusted_payload=untrusted_sample,
                    edge_request_id=edge_request_id,
                )

            if would_action != "allow":
                request.state.would_action = would_action
                vector = "volumetric_burst"
                block_status = 429
                detail = "Route bulkhead rate limit exceeded."
                if would_action == "kill_switch_active":
                    vector = "kill_switch_active"
                    block_status = 503
                    detail = "Service temporarily in read-only mode."
                elif would_action == "ip_rate_limit_ttl":
                    vector = "ip_volumetric_burst"
                    block_status = 429
                    detail = "IP rate limit exceeded."
                elif would_action == "daily_quota_exceeded":
                    vector = "daily_quota"
                    block_status = 429
                    detail = "Daily request quota exceeded."

                if is_shadow:
                    await self._publish_event(
                        request,
                        redis,
                        trace_id=trace_id,
                        vector=vector,
                        action="allow",
                        would_action=would_action,
                        effective_ip=effective_ip,
                        subject=subject,
                        path=path,
                        route=route,
                        status_code=200,
                        untrusted_payload=untrusted_sample,
                        edge_request_id=edge_request_id,
                    )
                elif allowed_flag == 0:
                    request.state.ais_action = action
                    await self._publish_event(
                        request,
                        redis,
                        trace_id=trace_id,
                        vector=vector,
                        action=action,
                        would_action=would_action,
                        effective_ip=effective_ip,
                        subject=subject,
                        path=path,
                        route=route,
                        status_code=block_status,
                        untrusted_payload=untrusted_sample,
                        edge_request_id=edge_request_id,
                    )
                    headers = {"X-AIS-Action": action, "X-Trace-Id": trace_id}
                    if action in {"kill_switch_active", "ip_rate_limit_ttl", "daily_quota_exceeded"}:
                        headers["Retry-After"] = str(max(1, retry_after))
                    return JSONResponse(
                        status_code=block_status,
                        content={"detail": detail},
                        headers=headers,
                    )
        else:
            is_banned, ban_failed = await self._redis_op(
                request,
                lambda: redis.exists(ban_key),
                op_name="bulkhead_check_ban",
                default=0,
            )
            if ban_failed and not cfg.fail_open:
                return self._fail_closed_response(trace_id)

            allowed = True
            if not ban_failed and not is_banned:
                (allowed, _), rl_failed = await self._redis_op(
                    request,
                    lambda: self._check_sliding_window(
                        redis,
                        key=rl_key,
                        window_s=cfg.rl_window_s,
                        limit=cfg.rl_limit,
                    ),
                    op_name="bulkhead_sliding_window",
                    default=(True, 0),
                )
                if rl_failed and not cfg.fail_open:
                    return self._fail_closed_response(trace_id)

            if is_banned or not allowed:
                would = "bulkhead_throttle" if cfg.bulkhead_enabled else "rate_limit_ttl"
                request.state.would_action = would
                if is_shadow:
                    await self._publish_event(
                        request,
                        redis,
                        trace_id=trace_id,
                        vector="volumetric_burst",
                        action="allow",
                        would_action=would,
                        effective_ip=effective_ip,
                        subject=subject,
                        path=path,
                        route=route,
                        status_code=200,
                        untrusted_payload=untrusted_sample,
                        edge_request_id=edge_request_id,
                    )
                else:
                    if not allowed and not is_banned:
                        await self._redis_op(
                            request,
                            lambda: redis.set(ban_key, "1", ex=cfg.bulkhead_ttl_s),
                            op_name="bulkhead_set_ban",
                            default=None,
                        )
                    request.state.ais_action = would
                    await self._publish_event(
                        request,
                        redis,
                        trace_id=trace_id,
                        vector="volumetric_burst",
                        action=would,
                        would_action=would,
                        effective_ip=effective_ip,
                        subject=subject,
                        path=path,
                        route=route,
                        status_code=429,
                        untrusted_payload=untrusted_sample,
                        edge_request_id=edge_request_id,
                    )
                    return JSONResponse(
                        status_code=429,
                        content={"detail": "Route bulkhead rate limit exceeded."},
                        headers={"X-AIS-Action": would, "X-Trace-Id": trace_id},
                    )

        # Forward request to the host FastAPI application.
        response = await call_next(request)
        response.headers["X-Trace-Id"] = trace_id

        # 4. Post-response 3x404 enumeration detection (never mutates response).
        if response.status_code == 404:
            enum_key = f"ais:enum404:{cfg.app_id}:{subject}"
            count, enum_failed = await self._redis_op(
                request,
                lambda: self._record_404(redis, key=enum_key, window_s=cfg.enum_window_s),
                op_name="enum_404_track",
                default=0,
            )
            if not enum_failed and count >= cfg.enum_404_threshold:
                would = "enumeration_flag"
                request.state.would_action = would
                await self._publish_event(
                    request,
                    redis,
                    trace_id=trace_id,
                    vector="enumeration_404",
                    action="allow",
                    would_action=would,
                    effective_ip=effective_ip,
                    subject=subject,
                    path=path,
                    route=route,
                    status_code=404,
                    untrusted_payload=untrusted_sample,
                    edge_request_id=edge_request_id,
                )

        return response
