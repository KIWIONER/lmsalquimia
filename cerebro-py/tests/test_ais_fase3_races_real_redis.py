"""Real Redis 7 integration tests for Phase 3 concurrency, Lua atomicity, and SSE cancellation.

Runs only when REAL_REDIS_URL is set, e.g.:
  docker run -d --name ais-redis-test -p 127.0.0.1:6379:6379 redis:7-alpine
  REAL_REDIS_URL=redis://127.0.0.1:6379/0 pytest cerebro-py/tests/test_ais_fase3_races_real_redis.py -v
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from pathlib import Path

import pytest
import pytest_asyncio

REAL_REDIS_URL = os.getenv("REAL_REDIS_URL", "").strip()
pytestmark = pytest.mark.skipif(not REAL_REDIS_URL, reason="REAL_REDIS_URL not configured")

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import redis.asyncio as aioredis

from ais_guard import AISGuardConfig, AISGuardMiddleware
from schemas.llm import LLMRouterRequest
from services.llm_budget import LLMBudgetConfig, LLMBudgetManager, hash_user_id
from services.llm_router import LLMRouter
from services.observability import LangfuseObserver


@pytest_asyncio.fixture
async def rclient():
    client = aioredis.from_url(REAL_REDIS_URL, decode_responses=True)
    await client.flushdb()
    try:
        yield client
    finally:
        await client.flushdb()
        await client.aclose()


@pytest.mark.asyncio
async def test_reserve_budget_lua_handles_script_flush_noscript(rclient):
    cfg = LLMBudgetConfig(
        user_daily_token_limit=100,
        global_daily_token_limit=200,
        global_soft_pct=80,
        fail_open=False,
    )
    mgr = LLMBudgetManager(config=cfg, redis_client=rclient)

    await rclient.script_flush()
    res = await mgr.reserve("user_A", 50)
    assert res.allowed is True
    assert res.state == "normal"
    assert await rclient.ttl(res.user_key) > 0
    assert await rclient.ttl(res.global_key) > 0


@pytest.mark.asyncio
async def test_concurrent_reserves_never_exceed_user_or_global_limits(rclient):
    cfg = LLMBudgetConfig(
        user_daily_token_limit=100,
        global_daily_token_limit=250,
        global_soft_pct=80,
        soft_block_anonymous=True,
        fail_open=False,
    )
    mgr = LLMBudgetManager(config=cfg, redis_client=rclient)

    # 30 concurrent requests of 20 tokens for the same user -> max 5 allowed (100 tokens)
    user_results = await asyncio.gather(*[mgr.reserve("user_A", 20) for _ in range(30)])
    allowed_user = [r for r in user_results if r.allowed]
    assert len(allowed_user) == 5

    user_key = allowed_user[0].user_key
    global_key = allowed_user[0].global_key
    assert int(await rclient.get(user_key)) == 100
    assert int(await rclient.get(global_key)) == 100
    assert await rclient.ttl(user_key) > 0
    assert await rclient.ttl(global_key) > 0

    # Remaining global capacity = 150 tokens; soft threshold = 200 (80%).
    # Send 20 concurrent anonymous requests of 20 tokens: should block anonymous at >= 200!
    anon_results = await asyncio.gather(*[mgr.reserve("anonymous", 20) for _ in range(20)])
    allowed_anon = [r for r in anon_results if r.allowed]
    assert len(allowed_anon) == 4  # 100 + 80 = 180 < 200; 5th would hit 200 >= 200
    assert int(await rclient.get(global_key)) == 180

    # Authenticated user_B can still consume up to 250 global limit (3 * 20 = 60 -> 240 <= 250)
    b_results = await asyncio.gather(*[mgr.reserve("user_B", 20) for _ in range(20)])
    allowed_b = [r for r in b_results if r.allowed]
    assert len(allowed_b) == 3
    assert int(await rclient.get(global_key)) == 240
    assert await rclient.ttl(f"budget:user:{allowed_b[0].day_key}:{hash_user_id('user_B')}") > 0


@pytest.mark.asyncio
async def test_sse_cancellation_releases_budget_reservation_with_shield(rclient):
    cfg = LLMBudgetConfig(
        user_daily_token_limit=1000,
        global_daily_token_limit=1000,
        fail_open=False,
    )
    mgr = LLMBudgetManager(config=cfg, redis_client=rclient)

    started = asyncio.Event()

    async def _slow_provider(provider: str, model: str, req: LLMRouterRequest):
        started.set()
        await asyncio.sleep(5)
        return {"text": "never", "input_tokens": 10, "output_tokens": 10}

    router = LLMRouter(
        primary_provider="gemini",
        primary_model="gemini-3.5-flash-lite",
        fallback_provider="gemini",
        fallback_model="gemini-3.5-flash-lite",
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=_slow_provider,
        budget_manager=mgr,
    )

    req = LLMRouterRequest(
        prompt="Explica la glucolisis",
        user_id="user_cancel_test",
        session_id="sess-1",
        trace_id=f"cancel-{uuid.uuid4().hex[:8]}",
        max_tokens=200,
    )

    task = asyncio.create_task(router.generate(req))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    # Shielded reconcile(actual_tokens=0) must have released the reserved tokens
    day_key, user_key, global_key, _, _ = mgr._keys("user_cancel_test")
    _ = day_key
    assert int(await rclient.get(user_key) or 0) == 0
    assert int(await rclient.get(global_key) or 0) == 0


@pytest.mark.asyncio
async def test_concurrent_record_404_exact_threshold(rclient):
    cfg = AISGuardConfig(
        app_id="test_f3_404_race",
        mode="enforce",
        enum_404_threshold=3,
        enum_window_s=60,
    )
    mw = AISGuardMiddleware(app=None, config=cfg, redis_client=rclient)
    key = "ais:enum404:test_f3_404_race:ip:1.2.3.4"
    counts = await asyncio.gather(*[mw._record_404(rclient, key=key, window_s=60) for _ in range(10)])
    assert sorted(counts) == list(range(1, 11))
    assert await rclient.ttl(key) > 0
