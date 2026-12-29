"""Contract and strict-schema validation tests for ais_guard producer/consumer."""

from __future__ import annotations

import ast
from pathlib import Path
from typing import Any

import pytest

from ais_guard.config import AISGuardConfig
from ais_guard.middleware import EMITTED_VECTORS
from ais_guard.worker import ALLOWED_VECTORS, DEFAULT_ACTION_BY_VECTOR, SecurityEvent, read_batch


def _valid_event(overrides: dict[str, Any] | None = None) -> dict[str, str]:
    base = {
        "event_id": "ev-1",
        "app_id": "lmsalquimia-preview",
        "timestamp": "2026-12-29T18:00:00Z",
        "trace_id": "trace-1",
        "vector": "path_traversal",
        "action": "waf_block",
        "would_action": "waf_block",
        "effective_ip": "ip:0123456789abcdef",
        "user_id": "ip:0123456789abcdef",
        "path": "/api/chat",
        "route": "/api/chat",
        "status_code": "403",
        "telemetry_trust": "untrusted_input",
        "untrusted_payload": "{}",
    }
    if overrides:
        base.update(overrides)
    return base


def test_middleware_vectors_contract_matches_worker_allowlist() -> None:
    emitted = set(EMITTED_VECTORS)
    assert emitted <= ALLOWED_VECTORS, f"Missing in ALLOWED_VECTORS: {emitted - ALLOWED_VECTORS}"
    assert emitted <= set(DEFAULT_ACTION_BY_VECTOR), (
        f"Missing in DEFAULT_ACTION_BY_VECTOR: {emitted - set(DEFAULT_ACTION_BY_VECTOR)}"
    )
    # Backward compatibility retained for historical events / external consumers.
    assert "ip_rate_limit_ttl" in ALLOWED_VECTORS
    assert "daily_quota_exceeded" in ALLOWED_VECTORS
    assert "ip_volumetric_burst" in ALLOWED_VECTORS
    assert "daily_quota" in ALLOWED_VECTORS


def test_middleware_ast_has_no_unregistered_vector_literals() -> None:
    mw_path = Path(__file__).resolve().parent.parent / "ais_guard" / "middleware.py"
    tree = ast.parse(mw_path.read_text(encoding="utf-8"))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if (
                    isinstance(target, ast.Name)
                    and target.id == "vector"
                    and isinstance(node.value, ast.Constant)
                    and isinstance(node.value.value, str)
                ):
                    found.add(node.value.value)
        elif isinstance(node, ast.keyword) and node.arg == "vector":
            if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
                found.add(node.value.value)
    assert found, "Expected vector literals in middleware.py"
    assert found <= set(EMITTED_VECTORS), f"Unregistered vectors in middleware.py: {found - set(EMITTED_VECTORS)}"


def test_config_strict_schema_defaults_false(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AIS_WORKER_STRICT_SCHEMA", raising=False)
    assert AISGuardConfig.from_env().worker_strict_schema is False
    monkeypatch.setenv("AIS_WORKER_STRICT_SCHEMA", "true")
    assert AISGuardConfig.from_env().worker_strict_schema is True


@pytest.mark.parametrize(
    "timestamp",
    [
        "2026-12-29T18:00:00Z",
        "2026-12-29T18:00:00+00:00",
        "2026-12-29T19:00:00+01:00",
    ],
)
def test_strict_schema_accepts_timezone_aware_timestamps(timestamp: str) -> None:
    ev = SecurityEvent.from_stream_entry("1-0", _valid_event({"timestamp": timestamp}), strict_schema=True)
    assert ev.timestamp == timestamp


@pytest.mark.parametrize(
    "bad_fields",
    [
        {"timestamp": ""},
        {"timestamp": "not-a-timestamp"},
        {"timestamp": "2026-12-29T18:00:00"},  # naive (no tz)
        {"status_code": "NOT_AN_INT"},
        {"status_code": "999"},
        {"status_code": "-1"},
        {"vector": "INVALID_VECTOR"},
    ],
)
def test_strict_schema_rejects_corrupt_events_while_permissive_accepts(bad_fields: dict[str, str]) -> None:
    raw = _valid_event(bad_fields)
    # Permissive (default) preserves backward compatibility.
    ev = SecurityEvent.from_stream_entry("1-0", raw, strict_schema=False)
    assert ev.app_id == "lmsalquimia-preview"
    # Strict rejects with ValueError so read_batch sends to DLQ.
    with pytest.raises(ValueError):
        SecurityEvent.from_stream_entry("1-0", raw, strict_schema=True)


def test_read_batch_strict_quarantines_poison_pill_and_acks_both() -> None:
    class _FakeRedis:
        def __init__(self) -> None:
            self.dlq: list[tuple[str, dict[str, Any]]] = []
            self._served = False

        def xautoclaim(self, *args: Any, **kwargs: Any) -> tuple[str, list[Any], list[Any]]:
            return ("0-0", [], [])

        def xreadgroup(self, *, streams: dict[str, str], **kwargs: Any) -> list[Any]:
            cursor = next(iter(streams.values()))
            if cursor == ">" and not self._served:
                self._served = True
                return [
                    (
                        "ais:events:preview",
                        [
                            ("1-0", _valid_event({"event_id": "ok-1"})),
                            (
                                "2-0",
                                _valid_event(
                                    {
                                        "event_id": "bad-1",
                                        "vector": "INVALID_VECTOR",
                                        "timestamp": "not-a-timestamp",
                                        "status_code": "NOT_AN_INT",
                                    }
                                ),
                            ),
                        ],
                    )
                ]
            return []

        def xpending_range(self, *args: Any, **kwargs: Any) -> list[Any]:
            return []

        def xadd(self, stream_key: str, fields: dict[str, Any], **kwargs: Any) -> str:
            self.dlq.append((stream_key, fields))
            return "1-0"

    fake = _FakeRedis()
    ack_ids, events, dlq_count = read_batch(
        fake,
        "ais:events:preview",
        "ais_worker:lmsalquimia-preview",
        "c1",
        app_id_filter="lmsalquimia-preview",
        dlq_stream="ais:events:dlq:lmsalquimia-preview",
        strict_schema=True,
    )
    assert [e.event_id for e in events] == ["ok-1"]
    assert ack_ids == ["1-0", "2-0"]  # both ACKed -> nothing stuck in XPENDING
    assert dlq_count == 1
    assert len(fake.dlq) == 1
    assert fake.dlq[0][0] == "ais:events:dlq:lmsalquimia-preview"
    assert "corrupt_event:ValueError" in str(fake.dlq[0][1].get("reason", ""))
