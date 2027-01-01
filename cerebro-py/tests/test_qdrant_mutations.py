"""Tests unitarios PR 2: mutaciones vectoriales en Qdrant y endpoints /api/vector/*."""
import json
from typing import Any, List

import httpx
import pytest
from fastapi.testclient import TestClient

from main import app
from services.hash_manager import compute_content_hash, compute_embed_hash
from services.vector_repository import (
    HybridVectorRecord,
    InMemoryVectorRepository,
    QdrantVectorRepository,
)


def _make_record(
    point_id: str,
    documento_id: str,
    tarjeta_id: str,
    asignatura: str,
    estado: str = "publicado",
    text: str = "Glucemia normal 5 mmol/L",
) -> HybridVectorRecord:
    return HybridVectorRecord(
        id=point_id,
        tenant_id="default",
        owner_id="owner-1",
        asignatura_id="asig-1",
        documento_id=documento_id,
        tarjeta_id=tarjeta_id,
        asignatura=asignatura,
        estado=estado,
        contenido_markdown=text,
        content_hash=compute_content_hash(text),
        embed_hash=compute_embed_hash("a" * 64),
    )


def test_in_memory_mutations_and_validation():
    repo = InMemoryVectorRepository()
    repo.upsert_chunk(_make_record("p1", "doc-1", "t1", "nutricion", "publicado"))
    repo.upsert_chunk(_make_record("p2", "doc-1", "t2", "nutricion", "publicado"))
    repo.upsert_chunk(_make_record("p3", "doc-2", "t3", "quimica", "publicado"))

    # set_estado_by_documento_id: publicado -> borrador oculta doc-1 del RAG público
    assert repo.set_estado_by_documento_id("doc-1", "borrador", tenant_id="default") == 2
    hits = repo.hybrid_search("glucemia", top_k=10, tenant_id="default")
    assert [h["id"] for h in hits] == ["p3"]

    with pytest.raises(ValueError, match="estado"):
        repo.set_estado_by_documento_id("doc-1", "archivado", tenant_id="default")
    with pytest.raises(ValueError, match="documento_id"):
        repo.set_estado_by_documento_id("", "borrador", tenant_id="default")

    # delete_by_tarjeta_ids
    assert repo.delete_by_tarjeta_ids(["t1", " "], tenant_id="default") == 1
    assert "p1" not in repo._store
    assert repo.delete_by_tarjeta_ids([], tenant_id="default") == 0

    # delete_by_documento_id
    assert repo.delete_by_documento_id("doc-1", tenant_id="default") == 1
    assert "p2" not in repo._store

    # delete_by_asignatura
    assert repo.delete_by_asignatura("quimica", tenant_id="default") == 1
    assert repo._store == {}


def test_qdrant_repo_mutation_http_payloads():
    calls: List[tuple[str, str, str | None, dict[str, Any]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(
            (
                request.method,
                request.url.path,
                request.url.params.get("wait"),
                json.loads(request.content.decode("utf-8")),
            )
        )
        return httpx.Response(200, json={"status": "ok", "result": {}})

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        repo = QdrantVectorRepository(
            url="http://qdrant.local:6333",
            collection="alquimia_ciencia_v2",
            vector_size=1024,
            http_client=http_client,
        )
        assert repo.set_estado_by_documento_id("doc-1", "borrador", tenant_id="default") is True
        assert repo.delete_by_documento_id("doc-1", tenant_id="default") is True
        assert repo.delete_by_tarjeta_ids(["t1", "t2", "t1"], tenant_id="default") is True
        assert repo.delete_by_asignatura("nutricion", tenant_id="default") is True
        assert repo.delete_by_tarjeta_ids([], tenant_id="default") is False

    assert calls == [
        (
            "POST",
            "/collections/alquimia_ciencia_v2/points/payload",
            "true",
            {
                "payload": {"estado": "borrador"},
                "filter": {
                    "must": [
                        {"key": "tenant_id", "match": {"value": "default"}},
                        {"key": "documento_id", "match": {"value": "doc-1"}},
                    ]
                },
            },
        ),
        (
            "POST",
            "/collections/alquimia_ciencia_v2/points/delete",
            "true",
            {
                "filter": {
                    "must": [
                        {"key": "tenant_id", "match": {"value": "default"}},
                        {"key": "documento_id", "match": {"value": "doc-1"}},
                    ]
                }
            },
        ),
        (
            "POST",
            "/collections/alquimia_ciencia_v2/points/delete",
            "true",
            {
                "filter": {
                    "must": [
                        {"key": "tenant_id", "match": {"value": "default"}},
                        {"key": "tarjeta_id", "match": {"any": ["t1", "t2"]}},
                    ]
                }
            },
        ),
        (
            "POST",
            "/collections/alquimia_ciencia_v2/points/delete",
            "true",
            {
                "filter": {
                    "must": [
                        {"key": "tenant_id", "match": {"value": "default"}},
                        {"key": "asignatura", "match": {"value": "nutricion"}},
                    ]
                }
            },
        ),
    ]


def test_qdrant_and_embedding_retry_and_client_lifecycle():
    from services.embedding_client import EmbeddingUnavailableError, HttpEmbeddingClient

    # Qdrant: reintenta en 503 para lectura idempotente y recupera en el segundo intento
    q_attempts = 0

    def q_handler(request: httpx.Request) -> httpx.Response:
        nonlocal q_attempts
        q_attempts += 1
        if q_attempts == 1:
            return httpx.Response(503, json={"error": "temporary"})
        return httpx.Response(200, json={"result": {"count": 42}})

    with httpx.Client(transport=httpx.MockTransport(q_handler)) as injected:
        repo = QdrantVectorRepository(
            url="http://qdrant.local:6333",
            collection="alquimia_ciencia_v2",
            vector_size=1024,
            http_client=injected,
            max_retries=2,
            retry_backoff_s=0.0,
        )
        assert repo.count_points() == 42
        assert q_attempts == 2
        repo.close()
        assert not injected.is_closed

    # Qdrant: NO reintenta en operación no idempotente (/points/batch)
    batch_attempts = 0

    def batch_handler(request: httpx.Request) -> httpx.Response:
        nonlocal batch_attempts
        batch_attempts += 1
        return httpx.Response(503, json={"error": "fail"})

    with httpx.Client(transport=httpx.MockTransport(batch_handler)) as injected:
        repo = QdrantVectorRepository(
            url="http://qdrant.local:6333",
            collection="alquimia_ciencia_v2",
            vector_size=1024,
            http_client=injected,
            max_retries=2,
            retry_backoff_s=0.0,
        )
        with pytest.raises(httpx.HTTPStatusError):
            repo.batch_set_payload([("p1", {"estado": "borrador"})])
        assert batch_attempts == 1

    # Embeddings: reintenta en 502 y recupera; no reintenta en 500
    e_attempts = 0

    def e_handler(request: httpx.Request) -> httpx.Response:
        nonlocal e_attempts
        e_attempts += 1
        if e_attempts == 1:
            return httpx.Response(502, json={"error": "bad gateway"})
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.1] * 4}]})

    with httpx.Client(transport=httpx.MockTransport(e_handler)) as injected:
        emb = HttpEmbeddingClient(
            provider="openai_compat",
            base_url="http://emb.local/v1",
            dimension=4,
            http_client=injected,
            max_retries=2,
            retry_backoff_s=0.0,
        )
        assert len(emb.embed_query("proteína")) == 4
        assert e_attempts == 2
        emb.close()
        assert not injected.is_closed

    e500_attempts = 0

    def e500_handler(request: httpx.Request) -> httpx.Response:
        nonlocal e500_attempts
        e500_attempts += 1
        return httpx.Response(500, json={"error": "internal"})

    with httpx.Client(transport=httpx.MockTransport(e500_handler)) as injected:
        emb = HttpEmbeddingClient(
            provider="openai_compat",
            base_url="http://emb.local/v1",
            dimension=4,
            http_client=injected,
            max_retries=2,
            retry_backoff_s=0.0,
        )
        with pytest.raises(EmbeddingUnavailableError):
            emb.embed_query("proteína")
        assert e500_attempts == 1


def test_default_vector_repo_singleton_and_lifespan_close(monkeypatch):
    import main as main_mod
    from services import chat_service

    chat_service.close_default_vector_repo()
    monkeypatch.setattr(chat_service, "QDRANT_URL", "http://qdrant.local:6333")
    monkeypatch.setattr(chat_service, "QDRANT_COLLECTION", "alquimia_ciencia_v2")

    repo_a = main_mod._get_vector_repo()
    repo_b = chat_service.get_default_vector_repo()
    assert repo_a is repo_b
    assert repo_a.embedding_client is repo_b.embedding_client

    # Simular shutdown de lifespan FastAPI
    with TestClient(app):
        pass

    assert chat_service._default_vector_repo is None
    # Tras shutdown, el siguiente acceso crea un singleton nuevo limpio
    repo_c = chat_service.get_default_vector_repo()
    assert repo_c is not repo_a
    chat_service.close_default_vector_repo()


def test_vector_mutation_endpoints_validation_and_success(monkeypatch):
    import services.vector_repository as vr

    events: list[tuple[str, Any]] = []

    class _FakeQdrant:
        def __init__(self, *args, **kwargs):
            self.collection = "alquimia_ciencia_v2"

        def set_estado_by_documento_id(
            self, documento_id: str, estado: str, *, tenant_id: str, owner_id: str | None = None
        ):
            events.append(("set_estado", (documento_id, estado)))
            return True

        def delete_by_documento_id(
            self, documento_id: str, *, tenant_id: str, owner_id: str | None = None
        ):
            events.append(("delete_document", documento_id))
            return True

        def delete_by_tarjeta_ids(
            self, tarjeta_ids: list[str], *, tenant_id: str, owner_id: str | None = None
        ):
            events.append(("delete_cards", tarjeta_ids))
            return True

        def delete_by_asignatura(
            self,
            asignatura: str = "",
            *,
            tenant_id: str,
            asignatura_id: str | None = None,
            owner_id: str | None = None,
        ):
            events.append(("delete_asignatura", asignatura or asignatura_id))
            return True

    monkeypatch.setattr(vr, "QdrantVectorRepository", _FakeQdrant)
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    headers = {"X-API-Key": "test-m2m-key"}
    client = TestClient(app)

    # Validación Pydantic estricta (422)
    assert client.post("/api/vector/set-estado", headers=headers, json={"tenant_id": "default", "documento_id": "", "estado": "borrador"}).status_code == 422
    assert client.post("/api/vector/set-estado", headers=headers, json={"tenant_id": "default", "documento_id": "doc-1", "estado": "invalid"}).status_code == 422
    assert client.post("/api/vector/delete-document", headers=headers, json={"tenant_id": "default"}).status_code == 422
    assert client.post("/api/vector/delete-cards", headers=headers, json={"tenant_id": "default"}).status_code == 422
    assert client.post("/api/vector/delete-asignatura", headers=headers, json={"tenant_id": "default"}).status_code == 422

    # Mutaciones válidas
    assert client.post("/api/vector/set-estado", headers=headers, json={"tenant_id": "default", "documento_id": "doc-1", "estado": "borrador"}).status_code == 200
    assert client.post("/api/vector/delete-document", headers=headers, json={"tenant_id": "default", "documento_id": "doc-1"}).status_code == 200
    assert client.post("/api/vector/delete-cards", headers=headers, json={"tenant_id": "default", "tarjeta_ids": ["t1", "t2"]}).status_code == 200
    assert client.post("/api/vector/delete-cards", headers=headers, json={"tenant_id": "default", "documento_id": "doc-2"}).status_code == 200
    assert client.post("/api/vector/delete-asignatura", headers=headers, json={"tenant_id": "default", "asignatura_id": "asig-1", "asignatura": "bioquimica"}).status_code == 200

    assert events == [
        ("set_estado", ("doc-1", "borrador")),
        ("delete_document", "doc-1"),
        ("delete_cards", ["t1", "t2"]),
        ("delete_document", "doc-2"),
        ("delete_asignatura", "bioquimica"),
    ]


def test_vector_mutation_endpoints_sanitized_500_and_m2m_auth(monkeypatch):
    import services.vector_repository as vr

    class _ExplodingQdrant:
        def __init__(self, *args, **kwargs):
            self.collection = "alquimia_ciencia_v2"

        def delete_by_documento_id(
            self, documento_id: str, *, tenant_id: str, owner_id: str | None = None
        ):
            raise RuntimeError("secret internal qdrant trace")

    monkeypatch.setattr(vr, "QdrantVectorRepository", _ExplodingQdrant)
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "super-secret-m2m-key")
    client = TestClient(app)

    res = client.post(
        "/api/vector/delete-document",
        json={"tenant_id": "default", "documento_id": "doc-1"},
        headers={"X-API-Key": "super-secret-m2m-key", "X-Correlation-Id": "corr-del-500"},
    )
    assert res.status_code == 500
    body = res.json()
    assert body["detail"]["correlation_id"] == "corr-del-500"
    assert "secret internal qdrant trace" not in json.dumps(body)

    # M2M auth enforcement
    assert client.post("/api/vector/delete-document", json={"tenant_id": "default", "documento_id": "doc-1"}).status_code == 401
