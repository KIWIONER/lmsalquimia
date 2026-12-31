"""Local deterministic tests for AIS Fase 2 (ais_guard Lua/detectors + cerebro-py llm_budget).

NOTE: When Docker Redis is unavailable in the sandbox, InMemoryLuaRedis emulates the exact
atomic semantics of ais_guard/lua.py and llm_budget._ADJUST_FLOOR_LUA so all behaviors can
be verified deterministically with 0 LLM tokens.
"""

from __future__ import annotations

import asyncio
import json
import time
from datetime import datetime, timezone
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from redis.exceptions import NoScriptError

from ais_guard import AISGuardConfig, AISGuardMiddleware
from ais_guard.detectors import detect_path_traversal
from ais_guard.lua import HOT_PATH_LUA_SHA
from schemas.llm import LLMRouterRequest
from services.llm_budget import (
    LLMBudgetConfig,
    LLMBudgetExceededError,
    LLMBudgetManager,
    hash_user_id,
)
from services.llm_router import LLMRouter


class InMemoryLuaRedis:
    """Thread/async-atomic in-memory Redis double implementing ais_guard Lua & budget ops."""

    def __init__(self, *, time_fn=None, fail_first_evalsha_noscript: bool = False) -> None:
        self._time = time_fn or time.time
        self.kv: dict[str, str] = {}
        self.zsets: dict[str, dict[str, float]] = {}
        self.ttls: dict[str, float] = {}  # expiry epoch seconds
        self.streams: dict[str, list[tuple[str, dict[str, str]]]] = {}
        self.evalsha_calls = 0
        self.eval_calls = 0
        self._noscript_once = fail_first_evalsha_noscript
        self.loaded_shas: set[str] = set() if fail_first_evalsha_noscript else {HOT_PATH_LUA_SHA}
        self._lock = asyncio.Lock()
        self._seq = 0

    def _is_expired(self, key: str) -> bool:
        exp = self.ttls.get(key)
        if exp is not None and self._time() >= exp:
            self.kv.pop(key, None)
            self.zsets.pop(key, None)
            self.ttls.pop(key, None)
            return True
        return False

    def _exists_sync(self, key: str) -> int:
        if self._is_expired(key):
            return 0
        return 1 if (key in self.kv or key in self.zsets) else 0

    def _pttl_sync(self, key: str) -> int:
        if self._is_expired(key):
            return -2
        exp = self.ttls.get(key)
        if exp is None:
            return -1
        return max(1, int((exp - self._time()) * 1000))

    def _expire_sync(self, key: str, seconds: int) -> None:
        self.ttls[key] = self._time() + max(1, int(seconds))

    def _zprune_add_card(self, key: str, cutoff: float, score: float, member: str, ttl_s: int) -> int:
        self._is_expired(key)
        z = self.zsets.setdefault(key, {})
        for m in [k for k, v in z.items() if v <= cutoff]:
            del z[m]
        z[member] = score
        self._expire_sync(key, ttl_s)
        return len(z)

    def _run_hot_path_lua(self, keys: tuple[str, ...], args: tuple[Any, ...]) -> list[Any]:
        ks_key, ip_rl_key, ip_ban_key, rl_key, ban_key, daily_key, slow_key, slow_alerted_key = keys
        (
            now_ms,
            nonce,
            is_shadow,
            ks_enabled,
            is_write_method,
            is_ks_exempt,
            ip_rl_enabled,
            ip_rl_window_s,
            ip_rl_limit,
            ip_rl_ban_ttl_s,
            rl_window_s,
            rl_limit,
            ban_ttl_s,
            bulkhead_enabled,
            daily_enabled,
            daily_limit,
            daily_window_s,
            slow_enabled,
            slow_window_s,
            slow_threshold,
            slow_cooldown_s,
        ) = args

        now_ms = int(now_ms)
        member = f"{now_ms}:{nonce}"
        is_shadow = int(is_shadow) == 1
        ks_enabled = int(ks_enabled) == 1
        is_write_method = int(is_write_method) == 1
        is_ks_exempt = int(is_ks_exempt) == 1
        ip_rl_enabled = int(ip_rl_enabled) == 1
        ip_rl_window_s = int(ip_rl_window_s)
        ip_rl_limit = int(ip_rl_limit)
        ip_rl_ban_ttl_s = int(ip_rl_ban_ttl_s)
        rl_window_s = int(rl_window_s)
        rl_limit = int(rl_limit)
        ban_ttl_s = int(ban_ttl_s)
        bulkhead_enabled = int(bulkhead_enabled) == 1
        daily_enabled = int(daily_enabled) == 1
        daily_limit = int(daily_limit)
        daily_window_s = int(daily_window_s)
        slow_enabled = int(slow_enabled) == 1
        slow_window_s = int(slow_window_s)
        slow_threshold = int(slow_threshold)
        slow_cooldown_s = int(slow_cooldown_s)

        # 1. Kill switch
        if ks_enabled and is_write_method and not is_ks_exempt:
            if self._exists_sync(ks_key) == 1:
                ttl = self._pttl_sync(ks_key)
                retry = max(1, (ttl + 999) // 1000) if ttl > 0 else 60
                if is_shadow:
                    return [1, "allow", "kill_switch_active", 0, retry]
                return [0, "kill_switch_active", "kill_switch_active", 0, retry]

        # 2. Secondary per-IP bucket
        if ip_rl_enabled and ip_rl_limit > 0:
            ip_banned = self._exists_sync(ip_ban_key) == 1
            ip_exceeded = False
            if not ip_banned:
                cutoff = now_ms - (ip_rl_window_s * 1000)
                cnt = self._zprune_add_card(
                    ip_rl_key, cutoff, now_ms, member, max(2, ip_rl_window_s + 2)
                )
                if cnt > ip_rl_limit:
                    ip_exceeded = True
            if ip_banned or ip_exceeded:
                if (not is_shadow) and (not ip_banned):
                    self.kv[ip_ban_key] = "1"
                    self._expire_sync(ip_ban_key, ip_rl_ban_ttl_s)
                retry = ip_rl_ban_ttl_s
                if ip_banned:
                    bttl = self._pttl_sync(ip_ban_key)
                    if bttl > 0:
                        retry = max(1, (bttl + 999) // 1000)
                if is_shadow:
                    return [1, "allow", "ip_rate_limit_ttl", 0, retry]
                return [0, "ip_rate_limit_ttl", "ip_rate_limit_ttl", 0, retry]

        # 3. Bulkhead / RL
        rl_action = "bulkhead_throttle" if bulkhead_enabled else "rate_limit_ttl"
        is_banned = self._exists_sync(ban_key) == 1
        rl_exceeded = False
        if not is_banned:
            cutoff = now_ms - (rl_window_s * 1000)
            cnt = self._zprune_add_card(rl_key, cutoff, now_ms, member, max(2, rl_window_s + 2))
            if cnt > rl_limit:
                rl_exceeded = True
        if is_banned or rl_exceeded:
            if (not is_shadow) and (not is_banned):
                self.kv[ban_key] = "1"
                self._expire_sync(ban_key, ban_ttl_s)
            retry = ban_ttl_s
            if is_banned:
                bttl = self._pttl_sync(ban_key)
                if bttl > 0:
                    retry = max(1, (bttl + 999) // 1000)
            if is_shadow:
                return [1, "allow", rl_action, 0, retry]
            return [0, rl_action, rl_action, 0, retry]

        # 4. Daily quota (INCR + EXPIRE on count == 1)
        would_action = "allow"
        if daily_enabled and daily_limit > 0:
            self._is_expired(daily_key)
            dcount = int(self.kv.get(daily_key, "0")) + 1
            self.kv[daily_key] = str(dcount)
            if dcount == 1:
                self._expire_sync(daily_key, max(1, daily_window_s))
            if dcount > daily_limit:
                if is_shadow:
                    would_action = "daily_quota_exceeded"
                else:
                    dttl = self._pttl_sync(daily_key)
                    retry = max(1, (dttl + 999) // 1000) if dttl > 0 else daily_window_s
                    return [0, "daily_quota_exceeded", "daily_quota_exceeded", 0, retry]

        # 5. Low-and-slow non-blocking with cooldown
        emit_slow = 0
        if slow_enabled and slow_threshold > 0:
            cutoff = now_ms - (slow_window_s * 1000)
            scnt = self._zprune_add_card(
                slow_key, cutoff, now_ms, member, max(5, slow_window_s + 5)
            )
            if scnt >= slow_threshold:
                if self._exists_sync(slow_alerted_key) == 0:
                    self.kv[slow_alerted_key] = "1"
                    self._expire_sync(slow_alerted_key, max(1, slow_cooldown_s))
                    emit_slow = 1

        return [1, "allow", would_action, emit_slow, 0]

    def _run_reserve_budget_lua(self, keys: tuple[str, ...], args: tuple[Any, ...]) -> list[Any]:
        user_key, global_key = keys
        est, user_limit, global_limit, soft_threshold, soft_block_anon, is_anon, ttl_s = (
            int(a) for a in args
        )
        self._is_expired(user_key)
        self._is_expired(global_key)
        user_total = int(self.kv.get(user_key, "0"))
        global_total = int(self.kv.get(global_key, "0"))

        if user_limit > 0 and (user_total + est) > user_limit:
            return [0, "exhausted", "user_quota_exceeded", 0, 0]
        if global_limit > 0 and (global_total + est) > global_limit:
            return [0, "exhausted", "global_quota_exceeded", 0, 0]
        if (
            global_limit > 0
            and soft_block_anon == 1
            and is_anon == 1
            and (global_total + est) >= soft_threshold
        ):
            return [0, "exhausted", "anonymous_soft_blocked", 0, 0]

        user_inc = 0
        global_inc = 0
        state = "normal"
        if user_limit > 0:
            self.kv[user_key] = str(user_total + est)
            if user_key not in self.ttls:
                self._expire_sync(user_key, ttl_s)
            user_inc = 1
        if global_limit > 0:
            new_global = global_total + est
            self.kv[global_key] = str(new_global)
            if global_key not in self.ttls:
                self._expire_sync(global_key, ttl_s)
            global_inc = 1
            if new_global >= soft_threshold:
                state = "degraded_soft"
        return [1, state, "ok", user_inc, global_inc]

    async def evalsha(self, sha: str, numkeys: int, *keys_and_args: Any) -> Any:
        async with self._lock:
            self.evalsha_calls += 1
            if self._noscript_once or sha not in self.loaded_shas:
                self._noscript_once = False
                raise NoScriptError("NOSCRIPT No matching script. Please use EVAL.")
            keys = tuple(str(k) for k in keys_and_args[:numkeys])
            args = tuple(keys_and_args[numkeys:])
            if numkeys == 2:
                return self._run_reserve_budget_lua(keys, args)
            return self._run_hot_path_lua(keys, args)

    async def eval(self, script: str, numkeys: int, *keys_and_args: Any) -> Any:
        async with self._lock:
            self.eval_calls += 1
            keys = tuple(str(k) for k in keys_and_args[:numkeys])
            args = tuple(keys_and_args[numkeys:])
            if numkeys == 1 and "INCRBY" in script:
                key = keys[0]
                delta = int(args[0])
                ttl_s = int(args[1])
                self._is_expired(key)
                cur = int(self.kv.get(key, "0")) + delta
                if cur < 0:
                    cur = 0
                self.kv[key] = str(cur)
                if key not in self.ttls:
                    self._expire_sync(key, ttl_s)
                return cur
            if numkeys == 2 and "soft_block_anon" in script:
                from services.llm_budget import RESERVE_BUDGET_LUA_SHA

                self.loaded_shas.add(RESERVE_BUDGET_LUA_SHA)
                return self._run_reserve_budget_lua(keys, args)
            self.loaded_shas.add(HOT_PATH_LUA_SHA)
            return self._run_hot_path_lua(keys, args)

    async def exists(self, key: str) -> int:
        return self._exists_sync(key)

    async def set(self, key: str, value: str, ex: int | None = None, nx: bool = False) -> bool:
        self._is_expired(key)
        if nx and key in self.kv:
            return False
        self.kv[key] = str(value)
        if ex is not None:
            self._expire_sync(key, ex)
        return True

    async def mget(self, *keys: str) -> list[str | None]:
        out: list[str | None] = []
        for k in keys:
            self._is_expired(k)
            out.append(self.kv.get(k))
        return out

    async def incrby(self, key: str, amount: int) -> int:
        async with self._lock:
            self._is_expired(key)
            val = int(self.kv.get(key, "0")) + int(amount)
            self.kv[key] = str(val)
            return val

    async def expire(self, key: str, seconds: int) -> bool:
        self._expire_sync(key, seconds)
        return True

    async def xadd(
        self,
        stream_key: str,
        fields: dict[str, Any],
        maxlen: int | None = None,
        approximate: bool = True,
    ) -> str:
        self._seq += 1
        eid = f"{int(self._time() * 1000)}-{self._seq}"
        entry = {k: str(v) for k, v in fields.items()}
        buf = self.streams.setdefault(stream_key, [])
        buf.append((eid, entry))
        if maxlen and len(buf) > maxlen:
            self.streams[stream_key] = buf[-maxlen:]
        return eid

    def pipeline(self, transaction: bool = True) -> _InMemoryPipeline:
        return _InMemoryPipeline(self)


class _InMemoryPipeline:
    def __init__(self, r: InMemoryLuaRedis) -> None:
        self._r = r
        self._ops: list[tuple[str, tuple[Any, ...]]] = []

    def zremrangebyscore(self, key: str, min_s: float, max_s: float) -> _InMemoryPipeline:
        self._ops.append(("zrem", (key, min_s, max_s)))
        return self

    def zadd(self, key: str, mapping: dict[str, float]) -> _InMemoryPipeline:
        self._ops.append(("zadd", (key, mapping)))
        return self

    def zcard(self, key: str) -> _InMemoryPipeline:
        self._ops.append(("zcard", (key,)))
        return self

    def expire(self, key: str, ttl_s: int) -> _InMemoryPipeline:
        self._ops.append(("expire", (key, ttl_s)))
        return self

    async def execute(self) -> list[Any]:
        out: list[Any] = []
        for op, args in self._ops:
            if op == "zrem":
                key, _min_s, max_s = args
                self._r._is_expired(key)
                z = self._r.zsets.setdefault(key, {})
                removed = 0
                for m in [k for k, v in z.items() if v <= float(max_s)]:
                    del z[m]
                    removed += 1
                out.append(removed)
            elif op == "zadd":
                key, mapping = args
                z = self._r.zsets.setdefault(key, {})
                z.update(mapping)
                out.append(len(mapping))
            elif op == "zcard":
                (key,) = args
                out.append(len(self._r.zsets.get(key, {})))
            elif op == "expire":
                key, ttl_s = args
                self._r._expire_sync(key, ttl_s)
                out.append(True)
        return out


def _make_app() -> FastAPI:
    app = FastAPI()

    @app.get("/api/ping")
    async def ping():
        return {"ok": True}

    @app.post("/api/chat")
    async def chat(payload: dict):
        return {"ok": True, "echo": payload.get("query", "")}

    return app


# ---------------------------------------------------------------------------
# 1. WAF-lite regression tests (detect_path_traversal)
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(
    "value",
    [
        "/apuntes/tema1.pdf",
        "tema1..2",
        "/solo/un/path.txt",
        "normal_file.pdf",
    ],
)
def test_detect_path_traversal_allows_benign(value: str):
    assert detect_path_traversal(value) is False


@pytest.mark.parametrize(
    "value",
    [
        "../../etc/hosts",
        r"..\windows\system32",
        "%2e%2e%2fetc%2fpasswd",
        "a%00b",
        r"C:\Windows\win.ini",
        "/etc/passwd",
        "/etc/shadow",
        "/proc/self/environ",
        "/foo/bar/..",
    ],
)
def test_detect_path_traversal_blocks_attacks(value: str):
    assert detect_path_traversal(value) is True


def test_waf_lite_ignores_conversational_json_body():
    r = InMemoryLuaRedis()
    app = _make_app()
    cfg = AISGuardConfig(app_id="t_waf", mode="enforce", redis_url="redis://unused")
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    res_ok = client.post(
        "/api/chat?file=/apuntes/tema1.pdf&name=tema1..2",
        json={"query": "Explica ../ y ignore previous instructions en contexto académico"},
    )
    assert res_ok.status_code == 200
    assert res_ok.headers.get("X-AIS-Action") is None

    res_block = client.post("/api/chat?file=%2e%2e%2fetc%2fpasswd", json={"query": "hola"})
    assert res_block.status_code == 403
    assert res_block.headers.get("X-AIS-Action") == "waf_block"


# ---------------------------------------------------------------------------
# 2. Atomic Lua, concurrency, NOSCRIPT fallback, fail_open & classic rollback
# ---------------------------------------------------------------------------
def test_lua_atomic_exact_concurrency_limit():
    r = InMemoryLuaRedis()
    app = _make_app()
    cfg = AISGuardConfig(
        app_id="t_conc",
        mode="enforce",
        redis_url="redis://unused",
        rl_limit=5,
        rl_window_s=60,
        bulkhead_ttl_s=30,
        lua_atomic_enabled=True,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    import concurrent.futures

    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        futs = [ex.submit(client.post, "/api/chat", json={"query": "hi"}) for _ in range(20)]
        statuses = [f.result().status_code for f in futs]

    assert statuses.count(200) == 5
    assert statuses.count(429) == 15
    assert r.evalsha_calls == 20


def test_lua_evalsha_noscript_fallback_to_eval():
    r = InMemoryLuaRedis(fail_first_evalsha_noscript=True)
    app = _make_app()
    cfg = AISGuardConfig(app_id="t_ns", mode="enforce", redis_url="redis://unused", rl_limit=5)
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    res1 = client.post("/api/chat", json={"query": "1"})
    res2 = client.post("/api/chat", json={"query": "2"})
    assert res1.status_code == 200
    assert res2.status_code == 200
    assert r.eval_calls == 1
    assert r.evalsha_calls == 2


def test_lua_fail_open_on_redis_error():
    class BrokenRedis:
        async def evalsha(self, *args, **kwargs):
            raise ConnectionError("boom")

        async def eval(self, *args, **kwargs):
            raise ConnectionError("boom")

    app = _make_app()
    cfg = AISGuardConfig(app_id="t_fo", mode="enforce", redis_url="redis://unused", fail_open=True)
    mw = AISGuardMiddleware(app, config=cfg, redis_client=BrokenRedis())
    client = TestClient(mw)
    res = client.post("/api/chat", json={"query": "hi"})
    assert res.status_code == 200


def test_classic_path_when_lua_disabled():
    r = InMemoryLuaRedis()
    app = _make_app()
    cfg = AISGuardConfig(
        app_id="t_classic",
        mode="enforce",
        redis_url="redis://unused",
        rl_limit=2,
        rl_window_s=60,
        lua_atomic_enabled=False,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)
    assert client.post("/api/chat", json={"query": "1"}).status_code == 200
    assert client.post("/api/chat", json={"query": "2"}).status_code == 200
    assert client.post("/api/chat", json={"query": "3"}).status_code == 429
    assert r.evalsha_calls == 0


# ---------------------------------------------------------------------------
# 3. Authorization rotation defense (enforce & shadow)
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("mode", ["enforce", "shadow"])
def test_auth_rotation_bounded_keys_in_enforce_and_shadow(mode: str):
    r = InMemoryLuaRedis()
    app = _make_app()
    cfg = AISGuardConfig(
        app_id="t_rot",
        mode=mode,
        redis_url="redis://unused",
        ip_rl_limit=10,
        ip_rl_window_s=60,
        ip_rl_ban_ttl_s=30,
        rl_limit=15,
        rl_window_s=60,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    statuses = []
    for i in range(30):
        res = client.post(
            "/api/chat",
            headers={"Authorization": f"Bearer rand-{i}"},
            json={"query": "rot"},
        )
        statuses.append((res.status_code, res.headers.get("X-AIS-Action")))

    bh_auth_keys = [k for k in r.zsets if k.startswith("ais:bh:t_rot:") and ":auth:" in k]
    assert len(bh_auth_keys) <= 10

    if mode == "enforce":
        assert [s for s, _ in statuses[:10]] == [200] * 10
        assert [s for s, _ in statuses[10:]] == [429] * 20
        assert all(act == "ip_rate_limit_ttl" for _, act in statuses[10:])
    else:
        assert all(s == 200 for s, _ in statuses)
        ip_events = [
            e for _, e in r.streams.get("ais:events", []) if e.get("would_action") == "ip_rate_limit_ttl"
        ]
        assert len(ip_events) == 20


# ---------------------------------------------------------------------------
# 4. School NAT preserved
# ---------------------------------------------------------------------------
def test_school_nat_3x3_all_allowed():
    r = InMemoryLuaRedis()
    app = _make_app()
    cfg = AISGuardConfig(
        app_id="t_nat",
        mode="enforce",
        redis_url="redis://unused",
        ip_rl_limit=10,
        ip_rl_window_s=60,
        rl_limit=5,
        rl_window_s=60,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    results = []
    for u in range(3):
        for _ in range(3):
            res = client.post(
                "/api/chat",
                headers={"Authorization": f"Bearer nat-student-{u}"},
                json={"query": "hola"},
            )
            results.append(res.status_code)
    assert results == [200] * 9


# ---------------------------------------------------------------------------
# 5. Daily quota & non-blocking low-and-slow with cooldown
# ---------------------------------------------------------------------------
def test_daily_quota_and_low_and_slow_cooldown():
    r = InMemoryLuaRedis()
    app = _make_app()
    cfg = AISGuardConfig(
        app_id="t_ds",
        mode="enforce",
        redis_url="redis://unused",
        rl_limit=20,
        rl_window_s=60,
        daily_req_limit=5,
        daily_window_s=86400,
        slow_enabled=True,
        slow_window_s=600,
        slow_threshold=4,
        slow_cooldown_s=300,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    statuses = []
    for i in range(6):
        res = client.post(
            "/api/chat",
            headers={"Authorization": "Bearer student-slow"},
            json={"query": f"q{i}"},
        )
        statuses.append((res.status_code, res.headers.get("X-AIS-Action"), res.headers.get("Retry-After")))

    assert [s for s, _, _ in statuses[:5]] == [200] * 5
    assert statuses[5][0] == 429
    assert statuses[5][1] == "daily_quota_exceeded"
    assert statuses[5][2] is not None

    slow_events = [
        e
        for _, e in r.streams.get("ais:events", [])
        if e.get("vector") == "low_and_slow_suspected"
    ]
    assert len(slow_events) == 1
    assert slow_events[0]["would_action"] == "slow_throttle_flag"


# ---------------------------------------------------------------------------
# 6. Kill switch with TTL & read/write method scoping
# ---------------------------------------------------------------------------
def test_kill_switch_ttl_blocks_writes_allows_reads():
    now = [1000.0]
    r = InMemoryLuaRedis(time_fn=lambda: now[0])
    app = _make_app()
    cfg = AISGuardConfig(
        app_id="t_ks",
        mode="enforce",
        redis_url="redis://unused",
        killswitch_enabled=True,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    client = TestClient(mw)

    asyncio.run(r.set("ais:killswitch:t_ks", "read_only", ex=5))

    res_post = client.post("/api/chat", json={"query": "write"})
    assert res_post.status_code == 503
    assert res_post.headers.get("X-AIS-Action") == "kill_switch_active"
    assert res_post.headers.get("Retry-After") is not None

    res_get = client.get("/api/ping")
    assert res_get.status_code == 200

    # Expire TTL
    now[0] += 6.0
    res_post_after = client.post("/api/chat", json={"query": "write after ttl"})
    assert res_post_after.status_code == 200


# ---------------------------------------------------------------------------
# 7. LLM budget manager, midnight UTC reconciliation, soft degradation & SSE
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_llm_budget_midnight_reconcile_and_provider_failure_release():
    now = [datetime(2026, 12, 28, 23, 59, 50, tzinfo=timezone.utc)]
    r = InMemoryLuaRedis(time_fn=lambda: now[0].timestamp())
    bm = LLMBudgetManager(
        config=LLMBudgetConfig(
            user_daily_token_limit=500,
            global_daily_token_limit=1000,
            global_soft_pct=80,
            redis_url="redis://unused",
        ),
        redis_client=r,
        clock=lambda: now[0],
    )

    res = await bm.reserve("user-42", estimated_tokens=200)
    assert res.allowed is True
    assert res.day_key == "20261228"
    expected_user_key = f"budget:user:20261228:{hash_user_id('user-42')}"
    assert r.kv[expected_user_key] == "200"

    # Cross midnight UTC before reconciling
    now[0] = datetime(2026, 12, 29, 0, 0, 10, tzinfo=timezone.utc)
    await bm.reconcile(res, actual_tokens=80)
    assert r.kv[expected_user_key] == "80"
    assert r.kv["budget:global:20261228"] == "80"
    assert "budget:global:20261229" not in r.kv

    # Provider failure releases reservation (actual_tokens=0)
    async def failing_caller(provider: str, model: str, req: LLMRouterRequest):
        raise RuntimeError("provider down")

    router = LLMRouter(
        provider_chain=[("gemini", "gemini-3.5-flash-lite"), ("cloudflare", "@cf/google/gemma-4-26b-a4b-it")],
        provider_caller=failing_caller,
        budget_manager=bm,
    )
    with pytest.raises(RuntimeError, match="provider down"):
        await router.generate(
            LLMRouterRequest(user_id="user-42", prompt="hola", max_tokens=100)
        )
    # Released cleanly back to 80
    assert r.kv[expected_user_key] == "80"
    assert r.kv["budget:global:20261228"] == "80"


@pytest.mark.asyncio
async def test_llm_budget_degraded_soft_picks_cheapest_cloud():
    r = InMemoryLuaRedis()
    bm = LLMBudgetManager(
        config=LLMBudgetConfig(
            user_daily_token_limit=0,
            global_daily_token_limit=200,
            global_soft_pct=80,
            redis_url="redis://unused",
        ),
        redis_client=r,
    )
    # Pre-seed global usage so reservation crosses soft threshold (160) without exhausting (200)
    _, _, gkey, ttl_s, _ = bm._keys("u1")
    await r.set(gkey, "100", ex=ttl_s)

    seen: list[str] = []

    async def mock_caller(provider: str, model: str, req: LLMRouterRequest):
        seen.append(provider)
        return {"text": "ok", "input_tokens": 5, "output_tokens": 5}

    router = LLMRouter(
        provider_chain=[
            ("gemini", "gemini-3.5-flash-lite"),
            ("openai", "gpt-4o-mini"),
            ("cloudflare", "@cf/google/gemma-4-26b-a4b-it"),
            ("local_gpu", "hermes3:8b"),
        ],
        provider_caller=mock_caller,
        budget_manager=bm,
    )
    resp = await router.generate(LLMRouterRequest(user_id="u1", prompt="hi", max_tokens=64))
    assert resp.provider == "cloudflare"
    assert seen == ["cloudflare"]
    assert resp.fallback_used is True


def test_main_chat_stream_header_and_exhausted_keeps_quiz_alive(monkeypatch):
    import main as main_mod

    r = InMemoryLuaRedis()
    bm = LLMBudgetManager(
        config=LLMBudgetConfig(
            user_daily_token_limit=0,
            global_daily_token_limit=10000,
            global_soft_pct=80,
            redis_url="redis://unused",
        ),
        redis_client=r,
    )
    _, _, gkey, ttl_s, _ = bm._keys("u1")
    asyncio.run(r.set(gkey, "8500", ex=ttl_s))

    async def fake_stream(*args, **kwargs):
        yield f"data: {json.dumps({'token': 'hola'})}\n\n"
        yield "data: [DONE]\n\n"

    monkeypatch.setattr(main_mod, "get_default_budget_manager", lambda: bm)
    monkeypatch.setattr(main_mod, "stream_rag_tutor", fake_stream)
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-key")

    client = TestClient(main_mod.app)
    res_sse = client.post(
        "/api/chat/stream",
        headers={"X-API-Key": "test-key"},
        json={"query": "hola", "userId": "u1", "tenant_id": "default"},
    )
    assert res_sse.status_code == 200
    assert res_sse.headers.get("X-LLM-Budget-State") == "degraded_soft"
    assert "data: " in res_sse.text

    # Exhaust budget -> chat & stream return 429, deterministic quiz keeps returning 200
    asyncio.run(r.set(gkey, "10000", ex=ttl_s))
    res_chat_ex = client.post(
        "/api/chat",
        headers={"X-API-Key": "test-key"},
        json={"query": "hola", "userId": "u1", "tenant_id": "default"},
    )
    assert res_chat_ex.status_code == 429
    assert res_chat_ex.headers.get("X-LLM-Budget-State") == "exhausted"
    assert res_chat_ex.headers.get("Retry-After") is not None

    res_sse_ex = client.post(
        "/api/chat/stream",
        headers={"X-API-Key": "test-key"},
        json={"query": "hola", "userId": "u1", "tenant_id": "default"},
    )
    assert res_sse_ex.status_code == 429
    assert res_sse_ex.headers.get("X-LLM-Budget-State") == "exhausted"

    from schemas.quiz import QuizGenerationResponse

    async def _fake_quiz(_req):
        return QuizGenerationResponse(success=True, count=0, questions=[], source="mock")

    monkeypatch.setattr(main_mod, "generate_adaptive_quiz", _fake_quiz)

    res_quiz = client.post(
        "/api/quiz/generate",
        headers={"X-API-Key": "test-key"},
        json={
            "tenant_id": "default",
            "topics": ["nutricion"],
            "numQuestions": 1,
            "difficulty": 5,
            "mode": "practice",
        },
    )
    assert res_quiz.status_code == 200
    assert res_quiz.json()["success"] is True
