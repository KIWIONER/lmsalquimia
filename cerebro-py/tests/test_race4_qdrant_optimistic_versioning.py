"""Tests for RACE-4: optimistic versioning (CAS) in Qdrant and /api/vector/index-document."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main
import services.vector_repository as vr
from services.vector_repository import (
    HybridVectorRecord,
    InMemoryVectorRepository,
    QdrantVectorRepository,
    VectorVersionConflictError,
)


def _rec(point_id: str, version: int, text: str) -> HybridVectorRecord:
    return HybridVectorRecord(
        id=point_id,
        tenant_id="default",
        owner_id="owner-1",
        asignatura_id="asig-1",
        asignatura="nutricion",
        documento_id="doc-1",
        tarjeta_id="card-1",
        estado="publicado",
        contenido_markdown=text,
        content_hash=f"ch-{version}",
        embed_hash=f"eh-{version}",
        version=version,
    )


def test_in_memory_optimistic_versioning_and_cas():
    repo = InMemoryVectorRepository()
    assert repo.upsert_chunk(_rec("p1", version=2, text="Version 2")) is True

    # Stale write v1 < v2 is rejected
    with pytest.raises(VectorVersionConflictError):
        repo.upsert_chunk(_rec("p1", version=1, text="Stale v1"))
    assert repo._store["p1"].contenido_markdown == "Version 2"

    # CAS mismatch is rejected
    with pytest.raises(VectorVersionConflictError):
        repo.upsert_chunk(_rec("p1", version=3, text="v3"), expected_version=1)
    assert repo._store["p1"].version == 2

    # Matching CAS succeeds
    assert repo.upsert_chunk(_rec("p1", version=3, text="Version 3"), expected_version=2) is True
    assert repo._store["p1"].version == 3

    hits = repo.hybrid_search("Version 3", tenant_id="default")
    assert hits[0]["version"] == 3


class _FakeEmb:
    def embed_query(self, text: str) -> list[float]:
        return [0.1, 0.2, 0.3, 0.4]


class _FakeResp:
    def __init__(self, status_code: int, body: dict):
        self.status_code = status_code
        self._body = body

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self) -> dict:
        return self._body


class _CasHttpClient:
    def __init__(self, existing_version: int) -> None:
        self.existing_version = existing_version
        self.put_calls = 0
        self.is_closed = False

    def request(self, method: str, url: str, headers=None, params=None, json=None):
        if method == "POST" and url.endswith("/points"):
            return _FakeResp(
                200,
                {"result": [{"id": "p1", "payload": {"version": self.existing_version}}]},
            )
        if method == "PUT" and url.endswith("/points"):
            self.put_calls += 1
            return _FakeResp(200, {"result": {"status": "ok"}})
        return _FakeResp(200, {"result": []})

    def close(self) -> None:
        self.is_closed = True


def test_qdrant_upsert_rejects_stale_or_mismatched_version():
    http = _CasHttpClient(existing_version=5)
    repo = QdrantVectorRepository(
        url="http://qdrant.local",
        api_key="k",
        collection="col_test",
        vector_size=4,
        embedding_client=_FakeEmb(),
        http_client=http,
        max_retries=0,
    )

    with pytest.raises(VectorVersionConflictError):
        repo.upsert_chunk(_rec("p1", version=4, text="obsoleto"))
    assert http.put_calls == 0

    with pytest.raises(VectorVersionConflictError):
        repo.upsert_chunk(_rec("p1", version=6, text="cas fail"), expected_version=4)
    assert http.put_calls == 0

    assert repo.upsert_chunk(_rec("p1", version=6, text="ok"), expected_version=5) is True
    assert http.put_calls == 1


def test_index_document_returns_409_on_version_conflict(monkeypatch: pytest.MonkeyPatch):
    class _ConflictQdrant:
        collection = "col_test"

        def __init__(self, *args, **kwargs):
            pass

        def ensure_collection(self):
            return None

        def upsert_chunk(self, record, *, expected_version=None):
            raise VectorVersionConflictError("stale write")

    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    monkeypatch.setattr(vr, "QdrantVectorRepository", _ConflictQdrant)
    client = TestClient(main.app)

    res = client.post(
        "/api/vector/index-document",
        headers={"X-API-Key": "test-m2m-key", "X-Correlation-Id": "corr-race4-409"},
        json={
            "documento_id": "doc-1",
            "tenant_id": "default",
            "owner_id": "owner-1",
            "asignatura_id": "asig-1",
            "version": 2,
            "expected_version": 1,
            "cards": [{"id": "c1", "titulo": "T1", "contenido": "Contenido científico válido para prueba de conflicto."}],
        },
    )
    assert res.status_code == 409
    assert res.json()["detail"]["correlation_id"] == "corr-race4-409"
