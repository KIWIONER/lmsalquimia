"""Tests for Step 3: fail-closed BOLA tenant/owner/asignatura isolation in cerebro-py."""

from __future__ import annotations

import json
import pytest
from fastapi.testclient import TestClient

import main
from services.chat_service import stream_rag_tutor
from services.vector_repository import (
    HybridVectorRecord,
    InMemoryVectorRepository,
    QdrantVectorRepository,
)


def _make_record(
    point_id: str,
    *,
    tenant_id: str | None = "tenant_a",
    owner_id: str | None = "owner_1",
    asignatura_id: str | None = "asig_1",
    asignatura: str = "nutricion",
    documento_id: str = "doc_1",
    tarjeta_id: str = "card_1",
    estado: str = "publicado",
    text: str = "La glucosa en sangre se mide en mmol/L.",
) -> HybridVectorRecord:
    return HybridVectorRecord(
        id=point_id,
        tenant_id=tenant_id,
        owner_id=owner_id,
        asignatura_id=asignatura_id,
        asignatura=asignatura,
        documento_id=documento_id,
        tarjeta_id=tarjeta_id,
        estado=estado,
        contenido_markdown=text,
        content_hash=f"ch-{point_id}",
        embed_hash=f"eh-{point_id}",
    )


class _DummyEmbeddingClient:
    def embed_query(self, text: str) -> list[float]:
        return [0.1, 0.2, 0.3, 0.4]


class _FakeHttpResponse:
    def __init__(self, status_code: int = 200, body: dict | None = None) -> None:
        self.status_code = status_code
        self._body = body or {"result": []}

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self) -> dict:
        return self._body


class _RecordingHttpClient:
    def __init__(self) -> None:
        self.calls: list[dict] = []
        self.is_closed = False

    def request(self, method: str, url: str, headers=None, params=None, json=None):
        self.calls.append(
            {"method": method, "url": url, "params": params, "json": json}
        )
        return _FakeHttpResponse(200, {"result": []})

    def close(self) -> None:
        self.is_closed = True


@pytest.fixture
def api_client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    return TestClient(main.app)


def test_vector_endpoints_reject_missing_tenant_id(api_client: TestClient):
    headers = {"X-API-Key": "test-m2m-key"}

    assert (
        api_client.post(
            "/api/vector/index-document",
            headers=headers,
            json={"documento_id": "d1", "owner_id": "o1", "asignatura_id": "a1", "cards": []},
        ).status_code
        in (400, 422)
    )
    assert (
        api_client.post(
            "/api/vector/index-document",
            headers=headers,
            json={"tenant_id": "t1", "documento_id": "d1", "asignatura_id": "a1", "cards": []},
        ).status_code
        in (400, 422)
    )
    assert (
        api_client.post(
            "/api/vector/index-document",
            headers=headers,
            json={"tenant_id": "t1", "documento_id": "d1", "owner_id": "o1", "cards": []},
        ).status_code
        in (400, 422)
    )
    assert (
        api_client.post(
            "/api/vector/set-estado",
            headers=headers,
            json={"documento_id": "d1", "estado": "borrador"},
        ).status_code
        == 400
    )
    assert (
        api_client.post(
            "/api/vector/delete-document",
            headers=headers,
            json={"documento_id": "d1"},
        ).status_code
        == 400
    )
    assert (
        api_client.post(
            "/api/vector/delete-cards",
            headers=headers,
            json={"tarjeta_ids": ["c1"]},
        ).status_code
        == 400
    )
    assert (
        api_client.post(
            "/api/vector/delete-asignatura",
            headers=headers,
            json={"asignatura": "nutricion"},
        ).status_code
        == 400
    )
    assert (
        api_client.post(
            "/api/vector/delete-asignatura",
            headers=headers,
            json={"tenant_id": "t1", "asignatura": "nutricion"},
        ).status_code
        == 400
    )


def test_chat_endpoints_reject_missing_tenant_id(api_client: TestClient):
    headers = {"X-API-Key": "test-m2m-key"}

    assert (
        api_client.post("/api/chat", headers=headers, json={"query": "glucosa"}).status_code
        in (400, 422)
    )
    assert (
        api_client.post("/api/chat/stream", headers=headers, json={"query": "glucosa"}).status_code
        in (400, 422)
    )


def test_upsert_chunk_requires_tenant_owner_and_asignatura_id():
    repo = InMemoryVectorRepository()

    with pytest.raises(ValueError):
        repo.upsert_chunk(_make_record("p1", tenant_id=None))
    with pytest.raises(ValueError):
        repo.upsert_chunk(_make_record("p2", owner_id=""))
    with pytest.raises(ValueError):
        repo.upsert_chunk(_make_record("p3", asignatura_id="   "))

    assert repo.upsert_chunk(_make_record("p_ok")) is True


def test_hybrid_search_strict_tenant_isolation_and_no_fallback():
    repo = InMemoryVectorRepository()
    repo.upsert_chunk(
        _make_record(
            "p_a",
            tenant_id="tenant_a",
            asignatura_id="asig_a",
            asignatura="nutricion",
            text="Glucosa basal en ayunas 5.0 mmol/L",
        )
    )

    with pytest.raises(ValueError):
        repo.hybrid_search("glucosa", top_k=3)

    hits_b = repo.hybrid_search(
        "glucosa",
        top_k=3,
        filters={"asignatura": "nutricion"},
        tenant_id="tenant_b",
    )
    assert hits_b == []

    hits_a = repo.hybrid_search(
        "glucosa",
        top_k=3,
        tenant_id="tenant_a",
        asignatura_id="asig_a",
    )
    assert len(hits_a) == 1
    assert hits_a[0]["id"] == "p_a"
    assert hits_a[0]["tenant_id"] == "tenant_a"


def test_mutations_do_not_affect_other_tenant_points():
    repo = InMemoryVectorRepository()
    repo.upsert_chunk(
        _make_record(
            "p_a",
            tenant_id="tenant_a",
            owner_id="owner_a",
            asignatura_id="asig_shared",
            asignatura="nutricion",
            documento_id="doc_shared",
            tarjeta_id="card_shared",
            estado="publicado",
        )
    )
    repo.upsert_chunk(
        _make_record(
            "p_b",
            tenant_id="tenant_b",
            owner_id="owner_b",
            asignatura_id="asig_shared",
            asignatura="nutricion",
            documento_id="doc_shared",
            tarjeta_id="card_shared",
            estado="publicado",
        )
    )

    assert repo.set_estado_by_documento_id("doc_shared", "borrador", tenant_id="tenant_b") == 1
    assert repo._store["p_a"].estado == "publicado"
    assert repo._store["p_b"].estado == "borrador"

    assert repo.delete_by_documento_id("doc_shared", tenant_id="tenant_b") == 1
    assert "p_a" in repo._store
    assert "p_b" not in repo._store

    repo.upsert_chunk(
        _make_record(
            "p_b2",
            tenant_id="tenant_b",
            owner_id="owner_b",
            asignatura_id="asig_shared",
            asignatura="nutricion",
            documento_id="doc_shared",
            tarjeta_id="card_shared",
        )
    )
    assert repo.delete_by_tarjeta_ids(["card_shared"], tenant_id="tenant_b") == 1
    assert "p_a" in repo._store
    assert "p_b2" not in repo._store

    repo.upsert_chunk(
        _make_record(
            "p_b3",
            tenant_id="tenant_b",
            owner_id="owner_b",
            asignatura_id="asig_shared",
            asignatura="nutricion",
            documento_id="doc_shared",
            tarjeta_id="card_shared",
        )
    )
    assert (
        repo.delete_by_asignatura(
            "nutricion",
            tenant_id="tenant_b",
            asignatura_id="asig_shared",
        )
        == 1
    )
    assert "p_a" in repo._store
    assert "p_b3" not in repo._store


def test_qdrant_http_payloads_include_tenant_must_filter():
    http = _RecordingHttpClient()
    repo = QdrantVectorRepository(
        url="http://qdrant.local",
        api_key="k",
        collection="col_test",
        vector_size=4,
        embedding_client=_DummyEmbeddingClient(),
        http_client=http,
        max_retries=0,
    )

    repo.set_estado_by_documento_id("doc_1", "borrador", tenant_id="t1", owner_id="o1")
    must_set = http.calls[-1]["json"]["filter"]["must"]
    assert {"key": "tenant_id", "match": {"value": "t1"}} in must_set
    assert {"key": "owner_id", "match": {"value": "o1"}} in must_set
    assert {"key": "documento_id", "match": {"value": "doc_1"}} in must_set

    repo.delete_by_asignatura(tenant_id="t1", asignatura_id="a1", owner_id="o1")
    must_del = http.calls[-1]["json"]["filter"]["must"]
    assert {"key": "tenant_id", "match": {"value": "t1"}} in must_del
    assert {"key": "asignatura_id", "match": {"value": "a1"}} in must_del
    assert {"key": "owner_id", "match": {"value": "o1"}} in must_del

    repo.hybrid_search("glucosa", tenant_id="t1", asignatura_id="a1")
    must_search = http.calls[-1]["json"]["filter"]["must"]
    assert {"key": "tenant_id", "match": {"value": "t1"}} in must_search
    assert {"key": "asignatura_id", "match": {"value": "a1"}} in must_search
    assert {"key": "estado", "match": {"value": "publicado"}} in must_search


@pytest.mark.asyncio
async def test_stream_rag_tutor_fail_closed_without_tenant_and_no_cross_tenant_leak(
    monkeypatch: pytest.MonkeyPatch,
):
    from services import chat_service

    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key")

    async def _empty_ctx(_query: str) -> str:
        return ""

    monkeypatch.setattr(chat_service, "_fetch_supabase_context", _empty_ctx)

    repo = InMemoryVectorRepository()
    repo.upsert_chunk(
        _make_record(
            "p_a",
            tenant_id="tenant_a",
            asignatura_id="asig_a",
            text="SECRETO_TENANT_A: dosis interna 42 mg",
        )
    )

    with pytest.raises(ValueError):
        async for _ in stream_rag_tutor("dosis", vector_repo=repo, tenant_id=""):
            pass

    chunks: list[str] = []
    async for raw in stream_rag_tutor(
        "dosis",
        vector_repo=repo,
        tenant_id="tenant_b",
        topics=["nutricion/unidad-1"],
    ):
        if raw.startswith("data: ") and not raw.startswith("data: [DONE]"):
            chunks.append(json.loads(raw[6:].strip()).get("token", ""))
    combined = "".join(chunks)
    assert "SECRETO_TENANT_A" not in combined
