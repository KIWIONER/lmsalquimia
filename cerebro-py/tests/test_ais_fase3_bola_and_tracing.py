"""Phase 3 tests: M2M boundary, trace_id propagation, PII hashing, and payload redaction."""

from __future__ import annotations

import hashlib
import logging
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ais_guard import AISGuardConfig, AISGuardMiddleware
from ais_guard.detectors import sanitize_edge_request_id, sanitize_trace_id, scrub_payload
from services.observability import LangfuseObserver, hash_telemetry_id, normalize_langfuse_trace_id


class _FakePipeline:
    def __init__(self, redis: "_FakeRedis") -> None:
        self._redis = redis
        self.transaction_flags: list[bool] = []
        self._ops: list[tuple[str, tuple]] = []

    def zremrangebyscore(self, *args):
        self._ops.append(("zrem", args))
        return self

    def zadd(self, *args):
        self._ops.append(("zadd", args))
        return self

    def zcard(self, *args):
        self._ops.append(("zcard", args))
        return self

    def expire(self, *args):
        self._ops.append(("expire", args))
        return self

    async def execute(self):
        return [0, 1, self._redis._inc_404(), True]


class _FakeRedis:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []
        self.enum_count = 0
        self.pipeline_transactions: list[bool] = []

    def _inc_404(self) -> int:
        self.enum_count += 1
        return self.enum_count

    async def evalsha(self, sha, numkeys, *args):
        return [1, "allow", "allow", 0, 0]

    async def eval(self, script, numkeys, *args):
        return [1, "allow", "allow", 0, 0]

    async def xadd(self, stream, fields, maxlen=None, approximate=True):
        self.events.append((stream, dict(fields)))
        return f"1-{len(self.events)}"

    def pipeline(self, transaction: bool = True):
        self.pipeline_transactions.append(transaction)
        return _FakePipeline(self)


def test_scrub_payload_redacts_secrets_and_collapses_newlines():
    raw = (
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret\r\n"
        "x-api-key: super-secret-key&api_key=k123&apikey=k456&token=tok789&secret=s000"
    )
    cleaned = scrub_payload(raw, max_len=512)
    assert "\r" not in cleaned
    assert "\n" not in cleaned
    assert "eyJhbGciOiJIUzI1NiJ9" not in cleaned
    assert "super-secret-key" not in cleaned
    assert "k123" not in cleaned
    assert "k456" not in cleaned
    assert "tok789" not in cleaned
    assert "s000" not in cleaned
    assert "Bearer [REDACTED]" in cleaned
    assert "[REDACTED]" in cleaned


def test_sanitize_trace_id_and_edge_id_block_log_injection():
    tid, sanitized = sanitize_trace_id("abc-123\r\nINJECTED")
    assert sanitized is True
    assert "\r" not in tid and "\n" not in tid
    assert len(tid) == 36  # fresh UUID4

    long_tid, sanitized_long = sanitize_trace_id("a" * 65)
    assert sanitized_long is True
    assert len(long_tid) == 36

    valid_tid, sanitized_ok = sanitize_trace_id("trace_fase3-001")
    assert sanitized_ok is False
    assert valid_tid == "trace_fase3-001"

    assert sanitize_edge_request_id("cdg1::iad1::12345-abc") == "cdg1::iad1::12345-abc"
    assert sanitize_edge_request_id("bad\r\nheader") == ""


def test_ais_guard_propagates_trace_id_edge_id_deploy_sha_and_hashes_ip():
    fake_redis = _FakeRedis()
    app = FastAPI()
    cfg = AISGuardConfig(
        app_id="test_f3",
        mode="enforce",
        lua_atomic_enabled=True,
        deploy_sha="sha-fase3-abc",
        edge_request_id_header="x-edge-req-id",
        hash_ip_in_events=True,
        fail_open=True,
    )
    app.add_middleware(AISGuardMiddleware, config=cfg, redis_client=fake_redis)

    @app.get("/api/ping")
    async def ping():
        return {"ok": True}

    @app.get("/api/missing")
    async def missing():
        from fastapi import HTTPException

        raise HTTPException(status_code=404, detail="nope")

    client = TestClient(app)

    # 1. Normal 200 with X-Correlation-Id fallback
    res = client.get("/api/ping", headers={"X-Correlation-Id": "corr_f3-001"})
    assert res.status_code == 200
    assert res.headers.get("X-Trace-Id") == "corr_f3-001"

    # 2. WAF 403 preserves X-Trace-Id and writes hashed IP + deploy_sha + edge_request_id
    res_waf = client.get(
        "/api/ping?file=../../etc/hosts",
        headers={
            "X-Trace-Id": "waf_trace-99",
            "x-edge-req-id": "edge::poP1::999",
        },
    )
    assert res_waf.status_code == 403
    assert res_waf.headers.get("X-Trace-Id") == "waf_trace-99"
    assert fake_redis.events
    _, event = fake_redis.events[-1]
    assert event["trace_id"] == "waf_trace-99"
    assert event["deploy_sha"] == "sha-fase3-abc"
    assert event["edge_request_id"] == "edge::poP1::999"
    assert event["effective_ip"].startswith("ip:")
    assert event["user_id"].startswith("ip:")

    # 3. 404 uses pipeline(transaction=True)
    client.get("/api/missing", headers={"X-Trace-Id": "enum_404_1"})
    assert fake_redis.pipeline_transactions
    assert all(flag is True for flag in fake_redis.pipeline_transactions)


def test_ais_guard_fail_closed_response_includes_trace_id():
    class _BrokenRedis:
        async def evalsha(self, *args, **kwargs):
            raise RuntimeError("boom")

        async def eval(self, *args, **kwargs):
            raise RuntimeError("boom")

    app = FastAPI()
    cfg = AISGuardConfig(
        app_id="test_f3_fc",
        mode="enforce",
        lua_atomic_enabled=True,
        fail_open=False,
    )
    app.add_middleware(AISGuardMiddleware, config=cfg, redis_client=_BrokenRedis())

    @app.get("/api/ping")
    async def ping():
        return {"ok": True}

    client = TestClient(app)
    res = client.get("/api/ping", headers={"X-Trace-Id": "fc_trace-503"})
    assert res.status_code == 503
    assert res.headers.get("X-Trace-Id") == "fc_trace-503"
    assert res.headers.get("X-AIS-Action") == "fail_closed"


def test_langfuse_observer_normalizes_trace_id_and_hashes_user_and_session():
    observer = LangfuseObserver(public_key="", secret_key="")
    # Arbitrary AIS trace id -> deterministic 32-hex + ais_trace_id preserved
    lf_id_a = observer.record_trace(
        {
            "trace_id": "ais_fase3-custom-trace",
            "user_id": "user_A_secret_uuid",
            "session_id": "default",
            "feature": "tutor_chat",
        }
    )
    lf_id_b = observer.record_trace(
        {
            "trace_id": "ais_fase3-custom-trace",
            "user_id": "user_B_secret_uuid",
            "session_id": "default",
            "feature": "tutor_chat",
        }
    )
    expected_lf = hashlib.sha256(b"ais_fase3-custom-trace").hexdigest()[:32]
    assert lf_id_a == expected_lf
    assert lf_id_b == expected_lf

    trace_a, trace_b = observer.traces[-2], observer.traces[-1]
    assert trace_a["ais_trace_id"] == "ais_fase3-custom-trace"
    assert trace_a["user_id"] == hash_telemetry_id("user_A_secret_uuid")
    assert "user_A_secret_uuid" not in trace_a["user_id"]
    # Two users sharing session_id="default" must get distinct hashed session IDs
    assert trace_a["session_id"] != trace_b["session_id"]

    # Valid UUID passes through unchanged
    sample_uuid = "11111111-2222-4333-8444-555555555555"
    norm, orig = normalize_langfuse_trace_id(sample_uuid)
    assert norm == sample_uuid
    assert orig == sample_uuid


def test_m2m_boundary_rejects_missing_or_invalid_api_key(monkeypatch):
    import main as main_mod

    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "expected-m2m-secret")
    client = TestClient(main_mod.app)

    res_no_key = client.post(
        "/api/chat",
        json={"query": "hola", "userId": "user_A"},
        headers={"X-Trace-Id": "m2m_401_missing"},
    )
    assert res_no_key.status_code == 401
    assert res_no_key.headers.get("X-Trace-Id") == "m2m_401_missing"

    res_bad_key = client.post(
        "/api/vector/set-estado",
        json={"documento_id": "doc-user-a", "estado": "borrador"},
        headers={"X-API-Key": "wrong-key", "X-Trace-Id": "m2m_401_invalid"},
    )
    assert res_bad_key.status_code == 401
    assert res_bad_key.headers.get("X-Trace-Id") == "m2m_401_invalid"


@pytest.mark.asyncio
async def test_chat_service_hashes_user_and_session_in_exception_logs(caplog):
    from services import chat_service

    class _BoomRouter:
        async def generate(self, req, pre_reservation=None):
            raise RuntimeError("synthetic llm outage")

    fake_repo = MagicMock()
    fake_repo.hybrid_search.return_value = [
        {"tenant_id": "default", "estado": "publicado", "contenido_markdown": "Contenido de prueba"}
    ]

    with (
        patch.object(chat_service, "GEMINI_API_KEY", "fake-key"),
        patch.object(chat_service, "default_observer") as mock_obs,
        caplog.at_level(logging.ERROR, logger="cerebro-py.chat_service"),
    ):
        chunks = [
            chunk
            async for chunk in chat_service.stream_rag_tutor(
                "Que es ATP?",
                session_id="sensible-session-42",
                user_id="sensible-user-99",
                vector_repo=fake_repo,
                router=_BoomRouter(),
                trace_id="trace_log_privacy_1",
                tenant_id="default",
            )
        ]

    assert chunks
    log_text = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "sensible-user-99" not in log_text
    assert "sensible-session-42" not in log_text
    assert "trace_log_privacy_1" in log_text
    mock_obs.record_trace.assert_called_once()
    emitted = mock_obs.record_trace.call_args.args[0]
    assert emitted["trace_id"] == "trace_log_privacy_1"


@pytest.mark.asyncio
async def test_chat_stream_returns_real_429_when_atomic_reserve_fails(monkeypatch):
    import main as main_mod
    from services.llm_budget import BudgetReservation

    fake_mgr = MagicMock()
    fake_mgr.config.enabled = True
    fake_mgr.reserve = AsyncMock(
        return_value=BudgetReservation(
            allowed=False,
            state="exhausted",
            reserved_tokens=0,
            day_key="20261228",
            user_key="budget:user:20261228:x",
            global_key="budget:global:20261228",
            ttl_s=3600,
            retry_after_s=120,
            reason="global_quota_exceeded",
        )
    )

    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "k-stream-test")
    with patch.object(main_mod, "get_default_budget_manager", return_value=fake_mgr):
        client = TestClient(main_mod.app)
        res = client.post(
            "/api/chat/stream",
            json={"query": "hola", "userId": "user_A", "tenant_id": "default"},
            headers={"X-API-Key": "k-stream-test", "X-Trace-Id": "stream_429_trace"},
        )

    assert res.status_code == 429
    assert res.headers.get("Retry-After") == "120"
    assert res.headers.get("X-LLM-Budget-State") == "exhausted"
    assert res.headers.get("X-Trace-Id") == "stream_429_trace"


@pytest.mark.asyncio
async def test_stream_rag_tutor_releases_pre_reservation_if_retrieval_fails():
    from services import chat_service
    from services.llm_budget import BudgetReservation

    pre_res = BudgetReservation(
        allowed=True,
        state="normal",
        reserved_tokens=640,
        day_key="20261228",
        user_key="budget:user:20261228:u1",
        global_key="budget:global:20261228",
        ttl_s=3600,
        user_incremented=True,
        global_incremented=True,
    )
    fake_mgr = MagicMock()
    fake_mgr.reconcile = AsyncMock()

    failing_repo = MagicMock()
    failing_repo.hybrid_search.side_effect = RuntimeError("qdrant unavailable before llm")

    with patch.object(chat_service, "get_default_budget_manager", return_value=fake_mgr):
        with pytest.raises(RuntimeError, match="qdrant unavailable"):
            _ = [
                c
                async for c in chat_service.stream_rag_tutor(
                    "Que es ATP?",
                    user_id="user_pre_res",
                    vector_repo=failing_repo,
                    pre_reservation=pre_res,
                    tenant_id="default",
                )
            ]

    fake_mgr.reconcile.assert_awaited_once_with(pre_res, 0)

