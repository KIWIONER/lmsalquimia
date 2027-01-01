"""
Tests unitarios Fase 3:
- Qdrant alquimia_ciencia_v2 (1024d) + BAAI/bge-m3 fail-closed estricto
- Filtro obligatorio estado='publicado' y descarte defensivo
- Validación de s3_key, IDs deterministas UUIDv5 e idempotencia en migrate_qdrant_v2.py
- Preservación del guardrail numérico clínico/científico
"""
import json
from typing import Any, List
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

from main import app
from scripts.migrate_qdrant_v2 import build_candidates_from_records, execute_migration
from services.embedding_client import (
    EmbeddingDimensionError,
    EmbeddingUnavailableError,
    HttpEmbeddingClient,
)
from services.guardrails import validate_numerical_integrity
from services.hash_manager import compute_content_hash, compute_embed_hash
from services.s3_catalog import compute_deterministic_point_id, validate_s3_key
from services.vector_repository import (
    HybridVectorRecord,
    InMemoryVectorRepository,
    QdrantSchemaMismatchError,
    QdrantVectorRepository,
    tokenize_scientific_terms,
)


class _StaticEmbedder:
    def __init__(self, dim: int = 1024, raise_exc: Exception | None = None) -> None:
        self.dimension = dim
        self.model = "BAAI/bge-m3"
        self.calls = 0
        self._raise = raise_exc

    def embed_query(self, text: str) -> List[float]:
        self.calls += 1
        if self._raise is not None:
            raise self._raise
        return [0.01] * self.dimension

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        return [self.embed_query(t) for t in texts]


def test_embedding_client_fails_closed_when_unconfigured():
    client = HttpEmbeddingClient(provider="openai_compat", base_url="", dimension=1024)
    with pytest.raises(EmbeddingUnavailableError):
        client.embed_query("glucemia basal")


def test_embedding_client_fails_closed_on_timeout():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timeout", request=request)

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        client = HttpEmbeddingClient(
            provider="openai_compat",
            base_url="http://embeddings.local/v1",
            dimension=1024,
            http_client=http_client,
        )
        with pytest.raises(EmbeddingUnavailableError):
            client.embed_query("proteínas")


def test_embedding_client_fails_closed_on_wrong_dimension():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"data": [{"index": 0, "embedding": [0.1] * 64}]},
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        client = HttpEmbeddingClient(
            provider="openai_compat",
            base_url="http://embeddings.local/v1",
            dimension=1024,
            http_client=http_client,
        )
        with pytest.raises(EmbeddingDimensionError):
            client.embed_query("ácidos grasos")


def test_qdrant_ensure_collection_aborts_on_dim_mismatch_without_recreating():
    requests_made: List[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests_made.append((request.method, request.url.path))
        if request.method == "GET" and request.url.path == "/collections/alquimia_ciencia_v2":
            return httpx.Response(
                200,
                json={"result": {"config": {"params": {"vectors": {"size": 64, "distance": "Cosine"}}}}},
            )
        return httpx.Response(500, json={"error": "should not mutate collection"})

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        repo = QdrantVectorRepository(
            url="http://qdrant.local:6333",
            collection="alquimia_ciencia_v2",
            vector_size=1024,
            embedding_client=_StaticEmbedder(1024),
            http_client=http_client,
        )
        with pytest.raises(QdrantSchemaMismatchError):
            repo.ensure_collection()

    # Solo debió hacer GET, nunca PUT/DELETE para sobrescribir o recrear
    assert requests_made == [("GET", "/collections/alquimia_ciencia_v2")]


def test_qdrant_hybrid_search_enforces_published_filter_and_discards_incomplete_payloads():
    captured_body: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal captured_body
        captured_body = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "result": [
                    {
                        "id": "pub-1",
                        "score": 0.91,
                        "payload": {
                            "estado": "publicado",
                            "asignatura": "bioquimica",
                            "contenido_markdown": "Glucemia normal 3.9 mmol/L",
                            "sparse_terms": {"glucemia": 0.5},
                        },
                    },
                    {
                        "id": "draft-1",
                        "score": 0.99,
                        "payload": {
                            "estado": "borrador",
                            "asignatura": "bioquimica",
                            "contenido_markdown": "BORRADOR NO PUBLICADO",
                        },
                    },
                    {
                        "id": "legacy-no-estado",
                        "score": 0.98,
                        "payload": {
                            "asignatura": "bioquimica",
                            "contenido_markdown": "LEGACY SIN ESTADO",
                        },
                    },
                ]
            },
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        repo = QdrantVectorRepository(
            url="http://qdrant.local:6333",
            collection="alquimia_ciencia_v2",
            vector_size=1024,
            embedding_client=_StaticEmbedder(1024),
            http_client=http_client,
        )
        # Intentamos desactivar/relajar 'estado' desde filters: debe ser ignorado
        hits = repo.hybrid_search(
            "glucemia",
            top_k=5,
            filters={"estado": "borrador", "asignatura": "bioquimica"},
            include_drafts=False,
            tenant_id="default",
        )

    must_clauses = captured_body["filter"]["must"]
    assert {"key": "estado", "match": {"value": "publicado"}} in must_clauses
    assert {"key": "estado", "match": {"value": "borrador"}} not in must_clauses
    assert [h["id"] for h in hits] == ["pub-1"]


def test_in_memory_repo_cannot_leak_drafts_to_public_rag():
    repo = InMemoryVectorRepository()
    repo.upsert_chunk(
        HybridVectorRecord(
            id="doc-draft",
            tenant_id="default",
            owner_id="owner-1",
            asignatura_id="asig-1",
            asignatura="fisica",
            estado="borrador",
            contenido_markdown="Presión atmosférica secreta 101325 Pa",
            content_hash=compute_content_hash("Presión atmosférica secreta 101325 Pa"),
            embed_hash=compute_embed_hash("a" * 64),
        )
    )
    repo.upsert_chunk(
        HybridVectorRecord(
            id="doc-pub",
            tenant_id="default",
            owner_id="owner-1",
            asignatura_id="asig-1",
            asignatura="fisica",
            estado="publicado",
            contenido_markdown="Presión atmosférica estándar 101325 Pa",
            content_hash=compute_content_hash("Presión atmosférica estándar 101325 Pa"),
            embed_hash=compute_embed_hash("b" * 64),
        )
    )

    hits = repo.hybrid_search(
        "presión 101325 Pa", filters={"estado": "borrador"}, tenant_id="default"
    )
    assert [h["id"] for h in hits] == ["doc-pub"]


def test_chat_endpoint_returns_503_and_502_fail_closed_with_correlation_id(monkeypatch):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    client = TestClient(app)

    async def fake_unavailable(*args, **kwargs):
        raise EmbeddingUnavailableError("TEI unreachable")
        yield  # pragma: no cover

    async def fake_dim_error(*args, **kwargs):
        raise EmbeddingDimensionError("got 64 expected 1024")
        yield  # pragma: no cover

    with patch("main.stream_rag_tutor", side_effect=fake_unavailable):
        # ChatRequest estricto (extra="forbid") rechaza campos privilegiados del cliente
        res_forged = client.post(
            "/api/chat",
            json={
                "query": "¿Qué es el ATP?",
                "tenant_id": "default",
                "includeDrafts": True,
                "estado": "borrador",
            },
            headers={"X-API-Key": "test-m2m-key", "X-Correlation-Id": "corr-forged"},
        )
        assert res_forged.status_code == 422

        res_503 = client.post(
            "/api/chat",
            json={"query": "¿Qué es el ATP?", "tenant_id": "default"},
            headers={"X-API-Key": "test-m2m-key", "X-Correlation-Id": "corr-503"},
        )
    assert res_503.status_code == 503
    assert res_503.json()["detail"]["correlation_id"] == "corr-503"
    assert "TEI unreachable" not in json.dumps(res_503.json())

    with patch("main.stream_rag_tutor", side_effect=fake_dim_error):
        res_502 = client.post(
            "/api/chat",
            json={"query": "¿Qué es el ATP?", "tenant_id": "default"},
            headers={"X-API-Key": "test-m2m-key", "X-Correlation-Id": "corr-502"},
        )
    assert res_502.status_code == 502
    assert res_502.json()["detail"]["correlation_id"] == "corr-502"


def test_validate_s3_key_security():
    assert validate_s3_key("uploads/pdfs/tema1.pdf") == "uploads/pdfs/tema1.pdf"
    assert (
        validate_s3_key(
            "s3://mi-bucket/datasets/quimica/UD1/manifest.json",
            expected_bucket="mi-bucket",
        )
        == "datasets/quimica/UD1/manifest.json"
    )

    for bad_key in (
        "",
        "../uploads/pdfs/secret.pdf",
        "uploads/pdfs/../../etc/passwd",
        "uploads/pdfs/%2e%2e/secret.pdf",
        "uploads\\pdfs\\win.pdf",
        "private/other/file.pdf",
        "s3://otro-bucket/uploads/pdfs/a.pdf",
    ):
        with pytest.raises(ValueError):
            validate_s3_key(bad_key, expected_bucket="mi-bucket")


def test_migrate_qdrant_v2_dry_run_deterministic_id_and_content_hash_skip():
    rows = [
        {
            "documento_id": "doc-1",
            "tarjeta_id": "card-1",
            "asignatura": "quimica",
            "estado": "publicado",
            "s3_key": "uploads/pdfs/quimica-u1.pdf",
            "unidad": "Estequiometría",
            "contenido_markdown": "Un mol equivale a 6.022e23 partículas.",
        },
        {
            "documento_id": "doc-2",
            "tarjeta_id": "card-2",
            "asignatura": "quimica",
            "estado": "borrador",
            "s3_key": "uploads/pdfs/quimica-u2.pdf",
            "contenido_markdown": "Borrador que no debe indexarse.",
        },
        {
            "documento_id": "doc-3",
            "tarjeta_id": "card-3",
            "asignatura": "quimica",
            "estado": "publicado",
            "s3_key": "uploads/pdfs/../../evil.pdf",
            "contenido_markdown": "Ruta maliciosa.",
        },
    ]

    id_a = compute_deterministic_point_id("tarjeta", "card-1", 0)
    id_b = compute_deterministic_point_id("tarjeta", "card-1", 0)
    assert id_a == id_b

    candidates, skipped_drafts, invalid_s3, _ = build_candidates_from_records(rows)
    assert len(candidates) == 1
    assert candidates[0].point_id == id_a
    assert skipped_drafts == 1
    assert invalid_s3 == 1

    embedder = _StaticEmbedder(1024)
    repo = InMemoryVectorRepository()

    # Dry-run NO invoca el modelo de embeddings ni escribe en el repo
    dry_report = execute_migration(
        rows,
        collection="alquimia_ciencia_v2",
        apply=False,
        repo=repo,
        embedding_client=embedder,
    )
    assert dry_report.mode == "dry-run"
    assert dry_report.eligible == 1
    assert dry_report.skipped_drafts == 1
    assert dry_report.invalid_s3_key == 1
    assert dry_report.upserted == 0
    assert embedder.calls == 0

    # Apply primera vez: indexa 1 punto
    apply_1 = execute_migration(
        rows,
        collection="alquimia_ciencia_v2",
        apply=True,
        repo=repo,
        embedding_client=embedder,
    )
    assert apply_1.upserted == 1
    assert apply_1.skipped_unchanged == 0

    # Apply segunda vez: omite por content_hash + embed_hash idénticos (SKIP)
    apply_2 = execute_migration(
        rows,
        collection="alquimia_ciencia_v2",
        apply=True,
        repo=repo,
        embedding_client=embedder,
    )
    assert apply_2.upserted == 0
    assert apply_2.skipped_unchanged == 1


def test_numerical_unit_validation_remains_intact():
    ok, errors = validate_numerical_integrity(
        "La dosis diaria recomendada es de 90 mg y la glucemia es 5.5 mmol/L.",
        "Se recomienda 90 mg diarios.",
    )
    assert ok is True
    assert errors == []

    bad_ok, bad_errors = validate_numerical_integrity(
        "La dosis diaria recomendada es de 90 mg.",
        "Se recomienda 500 mg diarios.",
    )
    assert bad_ok is False
    assert any("500mg" in e for e in bad_errors)


def test_tokenize_scientific_terms_unicode_spanish_and_units():
    tokens_1 = tokenize_scientific_terms("Factores intrínsecos: pH, nutrición y niños")
    assert "intrinsecos" in tokens_1
    assert "ph" in tokens_1
    assert "nutricion" in tokens_1
    assert "niños" in tokens_1
    assert "intr" not in tokens_1
    assert "nsecos" not in tokens_1

    # Búsqueda insensible a tildes pero preservando 'ñ' (año != ano)
    assert tokenize_scientific_terms("pasteurización") == tokenize_scientific_terms("pasteurizacion")
    assert tokenize_scientific_terms("año") != tokenize_scientific_terms("ano")

    # Unidades científicas, decimales, rangos y porcentajes intactos
    tokens_2 = tokenize_scientific_terms("Pasteurización a 72 °C durante 15 s (95-99%)")
    assert "pasteurizacion" in tokens_2
    assert "72" in tokens_2
    assert "°c" in tokens_2
    assert "95-99%" in tokens_2

    tokens_3 = tokenize_scientific_terms("Ácido ascórbico: 90 mg/dL, 3.9 mmol/L y 15 µg de proteínas")
    assert "acido" in tokens_3
    assert "ascorbico" in tokens_3
    assert "mg/dl" in tokens_3
    assert "3.9" in tokens_3
    assert "mmol/l" in tokens_3
    assert "µg" in tokens_3
    assert "proteinas" in tokens_3


def test_chat_service_uses_qdrant_repo_from_settings_and_fails_closed(monkeypatch):
    import services.chat_service as chat_service

    monkeypatch.setattr(chat_service, "_default_vector_repo", None)
    monkeypatch.setattr(chat_service, "QDRANT_URL", "https://qdrant-test.example.io")
    monkeypatch.setattr(chat_service, "QDRANT_API_KEY", "dummy-key")
    monkeypatch.setattr(chat_service, "QDRANT_COLLECTION", "alquimia_ciencia_v2")
    monkeypatch.setattr(chat_service, "EMBEDDING_DIMENSION", 1024)

    repo = chat_service.get_default_vector_repo()
    assert isinstance(repo, QdrantVectorRepository)
    assert repo.url == "https://qdrant-test.example.io"
    assert repo.collection == "alquimia_ciencia_v2"
    assert repo.vector_size == 1024

    # Fail-closed: si falta QDRANT_URL o QDRANT_COLLECTION, NO cae a InMemoryVectorRepository
    monkeypatch.setattr(chat_service, "_default_vector_repo", None)
    monkeypatch.setattr(chat_service, "QDRANT_URL", "")
    with pytest.raises(EmbeddingUnavailableError):
        chat_service.get_default_vector_repo()


@pytest.mark.asyncio
async def test_stream_rag_tutor_uses_default_qdrant_repo_with_published_filter(monkeypatch):
    import services.chat_service as chat_service

    captured: dict[str, Any] = {}

    class _FakeQdrantRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=5,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            captured["query_text"] = query_text
            captured["filters"] = filters
            captured["include_drafts"] = include_drafts
            return [
                {
                    "id": "pub-1",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": "Las alteraciones intrínsecas incluyen pH y actividad de agua.",
                },
                {
                    "id": "draft-1",
                    "tenant_id": tenant_id or "default",
                    "estado": "borrador",
                    "contenido_markdown": "CONTENIDO DE BORRADOR PROHIBIDO",
                },
            ]

    async def fake_caller(provider, model, req):
        captured["source_context"] = req.source_context
        return {
            "text": "Según el material publicado, las alteraciones intrínsecas incluyen pH y actividad de agua.",
            "input_tokens": 15,
            "output_tokens": 15,
        }

    from services.llm_router import LLMRouter
    from services.observability import LangfuseObserver

    fake_router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    monkeypatch.setattr(chat_service, "get_default_vector_repo", lambda: _FakeQdrantRepo())
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.setattr(chat_service, "OPENAI_API_KEY", "")

    chunks = [
        chunk
        async for chunk in chat_service.stream_rag_tutor(
            "alteraciones intrínsecas de los alimentos",
            rama_cientifica="nutricion",
            router=fake_router,
            include_drafts=False,
            tenant_id="default",
        )
    ]
    full_text = "".join(
        json.loads(c[6:].strip()).get("token", "")
        for c in chunks
        if c.startswith("data: ") and not c.startswith("data: [DONE]")
    )
    assert captured["include_drafts"] is False
    assert captured["filters"] == {
        "tenant_id": "default",
        "rama_cientifica": "nutricion",
        "estado": "publicado",
    }
    assert "CONTENIDO DE BORRADOR PROHIBIDO" not in captured["source_context"]
    assert "alteraciones intrínsecas" in captured["source_context"]
    assert "CONTENIDO DE BORRADOR PROHIBIDO" not in full_text
    assert "alteraciones intrínsecas" in full_text


def test_index_document_matches_migrate_qdrant_v2_point_id_and_embed_hash(monkeypatch):
    import main as main_module
    import services.vector_repository as vr

    captured_records: list[HybridVectorRecord] = []

    class _FakeQdrant:
        def __init__(self, *args, **kwargs):
            self.collection = "alquimia_ciencia_v2"

        def ensure_collection(self):
            return None

        def upsert_chunk(self, record: HybridVectorRecord) -> bool:
            captured_records.append(record)
            return True

    monkeypatch.setattr(main_module, "EMBEDDING_MODEL", "bge-m3")
    monkeypatch.setattr(vr, "QdrantVectorRepository", _FakeQdrant)

    card_markdown = "## Tema 2\nContenido sobre proteínas."
    rows = [
        {
            "documento_id": "doc-10",
            "tarjeta_id": "card-10",
            "chunk_index": 0,
            "asignatura": "nutricion",
            "estado": "publicado",
            "contenido_markdown": card_markdown,
        }
    ]
    candidates, _, _, _ = build_candidates_from_records(rows, model_id="bge-m3")
    assert len(candidates) == 1

    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    client = TestClient(app)
    res = client.post(
        "/api/vector/index-document",
        headers={"X-API-Key": "test-m2m-key"},
        json={
            "documento_id": "doc-10",
            "tenant_id": "default",
            "owner_id": "owner-1",
            "asignatura_id": "asig-1",
            "asignatura": "nutricion",
            "estado": "publicado",
            "cards": [
                {"id": "card-9", "titulo": "Tema 1", "contenido": "Introducción general al tema.", "orden": 0},
                {"id": "card-10", "titulo": "Tema 2", "contenido": "Contenido sobre proteínas.", "orden": 1},
            ],
        },
    )
    assert res.status_code == 200
    assert res.json()["indexed"] == 2
    # La segunda tarjeta (idx=1) debe seguir usando chunk_index=0 y EMBEDDING_MODEL='bge-m3'
    second = captured_records[1]
    assert second.id == candidates[0].point_id
    assert second.embed_hash == candidates[0].embed_hash


def test_config_service_role_key_has_no_anon_fallback_and_fails_closed(monkeypatch):
    import importlib

    import config

    import dotenv

    monkeypatch.setattr(dotenv, "load_dotenv", lambda *args, **kwargs: False)
    monkeypatch.delenv("SUPABASE_SERVICE_ROLE_KEY", raising=False)
    monkeypatch.delenv("SUPABASE_SECRET_KEY", raising=False)
    monkeypatch.setenv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key-only")

    reloaded = importlib.reload(config)
    assert reloaded.SUPABASE_SERVICE_ROLE_KEY == ""
    assert reloaded.SUPABASE_ANON_KEY == "anon-key-only"
    with pytest.raises(RuntimeError, match="SUPABASE_SERVICE_ROLE_KEY"):
        reloaded.require_supabase_service_role_key()


def test_embedding_client_404_without_v1_gives_clear_hint():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"error": "not found"})

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        client = HttpEmbeddingClient(
            provider="openai_compat",
            base_url="http://127.0.0.1:11434",
            model="bge-m3",
            dimension=1024,
            http_client=http_client,
        )
        with pytest.raises(EmbeddingUnavailableError, match="/v1"):
            client.embed_query("glucemia")


def test_embedding_hash_model_id_decoupled_from_http_model_slug(monkeypatch):
    import json as _json

    import main as main_module
    import scripts.migrate_qdrant_v2 as migrate_module
    import services.vector_repository as vr

    captured_records: list[HybridVectorRecord] = []

    class _FakeQdrant:
        def __init__(self, *args, **kwargs):
            self.collection = "alquimia_ciencia_v2"

        def ensure_collection(self):
            return None

        def upsert_chunk(self, record: HybridVectorRecord) -> bool:
            captured_records.append(record)
            return True

    monkeypatch.setattr(vr, "QdrantVectorRepository", _FakeQdrant)

    card_markdown = "## Tema 1\nGlucemia en ayunas."
    content_hash = compute_content_hash(card_markdown)
    rows = [
        {
            "documento_id": "doc-hash-1",
            "tarjeta_id": "card-hash-1",
            "chunk_index": 0,
            "asignatura": "nutricion",
            "estado": "publicado",
            "contenido_markdown": card_markdown,
        }
    ]

    # (a) Sin EMBEDDING_HASH_MODEL_ID, el hash usa EMBEDDING_MODEL
    monkeypatch.setattr(main_module, "EMBEDDING_MODEL", "@cf/baai/bge-m3")
    monkeypatch.setattr(main_module, "EMBEDDING_HASH_MODEL_ID", None)
    monkeypatch.setattr(migrate_module, "EMBEDDING_MODEL", "@cf/baai/bge-m3")
    monkeypatch.setattr(migrate_module, "EMBEDDING_HASH_MODEL_ID", None)

    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    client = TestClient(app)
    res_a = client.post(
        "/api/vector/index-document",
        headers={"X-API-Key": "test-m2m-key"},
        json={
            "documento_id": "doc-hash-1",
            "tenant_id": "default",
            "owner_id": "owner-1",
            "asignatura_id": "asig-1",
            "asignatura": "nutricion",
            "estado": "publicado",
            "cards": [{"id": "card-hash-1", "titulo": "Tema 1", "contenido": "Glucemia en ayunas."}],
        },
    )
    assert res_a.status_code == 200
    expected_hash_a = compute_embed_hash(content_hash, model_id="@cf/baai/bge-m3")
    assert captured_records[-1].embed_hash == expected_hash_a

    candidates_a, _, _, _ = migrate_module.build_candidates_from_records(rows)
    assert candidates_a[0].embed_hash == expected_hash_a

    # (b) Con EMBEDDING_MODEL=@cf/baai/bge-m3 y EMBEDDING_HASH_MODEL_ID=bge-m3:
    #     payload HTTP envía @cf/baai/bge-m3 y el hash coincide con bge-m3
    monkeypatch.setattr(main_module, "EMBEDDING_HASH_MODEL_ID", "bge-m3")
    monkeypatch.setattr(migrate_module, "EMBEDDING_HASH_MODEL_ID", "bge-m3")

    seen_http_models: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = _json.loads(request.content.decode("utf-8"))
        seen_http_models.append(body["model"])
        return httpx.Response(
            200,
            json={"data": [{"index": 0, "embedding": [0.1] * 1024}]},
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as http_client:
        emb_client = HttpEmbeddingClient(
            provider="openai_compat",
            base_url="https://embeddings.example.com/v1",
            model="@cf/baai/bge-m3",
            dimension=1024,
            http_client=http_client,
        )
        emb_client.embed_query("glucemia")

    assert seen_http_models == ["@cf/baai/bge-m3"]

    res_b = client.post(
        "/api/vector/index-document",
        headers={"X-API-Key": "test-m2m-key"},
        json={
            "documento_id": "doc-hash-1",
            "tenant_id": "default",
            "owner_id": "owner-1",
            "asignatura_id": "asig-1",
            "asignatura": "nutricion",
            "estado": "publicado",
            "cards": [{"id": "card-hash-1", "titulo": "Tema 1", "contenido": "Glucemia en ayunas."}],
        },
    )
    assert res_b.status_code == 200
    expected_hash_b = compute_embed_hash(content_hash, model_id="bge-m3")
    assert captured_records[-1].embed_hash == expected_hash_b

    candidates_b, _, _, _ = migrate_module.build_candidates_from_records(rows)
    assert candidates_b[0].embed_hash == expected_hash_b


def test_qdrant_repository_rejects_empty_url():
    with pytest.raises(EmbeddingUnavailableError, match="QDRANT_URL"):
        QdrantVectorRepository(url="", collection="alquimia_ciencia_v2")


def test_config_qdrant_url_no_localhost_fallback_in_prod(monkeypatch):
    import importlib

    import config

    import dotenv

    monkeypatch.setattr(dotenv, "load_dotenv", lambda *args, **kwargs: False)
    monkeypatch.delenv("QDRANT_URL", raising=False)
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.setenv("ENVIRONMENT", "production")

    reloaded = importlib.reload(config)
    assert reloaded.QDRANT_URL == ""

    # Restaurar entorno local/test al recargar
    monkeypatch.setenv("ENVIRONMENT", "development")
    importlib.reload(config)

