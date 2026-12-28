"""Portable atomic Redis Lua script and EVALSHA/EVAL runner for ais_guard."""

from __future__ import annotations

import hashlib
from typing import Any, Sequence

from redis.exceptions import NoScriptError

# All keys are passed explicitly via KEYS[1..8] (Cluster / Upstash compatible).
# KEYS:
#   1: ks_key           (ais:killswitch:{app_id})
#   2: ip_rl_key        (ais:iprl:{app_id}:{effective_ip})
#   3: ip_ban_key       (ais:iprl:ban:{app_id}:{effective_ip})
#   4: rl_key           (ais:bh:{app_id}:{route}:{subject} or ais:rl:{app_id}:{subject})
#   5: ban_key          (ais:bh:ban:{app_id}:{route}:{subject} or ais:rl:ban:{app_id}:{subject})
#   6: daily_key        (ais:daily:{app_id}:{subject})
#   7: slow_key         (ais:slow:{app_id}:{subject})
#   8: slow_alerted_key (ais:slow:alerted:{app_id}:{subject})
#
# ARGV:
#   1: now_ms
#   2: nonce
#   3: is_shadow (1|0)
#   4: ks_enabled (1|0)
#   5: is_write_method (1|0)
#   6: is_ks_exempt (1|0)
#   7: ip_rl_enabled (1|0)
#   8: ip_rl_window_s
#   9: ip_rl_limit
#   10: ip_rl_ban_ttl_s
#   11: rl_window_s
#   12: rl_limit
#   13: ban_ttl_s
#   14: bulkhead_enabled (1|0)
#   15: daily_enabled (1|0)
#   16: daily_limit
#   17: daily_window_s
#   18: slow_enabled (1|0)
#   19: slow_window_s
#   20: slow_threshold
#   21: slow_cooldown_s
#
# Returns: {allowed (1|0), action, would_action, emit_slow (1|0), retry_after_s}
HOT_PATH_LUA = """
local ks_key = KEYS[1]
local ip_rl_key = KEYS[2]
local ip_ban_key = KEYS[3]
local rl_key = KEYS[4]
local ban_key = KEYS[5]
local daily_key = KEYS[6]
local slow_key = KEYS[7]
local slow_alerted_key = KEYS[8]

local now_ms = tonumber(ARGV[1])
local nonce = ARGV[2]
local member = tostring(now_ms) .. ':' .. nonce
local is_shadow = tonumber(ARGV[3]) == 1

local ks_enabled = tonumber(ARGV[4]) == 1
local is_write_method = tonumber(ARGV[5]) == 1
local is_ks_exempt = tonumber(ARGV[6]) == 1

local ip_rl_enabled = tonumber(ARGV[7]) == 1
local ip_rl_window_s = tonumber(ARGV[8])
local ip_rl_limit = tonumber(ARGV[9])
local ip_rl_ban_ttl_s = tonumber(ARGV[10])

local rl_window_s = tonumber(ARGV[11])
local rl_limit = tonumber(ARGV[12])
local ban_ttl_s = tonumber(ARGV[13])
local bulkhead_enabled = tonumber(ARGV[14]) == 1

local daily_enabled = tonumber(ARGV[15]) == 1
local daily_limit = tonumber(ARGV[16])
local daily_window_s = tonumber(ARGV[17])

local slow_enabled = tonumber(ARGV[18]) == 1
local slow_window_s = tonumber(ARGV[19])
local slow_threshold = tonumber(ARGV[20])
local slow_cooldown_s = tonumber(ARGV[21])

-- 1. Kill switch (read-only mode for write methods, zero counter mutations)
if ks_enabled and is_write_method and (not is_ks_exempt) then
    if redis.call('EXISTS', ks_key) == 1 then
        local ttl = redis.call('PTTL', ks_key)
        local retry_after = 60
        if ttl and ttl > 0 then
            retry_after = math.max(1, math.ceil(ttl / 1000))
        end
        if is_shadow then
            return {1, 'allow', 'kill_switch_active', 0, retry_after}
        else
            return {0, 'kill_switch_active', 'kill_switch_active', 0, retry_after}
        end
    end
end

-- 2. Secondary per-IP bucket (evaluated BEFORE creating any per-subject keys)
if ip_rl_enabled and ip_rl_limit > 0 then
    local ip_banned = redis.call('EXISTS', ip_ban_key) == 1
    local ip_exceeded = false
    if not ip_banned then
        local ip_cutoff = now_ms - (ip_rl_window_s * 1000)
        redis.call('ZREMRANGEBYSCORE', ip_rl_key, '-inf', ip_cutoff)
        redis.call('ZADD', ip_rl_key, now_ms, member)
        local ip_count = redis.call('ZCARD', ip_rl_key)
        redis.call('EXPIRE', ip_rl_key, math.max(2, ip_rl_window_s + 2))
        if ip_count > ip_rl_limit then
            ip_exceeded = true
        end
    end
    if ip_banned or ip_exceeded then
        if (not is_shadow) and (not ip_banned) then
            redis.call('SET', ip_ban_key, '1', 'EX', ip_rl_ban_ttl_s)
        end
        local retry_after = ip_rl_ban_ttl_s
        if ip_banned then
            local bttl = redis.call('PTTL', ip_ban_key)
            if bttl and bttl > 0 then
                retry_after = math.max(1, math.ceil(bttl / 1000))
            end
        end
        if is_shadow then
            return {1, 'allow', 'ip_rate_limit_ttl', 0, retry_after}
        else
            return {0, 'ip_rate_limit_ttl', 'ip_rate_limit_ttl', 0, retry_after}
        end
    end
end

-- 3. Per-(app_id, [route], subject) ban check + sliding window
local rl_action = 'rate_limit_ttl'
if bulkhead_enabled then
    rl_action = 'bulkhead_throttle'
end

local is_banned = redis.call('EXISTS', ban_key) == 1
local rl_exceeded = false
if not is_banned then
    local rl_cutoff = now_ms - (rl_window_s * 1000)
    redis.call('ZREMRANGEBYSCORE', rl_key, '-inf', rl_cutoff)
    redis.call('ZADD', rl_key, now_ms, member)
    local rl_count = redis.call('ZCARD', rl_key)
    redis.call('EXPIRE', rl_key, math.max(2, rl_window_s + 2))
    if rl_count > rl_limit then
        rl_exceeded = true
    end
end

if is_banned or rl_exceeded then
    if (not is_shadow) and (not is_banned) then
        redis.call('SET', ban_key, '1', 'EX', ban_ttl_s)
    end
    local retry_after = ban_ttl_s
    if is_banned then
        local bttl = redis.call('PTTL', ban_key)
        if bttl and bttl > 0 then
            retry_after = math.max(1, math.ceil(bttl / 1000))
        end
    end
    if is_shadow then
        return {1, 'allow', rl_action, 0, retry_after}
    else
        return {0, rl_action, rl_action, 0, retry_after}
    end
end

-- 4. Daily request quota (simple INCR + EXPIRE on first hit to save memory)
local would_action = 'allow'
if daily_enabled and daily_limit > 0 then
    local daily_count = redis.call('INCR', daily_key)
    if daily_count == 1 then
        redis.call('EXPIRE', daily_key, math.max(1, daily_window_s))
    end
    if daily_count > daily_limit then
        if is_shadow then
            would_action = 'daily_quota_exceeded'
        else
            local dttl = redis.call('PTTL', daily_key)
            local retry_after = daily_window_s
            if dttl and dttl > 0 then
                retry_after = math.max(1, math.ceil(dttl / 1000))
            end
            return {0, 'daily_quota_exceeded', 'daily_quota_exceeded', 0, retry_after}
        end
    end
end

-- 5. Non-blocking low-and-slow detection with cooldown deduplication
local emit_slow = 0
if slow_enabled and slow_threshold > 0 then
    local slow_cutoff = now_ms - (slow_window_s * 1000)
    redis.call('ZREMRANGEBYSCORE', slow_key, '-inf', slow_cutoff)
    redis.call('ZADD', slow_key, now_ms, member)
    local slow_count = redis.call('ZCARD', slow_key)
    redis.call('EXPIRE', slow_key, math.max(5, slow_window_s + 5))
    if slow_count >= slow_threshold then
        local alerted = redis.call('SET', slow_alerted_key, '1', 'EX', math.max(1, slow_cooldown_s), 'NX')
        if alerted then
            emit_slow = 1
        end
    end
end

return {1, 'allow', would_action, emit_slow, 0}
"""

HOT_PATH_LUA_SHA = hashlib.sha1(HOT_PATH_LUA.encode("utf-8")).hexdigest()


def _decode_str(value: Any, default: str = "allow") -> str:
    if value is None:
        return default
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="ignore")
    return str(value)


def _is_noscript_error(exc: Exception) -> bool:
    if isinstance(exc, NoScriptError):
        return True
    return "NOSCRIPT" in str(exc).upper()


async def eval_hot_path_lua(
    redis: Any,
    keys: Sequence[str],
    args: Sequence[Any],
    *,
    script: str = HOT_PATH_LUA,
    sha: str = HOT_PATH_LUA_SHA,
) -> tuple[int, str, str, int, int]:
    """Run atomic hot-path Lua via EVALSHA with automatic EVAL fallback on NOSCRIPT."""
    numkeys = len(keys)
    try:
        raw = await redis.evalsha(sha, numkeys, *keys, *args)
    except Exception as exc:
        if not _is_noscript_error(exc):
            raise
        raw = await redis.eval(script, numkeys, *keys, *args)

    if not raw or len(raw) < 5:
        raise ValueError(f"Unexpected Lua hot-path result: {raw!r}")

    allowed = int(raw[0])
    action = _decode_str(raw[1], "allow")
    would_action = _decode_str(raw[2], "allow")
    emit_slow = int(raw[3])
    retry_after = int(raw[4])
    return (allowed, action, would_action, emit_slow, retry_after)
