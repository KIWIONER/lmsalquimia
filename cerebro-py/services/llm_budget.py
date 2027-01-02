"""Daily token budget manager with atomic Redis reservation, reconciliation, and soft degradation."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from config import (
    LLM_BUDGET_FAIL_OPEN,
    LLM_BUDGET_REDIS_TIMEOUT_MS,
    LLM_BUDGET_REDIS_URL,
    LLM_GLOBAL_DAILY_TOKEN_LIMIT,
    LLM_GLOBAL_SOFT_PCT,
    LLM_SOFT_BLOCK_ANONYMOUS,
    LLM_USER_DAILY_TOKEN_LIMIT,
)

logger = logging.getLogger("cerebro-py.llm_budget")

# Atomic reservation across user + global daily counters (check-before-increment).
# KEYS: [user_key, global_key]
# ARGV: [est, user_limit, global_limit, soft_threshold, soft_block_anon (1|0), is_anon (1|0), ttl_s]
# Returns: {allowed (1|0), state, reason, user_inc (1|0), global_inc (1|0)}
RESERVE_BUDGET_LUA = """
local user_key = KEYS[1]
local global_key = KEYS[2]
local est = tonumber(ARGV[1])
local user_limit = tonumber(ARGV[2])
local global_limit = tonumber(ARGV[3])
local soft_threshold = tonumber(ARGV[4])
local soft_block_anon = tonumber(ARGV[5]) == 1
local is_anon = tonumber(ARGV[6]) == 1
local ttl_s = tonumber(ARGV[7])

local user_total = tonumber(redis.call('GET', user_key) or '0')
local global_total = tonumber(redis.call('GET', global_key) or '0')

if user_limit > 0 and (user_total + est) > user_limit then
    return {0, 'exhausted', 'user_quota_exceeded', 0, 0}
end

if global_limit > 0 and (global_total + est) > global_limit then
    return {0, 'exhausted', 'global_quota_exceeded', 0, 0}
end

if global_limit > 0 and soft_block_anon and is_anon and (global_total + est) >= soft_threshold then
    return {0, 'exhausted', 'anonymous_soft_blocked', 0, 0}
end

local user_inc = 0
local global_inc = 0
local state = 'normal'

if user_limit > 0 then
    redis.call('INCRBY', user_key, est)
    if redis.call('TTL', user_key) == -1 then
        redis.call('EXPIRE', user_key, ttl_s)
    end
    user_inc = 1
end

if global_limit > 0 then
    local new_global = redis.call('INCRBY', global_key, est)
    if redis.call('TTL', global_key) == -1 then
        redis.call('EXPIRE', global_key, ttl_s)
    end
    global_inc = 1
    if new_global >= soft_threshold then
        state = 'degraded_soft'
    end
end

return {1, state, 'ok', user_inc, global_inc}
"""

RESERVE_BUDGET_LUA_SHA = hashlib.sha1(RESERVE_BUDGET_LUA.encode("utf-8")).hexdigest()


def _is_noscript_error(exc: Exception) -> bool:
    return "NOSCRIPT" in str(exc).upper() or exc.__class__.__name__ == "NoScriptError"


# Clamps counter at >= 0 after applying signed delta (KEYS[1], ARGV[1]=delta, ARGV[2]=ttl_s)
_ADJUST_FLOOR_LUA = """
local current = redis.call('INCRBY', KEYS[1], tonumber(ARGV[1]))
if current < 0 then
    redis.call('SET', KEYS[1], '0', 'EX', tonumber(ARGV[2]))
    return 0
end
if redis.call('TTL', KEYS[1]) < 0 then
    redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return current
"""


class LLMBudgetExceededError(RuntimeError):
    """Raised when a user or global daily LLM token budget is exhausted."""

    def __init__(
        self,
        *,
        state: str = "exhausted",
        retry_after_s: int = 3600,
        reason: str = "budget_exhausted",
    ) -> None:
        super().__init__(f"LLM budget exhausted ({reason}).")
        self.state = state
        self.retry_after_s = max(1, int(retry_after_s))
        self.reason = reason


@dataclass(frozen=True)
class LLMBudgetConfig:
    user_daily_token_limit: int = 0
    global_daily_token_limit: int = 0
    global_soft_pct: int = 80
    soft_block_anonymous: bool = False
    redis_url: str = ""
    redis_timeout_ms: int = 500
    fail_open: bool = True

    @property
    def enabled(self) -> bool:
        return self.user_daily_token_limit > 0 or self.global_daily_token_limit > 0

    @property
    def redis_timeout_s(self) -> float:
        return max(0.001, self.redis_timeout_ms / 1000.0)

    @property
    def global_soft_threshold(self) -> int:
        if self.global_daily_token_limit <= 0:
            return 0
        pct = max(1, min(100, int(self.global_soft_pct)))
        return max(1, (self.global_daily_token_limit * pct) // 100)

    @classmethod
    def from_env(cls) -> "LLMBudgetConfig":
        raw_url = (
            os.getenv("LLM_BUDGET_REDIS_URL")
            or os.getenv("AIS_REDIS_URL")
            or LLM_BUDGET_REDIS_URL
            or ""
        ).strip()
        return cls(
            user_daily_token_limit=max(
                0,
                int(os.getenv("LLM_USER_DAILY_TOKEN_LIMIT", str(LLM_USER_DAILY_TOKEN_LIMIT))),
            ),
            global_daily_token_limit=max(
                0,
                int(os.getenv("LLM_GLOBAL_DAILY_TOKEN_LIMIT", str(LLM_GLOBAL_DAILY_TOKEN_LIMIT))),
            ),
            global_soft_pct=max(
                1,
                min(100, int(os.getenv("LLM_GLOBAL_SOFT_PCT", str(LLM_GLOBAL_SOFT_PCT)))),
            ),
            soft_block_anonymous=(
                os.getenv("LLM_SOFT_BLOCK_ANONYMOUS", str(LLM_SOFT_BLOCK_ANONYMOUS))
                .strip()
                .lower()
                in {"1", "true", "yes", "on"}
            ),
            redis_url=raw_url,
            redis_timeout_ms=max(
                1,
                int(os.getenv("LLM_BUDGET_REDIS_TIMEOUT_MS", str(LLM_BUDGET_REDIS_TIMEOUT_MS))),
            ),
            fail_open=(
                os.getenv("LLM_BUDGET_FAIL_OPEN", str(LLM_BUDGET_FAIL_OPEN))
                .strip()
                .lower()
                not in {"0", "false", "no", "off"}
            ),
        )


@dataclass(frozen=True)
class BudgetReservation:
    """Immutable snapshot of the exact UTC day keys used during reservation."""

    allowed: bool
    state: str  # "normal" | "degraded_soft" | "exhausted"
    reserved_tokens: int
    day_key: str
    user_key: str
    global_key: str
    ttl_s: int
    retry_after_s: int = 0
    reason: str = "ok"
    user_incremented: bool = False
    global_incremented: bool = False


def hash_user_id(user_id: str | None) -> str:
    raw = (user_id or "anonymous").strip() or "anonymous"
    return hashlib.sha256(raw.encode("utf-8", errors="ignore")).hexdigest()[:16]


def utc_day_and_ttl(now: datetime | None = None) -> tuple[str, int, int]:
    """Return (YYYYMMDD, ttl_s_with_1h_margin, retry_after_until_midnight_s)."""
    current = now.astimezone(timezone.utc) if now else datetime.now(timezone.utc)
    day_key = current.strftime("%Y%m%d")
    next_midnight = (current + timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    until_midnight = max(1, int((next_midnight - current).total_seconds()))
    return day_key, until_midnight + 3600, until_midnight


class _InMemoryBudgetFallback:
    """Bounded per-process UTC day token counter used when Redis is unavailable."""

    def __init__(self, *, max_keys: int = 2048) -> None:
        self._max_keys = max(16, int(max_keys))
        self._counters: dict[str, int] = {}

    def _evict_if_needed(self, key: str) -> None:
        if key not in self._counters and len(self._counters) >= self._max_keys:
            oldest_key = next(iter(self._counters))
            self._counters.pop(oldest_key, None)

    def reserve(
        self,
        *,
        day_key: str,
        user_key: str,
        global_key: str,
        est: int,
        user_limit: int,
        global_limit: int,
        soft_threshold: int,
        soft_block_anon: bool,
        is_anon: bool,
        ttl_s: int,
        retry_after_s: int,
    ) -> BudgetReservation:
        # Drop stale day keys opportunistically.
        stale_keys = [k for k in self._counters if day_key not in k]
        for k in stale_keys:
            self._counters.pop(k, None)

        user_total = self._counters.get(user_key, 0)
        global_total = self._counters.get(global_key, 0)

        if user_limit > 0 and (user_total + est) > user_limit:
            return BudgetReservation(
                allowed=False,
                state="exhausted",
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
                retry_after_s=retry_after_s,
                reason="local_fallback_user_quota_exceeded",
            )
        if global_limit > 0 and (global_total + est) > global_limit:
            return BudgetReservation(
                allowed=False,
                state="exhausted",
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
                retry_after_s=retry_after_s,
                reason="local_fallback_global_quota_exceeded",
            )
        if global_limit > 0 and soft_block_anon and is_anon and (global_total + est) >= soft_threshold:
            return BudgetReservation(
                allowed=False,
                state="exhausted",
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
                retry_after_s=retry_after_s,
                reason="local_fallback_anonymous_soft_blocked",
            )

        user_inc = False
        global_inc = False
        state = "normal"
        if user_limit > 0:
            self._evict_if_needed(user_key)
            self._counters[user_key] = user_total + est
            user_inc = True
        if global_limit > 0:
            self._evict_if_needed(global_key)
            new_global = global_total + est
            self._counters[global_key] = new_global
            global_inc = True
            if new_global >= soft_threshold:
                state = "degraded_soft"

        return BudgetReservation(
            allowed=True,
            state=state,
            reserved_tokens=est,
            day_key=day_key,
            user_key=user_key,
            global_key=global_key,
            ttl_s=ttl_s,
            reason="local_fallback_ok",
            user_incremented=user_inc,
            global_incremented=global_inc,
        )

    def adjust(self, key: str, delta: int) -> None:
        if key not in self._counters:
            return
        self._counters[key] = max(0, self._counters[key] + delta)


class LLMBudgetManager:
    """Manages per-user and global daily token budgets with fail-open Redis semantics."""

    def __init__(
        self,
        config: LLMBudgetConfig | None = None,
        redis_client: Any | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.config = config if config is not None else LLMBudgetConfig.from_env()
        self._external_redis = redis_client
        self._lazy_redis: Any | None = None
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._local_fallback = _InMemoryBudgetFallback()

    def _get_redis(self) -> Any | None:
        if self._external_redis is not None:
            return self._external_redis
        if not self.config.redis_url:
            return None
        if self._lazy_redis is None:
            import redis.asyncio as aioredis

            self._lazy_redis = aioredis.from_url(
                self.config.redis_url,
                decode_responses=True,
                socket_connect_timeout=self.config.redis_timeout_s,
                socket_timeout=self.config.redis_timeout_s,
            )
        return self._lazy_redis

    def _keys(self, user_id: str | None) -> tuple[str, str, str, int, int]:
        day_key, ttl_s, retry_after_s = utc_day_and_ttl(self._clock())
        user_key = f"budget:user:{day_key}:{hash_user_id(user_id)}"
        global_key = f"budget:global:{day_key}"
        return day_key, user_key, global_key, ttl_s, retry_after_s

    async def _run(self, coro_factory: Callable[[], Any], op_name: str, default: Any) -> tuple[Any, bool]:
        try:
            res = await asyncio.wait_for(coro_factory(), timeout=self.config.redis_timeout_s)
            return res, False
        except Exception as exc:
            logger.warning("llm_budget Redis failure (op=%s fail_open=%s): %s", op_name, self.config.fail_open, exc)
            return default, True

    async def _adjust_floor(self, redis: Any, key: str, delta: int, ttl_s: int) -> None:
        if delta == 0:
            return
        try:
            await self._run(
                lambda: redis.eval(_ADJUST_FLOOR_LUA, 1, key, int(delta), int(ttl_s)),
                op_name="budget_adjust_floor",
                default=0,
            )
        except Exception:
            pass

    async def check_state(self, user_id: str | None) -> tuple[str, int]:
        """Lightweight read-only budget check used to set X-LLM-Budget-State before SSE chunks."""
        if not self.config.enabled:
            return "normal", 0

        redis = self._get_redis()
        if redis is None:
            return ("normal", 0) if self.config.fail_open else ("exhausted", 60)

        _, user_key, global_key, _, retry_after_s = self._keys(user_id)
        raw_vals, failed = await self._run(
            lambda: redis.mget(user_key, global_key),
            op_name="budget_check_state",
            default=[None, None],
        )
        if failed:
            return ("normal", 0) if self.config.fail_open else ("exhausted", 60)

        user_used = int(raw_vals[0] or 0)
        global_used = int(raw_vals[1] or 0)

        if self.config.user_daily_token_limit > 0 and user_used >= self.config.user_daily_token_limit:
            return "exhausted", retry_after_s
        if self.config.global_daily_token_limit > 0:
            if global_used >= self.config.global_daily_token_limit:
                return "exhausted", retry_after_s
            if global_used >= self.config.global_soft_threshold:
                is_anon = (user_id or "anonymous").strip().lower() in ("", "anonymous")
                if self.config.soft_block_anonymous and is_anon:
                    return "exhausted", retry_after_s
                return "degraded_soft", 0
        return "normal", 0

    async def _eval_reserve_lua(
        self,
        redis: Any,
        *,
        user_key: str,
        global_key: str,
        est: int,
        is_anon: bool,
        ttl_s: int,
    ) -> list[Any]:
        args = (
            est,
            int(self.config.user_daily_token_limit),
            int(self.config.global_daily_token_limit),
            int(self.config.global_soft_threshold),
            1 if self.config.soft_block_anonymous else 0,
            1 if is_anon else 0,
            int(ttl_s),
        )
        try:
            return await redis.evalsha(RESERVE_BUDGET_LUA_SHA, 2, user_key, global_key, *args)
        except Exception as exc:
            if not _is_noscript_error(exc):
                raise
            return await redis.eval(RESERVE_BUDGET_LUA, 2, user_key, global_key, *args)

    async def reserve(self, user_id: str | None, estimated_tokens: int) -> BudgetReservation:
        """Atomically reserve estimated tokens on the current UTC day keys via single Lua script."""
        est = max(1, int(estimated_tokens))
        day_key, user_key, global_key, ttl_s, retry_after_s = self._keys(user_id)

        if not self.config.enabled:
            return BudgetReservation(
                allowed=True,
                state="normal",
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
            )

        is_anon = (user_id or "anonymous").strip().lower() in ("", "anonymous")
        redis = self._get_redis()
        if redis is None:
            if self.config.fail_open:
                return self._local_fallback.reserve(
                    day_key=day_key,
                    user_key=user_key,
                    global_key=global_key,
                    est=est,
                    user_limit=self.config.user_daily_token_limit,
                    global_limit=self.config.global_daily_token_limit,
                    soft_threshold=self.config.global_soft_threshold,
                    soft_block_anon=self.config.soft_block_anonymous,
                    is_anon=is_anon,
                    ttl_s=ttl_s,
                    retry_after_s=retry_after_s,
                )
            return BudgetReservation(
                allowed=False,
                state="exhausted",
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
                retry_after_s=60,
                reason="redis_unavailable",
            )

        raw, failed = await self._run(
            lambda: self._eval_reserve_lua(
                redis,
                user_key=user_key,
                global_key=global_key,
                est=est,
                is_anon=is_anon,
                ttl_s=ttl_s,
            ),
            op_name="budget_reserve_lua",
            default=None,
        )
        if failed or not raw or len(raw) < 5:
            if self.config.fail_open:
                return self._local_fallback.reserve(
                    day_key=day_key,
                    user_key=user_key,
                    global_key=global_key,
                    est=est,
                    user_limit=self.config.user_daily_token_limit,
                    global_limit=self.config.global_daily_token_limit,
                    soft_threshold=self.config.global_soft_threshold,
                    soft_block_anon=self.config.soft_block_anonymous,
                    is_anon=is_anon,
                    ttl_s=ttl_s,
                    retry_after_s=retry_after_s,
                )
            return BudgetReservation(
                allowed=False,
                state="exhausted",
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
                retry_after_s=60,
                reason="redis_error_fail_closed",
            )

        allowed = int(raw[0]) == 1
        state = raw[1].decode("utf-8", errors="ignore") if isinstance(raw[1], bytes) else str(raw[1])
        reason = raw[2].decode("utf-8", errors="ignore") if isinstance(raw[2], bytes) else str(raw[2])
        user_inc = int(raw[3]) == 1
        global_inc = int(raw[4]) == 1

        if not allowed:
            return BudgetReservation(
                allowed=False,
                state=state,
                reserved_tokens=0,
                day_key=day_key,
                user_key=user_key,
                global_key=global_key,
                ttl_s=ttl_s,
                retry_after_s=retry_after_s,
                reason=reason,
            )

        return BudgetReservation(
            allowed=True,
            state=state,
            reserved_tokens=est,
            day_key=day_key,
            user_key=user_key,
            global_key=global_key,
            ttl_s=ttl_s,
            reason=reason,
            user_incremented=user_inc,
            global_incremented=global_inc,
        )

    async def reconcile(
        self,
        reservation: BudgetReservation,
        actual_tokens: Optional[int],
    ) -> None:
        """Adjust exact reservation-day keys by (actual - reserved), floored at 0."""
        if not (reservation.user_incremented or reservation.global_incremented):
            return
        if actual_tokens is None:
            # Provider did not return usage: keep conservative estimate.
            return
        delta = max(0, int(actual_tokens)) - reservation.reserved_tokens
        if delta == 0:
            return
        if reservation.reason == "local_fallback_ok":
            if reservation.user_incremented:
                self._local_fallback.adjust(reservation.user_key, delta)
            if reservation.global_incremented:
                self._local_fallback.adjust(reservation.global_key, delta)
            return
        redis = self._get_redis()
        if redis is None:
            return
        if reservation.user_incremented:
            await self._adjust_floor(redis, reservation.user_key, delta, reservation.ttl_s)
        if reservation.global_incremented:
            await self._adjust_floor(redis, reservation.global_key, delta, reservation.ttl_s)


_default_budget_manager: Optional[LLMBudgetManager] = None


def get_default_budget_manager() -> LLMBudgetManager:
    global _default_budget_manager
    if _default_budget_manager is None:
        _default_budget_manager = LLMBudgetManager(config=LLMBudgetConfig.from_env())
    return _default_budget_manager
