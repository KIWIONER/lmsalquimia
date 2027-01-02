import pytest
from fastapi.testclient import TestClient

from main import app
from services.chat_service import _escape_postgrest_like
from services.url_security import validate_safe_pdf_url
from services.vector_repository import InMemoryVectorRepository

client = TestClient(app)


@pytest.fixture(autouse=True)
def _reset_ais_local_fallback():
    mw = getattr(app, "middleware_stack", None)
    seen: set[int] = set()
    while mw is not None and id(mw) not in seen:
        seen.add(id(mw))
        limiter = getattr(mw, "_local_limiter", None)
        if limiter is not None and hasattr(limiter, "reset"):
            limiter.reset()
        mw = getattr(mw, "app", None)
    yield


def test_m2m_auth_rejects_missing_or_invalid_key(monkeypatch):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "super-secret-backend-key-32-chars")
    res = client.post("/api/chat", json={"query": "hola"})
    assert res.status_code == 401

    res_wrong = client.post(
        "/api/chat",
        json={"query": "hola"},
        headers={"X-API-Key": "wrong-key"},
    )
    assert res_wrong.status_code == 401


def test_m2m_auth_accepts_valid_x_api_key_and_bearer(monkeypatch):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "super-secret-backend-key-32-chars")
    monkeypatch.setattr(
        "services.chat_service.get_default_vector_repo",
        lambda: InMemoryVectorRepository(),
    )

    async def _empty_supabase_context(_query: str, *, tenant_id: str | None = None) -> str:
        assert tenant_id == "default"
        return ""

    monkeypatch.setattr(
        "services.chat_service._fetch_supabase_context",
        _empty_supabase_context,
    )
    res = client.post(
        "/api/chat",
        json={"query": "nutricion", "tenant_id": "default"},
        headers={"X-API-Key": "super-secret-backend-key-32-chars"},
    )
    assert res.status_code == 200

    res_bearer = client.post(
        "/api/chat",
        json={"query": "nutricion", "tenant_id": "default"},
        headers={"Authorization": "Bearer super-secret-backend-key-32-chars"},
    )
    assert res_bearer.status_code == 200

    res_missing_tenant = client.post(
        "/api/chat",
        json={"query": "nutricion"},
        headers={"X-API-Key": "super-secret-backend-key-32-chars"},
    )
    assert res_missing_tenant.status_code in (400, 422)


def test_ssrf_blocks_http_and_private_ips(monkeypatch):
    monkeypatch.setattr(
        "services.url_security._get_allowed_pdf_domains",
        lambda: ["localhost", "127.0.0.1", "169.254.169.254", "example.com"],
    )
    with pytest.raises(ValueError, match="https://"):
        validate_safe_pdf_url("http://example.com/test.pdf")

    with pytest.raises(ValueError, match="privada o reservada"):
        validate_safe_pdf_url("https://127.0.0.1/test.pdf")

    with pytest.raises(ValueError, match="privada o reservada"):
        validate_safe_pdf_url("https://169.254.169.254/latest/meta-data")


def test_escape_postgrest_like():
    raw = "vitamina%*(c),\\"
    escaped = _escape_postgrest_like(raw)
    assert escaped == "vitamina\\%\\*\\(c\\)\\,\\\\"
