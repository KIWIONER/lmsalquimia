"""Tests for the authenticated /health/ais operational endpoint."""

from __future__ import annotations

import types
import pytest
from fastapi.testclient import TestClient

import main
from ais_guard.config import AISGuardConfig, DEFAULT_EXCLUDED_PATHS


class _FakeRedis:
    def __init__(
        self,
        *,
        ping_result: bool = True,
        ping_error: Exception | None = None,
        lengths: dict[str, int] | None = None,
    ) -> None:
        self._ping_result = ping_result
        self._ping_error = ping_error
        self._lengths = lengths or {}
        self.closed = False

    def ping(self) -> bool:
        if self._ping_error is not None:
            raise self._ping_error
        return self._ping_result

    def xlen(self, key: str) -> int:
        return self._lengths.get(key, 0)

    def close(self) -> None:
        self.closed = True


def _make_fake_redis_module(client: _FakeRedis, capture: dict | None = None) -> types.SimpleNamespace:
    def from_url(url: str, **kwargs):
        if capture is not None:
            capture["url"] = url
            capture["kwargs"] = kwargs
        return client

    return types.SimpleNamespace(from_url=from_url)


@pytest.fixture
def client() -> TestClient:
    return TestClient(main.app)


def test_health_ais_in_default_excluded_paths():
    assert "/health/ais" in DEFAULT_EXCLUDED_PATHS


def test_health_ais_requires_valid_api_key(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "super-secret-m2m-key")

    res_missing = client.get("/health/ais")
    assert res_missing.status_code == 401

    res_invalid = client.get("/health/ais", headers={"X-API-Key": "wrong-key"})
    assert res_invalid.status_code == 401


def test_health_ais_ok_when_redis_healthy_and_dlq_empty(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    monkeypatch.setenv("AIS_APP_ID", "lmsalquimia")
    monkeypatch.setenv("AIS_MODE", "shadow")
    monkeypatch.setenv("AIS_EVENTS_STREAM_KEY", "ais:events:test")
    monkeypatch.setenv("AIS_REDIS_URL", "redis://secret-user:secret-pass@localhost:6379/0")
    monkeypatch.setenv("AIS_FAIL_OPEN", "true")
    monkeypatch.setenv("AIS_WORKER_STRICT_SCHEMA", "true")
    monkeypatch.delenv("AIS_DEPLOY_SHA", raising=False)
    monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", "vercel-sha-123")

    fake_redis = _FakeRedis(
        ping_result=True,
        lengths={"ais:events:test": 7, "ais:events:dlq:lmsalquimia": 0},
    )
    capture: dict = {}
    monkeypatch.setitem(
        __import__("sys").modules,
        "redis",
        _make_fake_redis_module(fake_redis, capture),
    )

    res = client.get("/health/ais", headers={"X-API-Key": "test-m2m-key"})
    assert res.status_code == 200
    assert res.headers.get("cache-control") == "no-store"
    data = res.json()
    assert data == {
        "status": "ok",
        "mode": "shadow",
        "app_id": "lmsalquimia",
        "stream_key": "ais:events:test",
        "strict_schema": True,
        "fail_open": True,
        "redis_configured": True,
        "redis_ping_ok": True,
        "stream_len": 7,
        "dlq_len": 0,
        "deploy_sha": "vercel-sha-123",
    }
    assert capture["kwargs"]["socket_connect_timeout"] == 0.5
    assert capture["kwargs"]["socket_timeout"] == 0.5
    assert fake_redis.closed is True
    assert "secret-pass" not in res.text


def test_health_ais_deploy_sha_prefers_ais_over_vercel(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    monkeypatch.setenv("AIS_DEPLOY_SHA", "ais-sha-999")
    monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", "vercel-sha-123")
    monkeypatch.setenv("AIS_REDIS_URL", "redis://localhost:6379/0")
    monkeypatch.delenv("AIS_WORKER_STRICT_SCHEMA", raising=False)

    fake_redis = _FakeRedis(ping_result=True, lengths={})
    monkeypatch.setitem(
        __import__("sys").modules,
        "redis",
        _make_fake_redis_module(fake_redis),
    )

    res = client.get("/health/ais", headers={"X-API-Key": "test-m2m-key"})
    assert res.status_code == 200
    assert res.json()["deploy_sha"] == "ais-sha-999"
    assert res.json()["strict_schema"] is False


def test_health_ais_degraded_when_dlq_non_empty(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    monkeypatch.setenv("AIS_APP_ID", "lmsalquimia")
    monkeypatch.setenv("AIS_EVENTS_STREAM_KEY", "ais:events:test")
    monkeypatch.setenv("AIS_REDIS_URL", "redis://localhost:6379/0")

    fake_redis = _FakeRedis(
        ping_result=True,
        lengths={"ais:events:test": 12, "ais:events:dlq:lmsalquimia": 3},
    )
    monkeypatch.setitem(
        __import__("sys").modules,
        "redis",
        _make_fake_redis_module(fake_redis),
    )

    res = client.get("/health/ais", headers={"X-API-Key": "test-m2m-key"})
    assert res.status_code == 503
    data = res.json()
    assert data["status"] == "degraded"
    assert data["redis_configured"] is True
    assert data["redis_ping_ok"] is True
    assert data["stream_len"] == 12
    assert data["dlq_len"] == 3


def test_health_ais_degraded_when_redis_down(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    monkeypatch.setenv("AIS_REDIS_URL", "redis://user:supersecret@localhost:6379/0")

    fake_redis = _FakeRedis(ping_error=RuntimeError("connection refused to supersecret"))
    monkeypatch.setitem(
        __import__("sys").modules,
        "redis",
        _make_fake_redis_module(fake_redis),
    )

    res = client.get("/health/ais", headers={"X-API-Key": "test-m2m-key"})
    assert res.status_code == 503
    data = res.json()
    assert data["status"] == "degraded"
    assert data["redis_configured"] is True
    assert data["redis_ping_ok"] is False
    assert data["stream_len"] is None
    assert data["dlq_len"] is None
    assert "supersecret" not in res.text
    assert "Traceback" not in res.text
    assert fake_redis.closed is True


def test_health_ais_degraded_when_redis_not_configured(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    monkeypatch.setenv("AIS_REDIS_URL", "")

    res = client.get("/health/ais", headers={"X-API-Key": "test-m2m-key"})
    assert res.status_code == 503
    assert res.headers.get("cache-control") == "no-store"
    data = res.json()
    assert data["status"] == "degraded"
    assert data["redis_configured"] is False
    assert data["redis_ping_ok"] is False
    assert data["stream_len"] is None
    assert data["dlq_len"] is None
