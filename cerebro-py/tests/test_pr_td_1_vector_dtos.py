"""Tests unitarios PR-TD-1: contratos Pydantic estrictos en los 5 endpoints."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main
from schemas.vector import MAX_DELETE_CARD_IDS


@pytest.fixture
def api_client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    return TestClient(main.app)


def _headers() -> dict[str, str]:
    return {"X-API-Key": "test-m2m-key"}


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        (
            "/api/pdf/structure",
            {"tenant_id": "tenant-a", "pdf_url": "https://example.com/a.pdf", "extra": "nope"},
        ),
        (
            "/api/vector/set-estado",
            {"tenant_id": "tenant-a", "documento_id": "doc-1", "estado": "borrador", "extra": True},
        ),
        (
            "/api/vector/delete-document",
            {"tenant_id": "tenant-a", "documento_id": "doc-1", "extra": 1},
        ),
        (
            "/api/vector/delete-cards",
            {"tenant_id": "tenant-a", "tarjeta_ids": ["t1"], "extra": []},
        ),
        (
            "/api/vector/delete-asignatura",
            {"tenant_id": "tenant-a", "asignatura_id": "asig-1", "extra": {}},
        ),
    ],
)
def test_endpoints_reject_extra_fields_with_422(api_client: TestClient, path: str, payload: dict):
    res = api_client.post(path, headers=_headers(), json=payload)
    assert res.status_code == 422


@pytest.mark.parametrize(
    ("path", "payload"),
    [
        ("/api/pdf/structure", {"pdf_url": "https://example.com/a.pdf"}),
        ("/api/pdf/structure", {"tenant_id": "   ", "pdf_url": "https://example.com/a.pdf"}),
        ("/api/vector/set-estado", {"documento_id": "doc-1", "estado": "borrador"}),
        ("/api/vector/set-estado", {"tenant_id": "   ", "documento_id": "doc-1", "estado": "borrador"}),
        ("/api/vector/delete-document", {"documento_id": "doc-1"}),
        ("/api/vector/delete-document", {"tenant_id": "   ", "documento_id": "doc-1"}),
        ("/api/vector/delete-cards", {"tarjeta_ids": ["t1"]}),
        ("/api/vector/delete-cards", {"tenant_id": "   ", "tarjeta_ids": ["t1"]}),
        ("/api/vector/delete-asignatura", {"asignatura_id": "asig-1"}),
        ("/api/vector/delete-asignatura", {"tenant_id": "   ", "asignatura_id": "asig-1"}),
    ],
)
def test_endpoints_reject_missing_or_blank_tenant_id_with_422(
    api_client: TestClient, path: str, payload: dict
):
    res = api_client.post(path, headers=_headers(), json=payload)
    assert res.status_code == 422


def test_pdf_structure_limits_and_source_requirement(api_client: TestClient):
    # Sin pdf_url ni s3_key
    res_missing = api_client.post(
        "/api/pdf/structure",
        headers=_headers(),
        json={"tenant_id": "tenant-a"},
    )
    assert res_missing.status_code == 422

    # pdf_url > 2048 chars
    res_url_long = api_client.post(
        "/api/pdf/structure",
        headers=_headers(),
        json={"tenant_id": "tenant-a", "pdf_url": "https://example.com/" + ("a" * 2050)},
    )
    assert res_url_long.status_code == 422

    # s3_key > 512 chars
    res_s3_long = api_client.post(
        "/api/pdf/structure",
        headers=_headers(),
        json={"tenant_id": "tenant-a", "s3_key": "k" * 513},
    )
    assert res_s3_long.status_code == 422


def test_set_estado_limits_and_normalization(api_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    # documento_id > 128 chars
    res_long = api_client.post(
        "/api/vector/set-estado",
        headers=_headers(),
        json={"tenant_id": "tenant-a", "documento_id": "d" * 129, "estado": "borrador"},
    )
    assert res_long.status_code == 422

    # estado inválido
    res_invalid = api_client.post(
        "/api/vector/set-estado",
        headers=_headers(),
        json={"tenant_id": "tenant-a", "documento_id": "doc-1", "estado": "archivado"},
    )
    assert res_invalid.status_code == 422

    # Payload compatible con BFF (incluye asignatura_id y actor_user_id) y estado en mayúsculas
    class _FakeRepo:
        collection = "test_col"

        def set_estado_by_documento_id(self, documento_id, estado, *, tenant_id, owner_id=None):
            assert documento_id == "doc-1"
            assert estado == "borrador"
            assert tenant_id == "tenant-a"
            assert owner_id == "owner-1"

    monkeypatch.setattr(main, "_get_vector_repo", lambda: _FakeRepo())
    res_ok = api_client.post(
        "/api/vector/set-estado",
        headers=_headers(),
        json={
            "tenant_id": "tenant-a",
            "documento_id": "doc-1",
            "estado": " BORRADOR ",
            "owner_id": "owner-1",
            "asignatura_id": "asig-1",
            "actor_user_id": "user-1",
        },
    )
    assert res_ok.status_code == 200
    assert res_ok.json()["estado"] == "borrador"


def test_delete_cards_limits_and_bff_fields(api_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    # Exceso de tarjeta_ids (> MAX_DELETE_CARD_IDS)
    res_too_many = api_client.post(
        "/api/vector/delete-cards",
        headers=_headers(),
        json={
            "tenant_id": "tenant-a",
            "tarjeta_ids": [f"t-{i}" for i in range(MAX_DELETE_CARD_IDS + 1)],
        },
    )
    assert res_too_many.status_code == 422

    # ID individual demasiado largo (> 128 chars)
    res_id_long = api_client.post(
        "/api/vector/delete-cards",
        headers=_headers(),
        json={"tenant_id": "tenant-a", "tarjeta_ids": ["t" * 129]},
    )
    assert res_id_long.status_code == 422

    # Lista vacía sin documento_id
    res_empty = api_client.post(
        "/api/vector/delete-cards",
        headers=_headers(),
        json={"tenant_id": "tenant-a", "tarjeta_ids": ["   "]},
    )
    assert res_empty.status_code == 422

    # Payload compatible con BFF (incluye asignatura_id y actor_user_id)
    class _FakeRepo:
        collection = "test_col"

        def delete_by_tarjeta_ids(self, tarjeta_ids, *, tenant_id, owner_id=None):
            assert tarjeta_ids == ["card-1"]
            assert tenant_id == "tenant-a"
            assert owner_id == "owner-1"

    monkeypatch.setattr(main, "_get_vector_repo", lambda: _FakeRepo())
    res_ok = api_client.post(
        "/api/vector/delete-cards",
        headers=_headers(),
        json={
            "tenant_id": "tenant-a",
            "tarjeta_ids": ["card-1"],
            "owner_id": "owner-1",
            "asignatura_id": "asig-1",
            "actor_user_id": "user-1",
        },
    )
    assert res_ok.status_code == 200
    assert res_ok.json()["deleted_tarjeta_ids"] == 1
