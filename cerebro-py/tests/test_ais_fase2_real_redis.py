r"""Real Redis 7 integration tests for AIS Fase 2 Lua scripts (ais_guard + llm_budget).

Skipped automatically unless REAL_REDIS_URL is set (e.g. local Docker redis:7-alpine):
    docker run --rm -d --name ais-redis-test -p 127.0.0.1:6399:6379 redis:7-alpine
    $env:REAL_REDIS_URL="redis://127.0.0.1:6399/0"
    .\.venv\Scripts\pytest.exe -v tests/test_ais_fase2_real_redis.py
    docker stop ais-redis-test
"""

from __future__ import annotations

import asyncio
import os
import time
import uuid
from datetime import datetime, timezone

import httpx
import pytest
import pytest_asyncio
import redis.asyncio as aioredis
from fastapi import FastAPI

from ais_guard import AISGuardConfig, AISGuardMiddleware
from ais_guard.lua import eval_hot_path_lua
from services.llm_budget import LLMBudgetConfig, LLMBudgetManager, hash_user_id

REAL_REDIS_URL = os.getenv("REAL_REDIS_URL", "").strip()
TEST_APP_PREFIX = "test_real_lua"

pytestmark = pytest.mark.skipif(
    not REAL_REDIS_URL,
    reason="REAL_REDIS_URL no está definida; omitiendo pruebas contra Redis 7 real.",
)


async def _cleanup_prefix(r: aioredis.Redis, app_id: str) -> None:
    patterns = (
        f"ais:killswitch:{app_id}*",
        f"ais:iprl:{app_id}*",
        f"ais:iprl:ban:{app_id}*",
        f"ais:bh:{app_id}*",
        f"ais:bh:ban:{app_id}*",
        f"ais:rl:{app_id}*",
        f"ais:rl:ban:{app_id}*",
        f"ais:daily:{app_id}*",
        f"ais:slow:{app_id}*",
        f"ais:slow:alerted:{app_id}*",
        f"ais:enum404:{app_id}*",
        f"ais:events:{app_id}*",
        f"budget:user:*",
        f"budget:global:*",
    )
    for pat in patterns:
        keys = await r.keys(pat)
        if keys:
            await r.delete(*keys)


@pytest_asyncio.fixture
async def real_redis():
    r = aioredis.from_url(REAL_REDIS_URL, decode_responses=True)
    app_id = f"{TEST_APP_PREFIX}_{uuid.uuid4().hex[:8]}"
    await _cleanup_prefix(r, app_id)
    try:
        yield r, app_id
    finally:
        await _cleanup_prefix(r, app_id)
        await r.aclose()


def _make_app() -> FastAPI:
    app = FastAPI()

    @app.get("/api/ping")
    async def ping():
        return {"ok": True}

    @app.post("/api/chat")
    async def chat(payload: dict):
        return {"ok": True, "echo": payload.get("query", "")}

    return app


@pytest.mark.asyncio
async def test_lua_script_flush_noscript_recovery(real_redis):
    r, app_id = real_redis
    await r.script_flush()

    keys = (
        f"ais:killswitch:{app_id}",
        f"ais:iprl:{app_id}:127.0.0.1",
        f"ais:iprl:ban:{app_id}:127.0.0.1",
        f"ais:bh:{app_id}:/api/chat:ip:127.0.0.1",
        f"ais:bh:ban:{app_id}:/api/chat:ip:127.0.0.1",
        f"ais:daily:{app_id}:ip:127.0.0.1",
        f"ais:slow:{app_id}:ip:127.0.0.1",
        f"ais:slow:alerted:{app_id}:ip:127.0.0.1",
    )
    args = (
        int(time.time() * 1000),
        uuid.uuid4().hex[:12],
        0,  # is_shadow
        1,  # ks_enabled
        1,  # is_write_method
        0,  # is_ks_exempt
        0,  # ip_rl_enabled
        60,
        0,
        30,
        60,
        10,
        30,
        1,  # bulkhead_enabled
        0,  # daily_enabled
        0,
        86400,
        0,  # slow_enabled
        600,
        100,
        300,
    )
    # First call after SCRIPT FLUSH triggers NoScriptError on EVALSHA and recovers via EVAL
    res1 = await eval_hot_path_lua(r, keys, args)
    assert res1 == (1, "allow", "allow", 0, 0)

    # Second call uses cached SHA directly
    args2 = (int(time.time() * 1000), uuid.uuid4().hex[:12], *args[2:])
    res2 = await eval_hot_path_lua(r, keys, args2)
    assert res2 == (1, "allow", "allow", 0, 0)


@pytest.mark.asyncio
async def test_kill_switch_methods_and_real_ttl_expiry(real_redis):
    r, app_id = real_redis
    app = _make_app()
    cfg = AISGuardConfig(
        app_id=app_id,
        mode="enforce",
        redis_url=REAL_REDIS_URL,
        redis_timeout_ms=500,
        killswitch_enabled=True,
        events_stream_key=f"ais:events:{app_id}",
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    await r.set(f"ais:killswitch:{app_id}", "read_only", ex=2)

    transport = httpx.ASGITransport(app=mw)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        res_post = await client.post("/api/chat", json={"query": "blocked"})
        assert res_post.status_code == 503
        assert res_post.headers.get("X-AIS-Action") == "kill_switch_active"
        assert res_post.headers.get("Retry-After") is not None

        res_get = await client.get("/api/ping")
        assert res_get.status_code == 200

        await asyncio.sleep(2.3)

        res_after = await client.post("/api/chat", json={"query": "allowed"})
        assert res_after.status_code == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["enforce", "shadow"])
async def test_auth_rotation_bounded_keys_real_redis(real_redis, mode: str):
    r, app_id = real_redis
    app = _make_app()
    cfg = AISGuardConfig(
        app_id=app_id,
        mode=mode,
        redis_url=REAL_REDIS_URL,
        redis_timeout_ms=500,
        ip_rl_limit=10,
        ip_rl_window_s=60,
        ip_rl_ban_ttl_s=30,
        rl_limit=15,
        rl_window_s=60,
        events_stream_key=f"ais:events:{app_id}",
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    transport = httpx.ASGITransport(app=mw)

    statuses = []
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        for i in range(25):
            res = await client.post(
                "/api/chat",
                headers={"Authorization": f"Bearer rand-{i}"},
                json={"query": "rot"},
            )
            statuses.append((res.status_code, res.headers.get("X-AIS-Action")))

    bh_keys = await r.keys(f"ais:bh:{app_id}:*:auth:*")
    assert len(bh_keys) <= 10

    if mode == "enforce":
        assert [s for s, _ in statuses[:10]] == [200] * 10
        assert [s for s, _ in statuses[10:]] == [429] * 15
        assert all(a == "ip_rate_limit_ttl" for _, a in statuses[10:])
    else:
        assert all(s == 200 for s, _ in statuses)


@pytest.mark.asyncio
async def test_nat_escolar_3x3_and_exact_concurrency_real_redis(real_redis):
    r, app_id = real_redis
    app = _make_app()

    # NAT escolar 3x3=9
    cfg_nat = AISGuardConfig(
        app_id=app_id,
        mode="enforce",
        redis_url=REAL_REDIS_URL,
        redis_timeout_ms=500,
        ip_rl_limit=10,
        ip_rl_window_s=60,
        rl_limit=5,
        rl_window_s=60,
        events_stream_key=f"ais:events:{app_id}",
    )
    mw_nat = AISGuardMiddleware(app, config=cfg_nat, redis_client=r)
    transport_nat = httpx.ASGITransport(app=mw_nat)
    async with httpx.AsyncClient(transport=transport_nat, base_url="http://test") as client:
        res_nat = []
        for u in range(3):
            for _ in range(3):
                resp = await client.post(
                    "/api/chat",
                    headers={"Authorization": f"Bearer nat-student-{u}"},
                    json={"query": "nat"},
                )
                res_nat.append(resp.status_code)
    assert res_nat == [200] * 9

    # 25 concurrent coroutines with AIS_RL_LIMIT=10 -> exactly 10 allowed, 15 blocked
    conc_app_id = f"{app_id}_conc"
    try:
        cfg_conc = AISGuardConfig(
            app_id=conc_app_id,
            mode="enforce",
            redis_url=REAL_REDIS_URL,
            redis_timeout_ms=500,
            rl_limit=10,
            rl_window_s=60,
            bulkhead_ttl_s=30,
            events_stream_key=f"ais:events:{conc_app_id}",
        )
        mw_conc = AISGuardMiddleware(app, config=cfg_conc, redis_client=r)
        transport_conc = httpx.ASGITransport(app=mw_conc)
        async with httpx.AsyncClient(transport=transport_conc, base_url="http://test") as client:
            responses = await asyncio.gather(
                *[client.post("/api/chat", json={"query": "c"}) for _ in range(25)]
            )
        codes = [resp.status_code for resp in responses]
        assert codes.count(200) == 10
        assert codes.count(429) == 15
    finally:
        await _cleanup_prefix(r, conc_app_id)


@pytest.mark.asyncio
async def test_daily_quota_string_ttl_and_low_and_slow_cooldown(real_redis):
    r, app_id = real_redis
    app = _make_app()
    stream_key = f"ais:events:{app_id}"
    cfg = AISGuardConfig(
        app_id=app_id,
        mode="enforce",
        redis_url=REAL_REDIS_URL,
        redis_timeout_ms=500,
        rl_limit=20,
        rl_window_s=60,
        daily_req_limit=5,
        daily_window_s=86400,
        slow_enabled=True,
        slow_window_s=600,
        slow_threshold=4,
        slow_cooldown_s=300,
        events_stream_key=stream_key,
    )
    mw = AISGuardMiddleware(app, config=cfg, redis_client=r)
    transport = httpx.ASGITransport(app=mw)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        codes = []
        for i in range(6):
            resp = await client.post(
                "/api/chat",
                headers={"Authorization": "Bearer slow-user"},
                json={"query": f"s{i}"},
            )
            codes.append((resp.status_code, resp.headers.get("X-AIS-Action")))

    assert [c for c, _ in codes[:5]] == [200] * 5
    assert codes[5] == (429, "daily_quota_exceeded")

    daily_keys = await r.keys(f"ais:daily:{app_id}:*")
    assert len(daily_keys) == 1
    assert await r.type(daily_keys[0]) == "string"
    assert await r.ttl(daily_keys[0]) > 0

    events = await r.xrange(stream_key)
    slow_events = [e for _, e in events if e.get("vector") == "low_and_slow_suspected"]
    assert len(slow_events) == 1
    assert slow_events[0].get("would_action") == "slow_throttle_flag"


@pytest.mark.asyncio
async def test_llm_budget_real_redis_floor_and_states(real_redis):
    r, _app_id = real_redis
    fixed_now = datetime(2026, 12, 28, 12, 0, 0, tzinfo=timezone.utc)
    bm = LLMBudgetManager(
        config=LLMBudgetConfig(
            user_daily_token_limit=500,
            global_daily_token_limit=100,
            global_soft_pct=80,
            redis_url=REAL_REDIS_URL,
        ),
        redis_client=r,
        clock=lambda: fixed_now,
    )

    user_id = f"real-u-{uuid.uuid4().hex[:6]}"
    user_key = f"budget:user:20261228:{hash_user_id(user_id)}"
    global_key = "budget:global:20261228"

    res = await bm.reserve(user_id, estimated_tokens=80)
    assert res.allowed is True
    assert res.state == "degraded_soft"
    assert int(await r.get(user_key)) == 80
    assert int(await r.get(global_key)) == 80

    # Negative delta when actual < reserved
    await bm.reconcile(res, actual_tokens=30)
    assert int(await r.get(user_key)) == 30
    assert int(await r.get(global_key)) == 30

    # Floor at 0 when adjustment exceeds accumulated value
    fake_over_res = res.__class__(
        allowed=True,
        state="normal",
        reserved_tokens=1000,
        day_key=res.day_key,
        user_key=res.user_key,
        global_key=res.global_key,
        ttl_s=res.ttl_s,
        user_incremented=True,
        global_incremented=True,
    )
    await bm.reconcile(fake_over_res, actual_tokens=0)
    assert int(await r.get(user_key)) == 0
    assert int(await r.get(global_key)) == 0

    # Exhausted state check
    await r.set(global_key, "100", ex=3600)
    state, retry_after = await bm.check_state(user_id)
    assert state == "exhausted"
    assert retry_after > 0
