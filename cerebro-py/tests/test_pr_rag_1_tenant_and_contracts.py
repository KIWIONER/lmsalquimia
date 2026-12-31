import pytest
from pydantic import ValidationError

from schemas.chat import ChatRequest
from schemas.quiz import QuizGenerationRequest
from services import chat_service, quiz_service


class _FakeResponse:
    def __init__(self, status_code: int, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class _FakeAsyncClient:
    def __init__(self, handler, *args, **kwargs):
        self._handler = handler

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, headers=None):
        return self._handler(url, headers)


def test_quiz_request_contract_rejects_invalid_payloads():
    with pytest.raises(ValidationError):
        QuizGenerationRequest(tenant_id="", topics=["ud1"])

    with pytest.raises(ValidationError):
        QuizGenerationRequest(tenant_id="   ", topics=["ud1"])

    with pytest.raises(ValidationError):
        QuizGenerationRequest(tenant_id="t-1", numQuestions=26, topics=["ud1"])

    with pytest.raises(ValidationError):
        QuizGenerationRequest(tenant_id="t-1", mode="invalid", topics=["ud1"])

    with pytest.raises(ValidationError):
        QuizGenerationRequest(tenant_id="t-1", topics=["ud1"], extraField="nope")

    valid = QuizGenerationRequest(tenant_id="t-1", topics=["ud1"], numQuestions=25, mode="exam")
    assert valid.tenant_id == "t-1"
    assert valid.numQuestions == 25
    assert valid.mode == "exam"


def test_chat_request_contract_rejects_invalid_payloads():
    with pytest.raises(ValidationError):
        ChatRequest(query="Hola", tenant_id="")

    with pytest.raises(ValidationError):
        ChatRequest(query="   ", tenant_id="t-1")

    with pytest.raises(ValidationError):
        ChatRequest(query="Hola", tenant_id="t-1", forged="bad")

    valid = ChatRequest(chatInput="¿Qué es el ATP?", tenant_id="t-1", topics=["bio/ud1"])
    assert valid.resolved_query == "¿Qué es el ATP?"
    assert valid.resolved_tenant_id == "t-1"
    assert valid.resolved_topics == ["bio/ud1"]


@pytest.mark.asyncio
async def test_quiz_service_fails_closed_without_tenant_id():
    with pytest.raises(ValueError, match="tenant_id"):
        await quiz_service.fetch_cards_for_topics(["bioquimica"], tenant_id="")


@pytest.mark.asyncio
async def test_quiz_service_filters_by_tenant_and_published_only(monkeypatch):
    captured_urls = []

    def handler(url, headers):
        captured_urls.append(url)
        if "/rest/v1/documentos" in url:
            return _FakeResponse(
                200,
                [
                    {"id": "d-ok", "nombre": "Tema 1", "carpeta": "bio", "estado": "publicado", "tenant_id": "tenant-a"},
                    {"id": "d-draft", "nombre": "Tema 2", "carpeta": "bio", "estado": "borrador", "tenant_id": "tenant-a"},
                    {"id": "d-other", "nombre": "Tema 3", "carpeta": "bio", "estado": "publicado", "tenant_id": "tenant-b"},
                ],
            )
        return _FakeResponse(200, [{"id": "c-1", "titulo": "ATP", "contenido": "Energía celular", "orden": 0}])

    monkeypatch.setattr(quiz_service.httpx, "AsyncClient", lambda *a, **kw: _FakeAsyncClient(handler))

    cards = await quiz_service.fetch_cards_for_topics(["bio"], tenant_id="tenant-a")
    assert len(cards) == 1
    assert any("estado=eq.publicado" in u and "tenant_id=eq.tenant-a" in u for u in captured_urls)
    cards_url = next(u for u in captured_urls if "/rest/v1/tarjetas" in u)
    assert "d-ok" in cards_url
    assert "d-draft" not in cards_url
    assert "d-other" not in cards_url


@pytest.mark.asyncio
async def test_chat_supabase_fallback_fails_closed_without_tenant(monkeypatch):
    called = False

    def handler(url, headers):
        nonlocal called
        called = True
        return _FakeResponse(200, [])

    monkeypatch.setattr(chat_service.httpx, "AsyncClient", lambda *a, **kw: _FakeAsyncClient(handler))
    result = await chat_service._fetch_supabase_context("nutricion", tenant_id="")
    assert result == ""
    assert called is False


@pytest.mark.asyncio
async def test_chat_supabase_fallback_filters_by_tenant_and_published(monkeypatch):
    captured_urls = []

    def handler(url, headers):
        captured_urls.append(url)
        return _FakeResponse(
            200,
            [
                {"contenido": "Contenido válido tenant-a", "documentos": {"estado": "publicado", "tenant_id": "tenant-a"}},
                {"contenido": "Fuga tenant-b", "documentos": {"estado": "publicado", "tenant_id": "tenant-b"}},
                {"contenido": "Borrador tenant-a", "documentos": {"estado": "borrador", "tenant_id": "tenant-a"}},
            ],
        )

    monkeypatch.setattr(chat_service, "_get_supabase_headers", lambda: {"apikey": "test"})
    monkeypatch.setattr(chat_service.httpx, "AsyncClient", lambda *a, **kw: _FakeAsyncClient(handler))

    result = await chat_service._fetch_supabase_context("proteina", tenant_id="tenant-a")
    assert result == "Contenido válido tenant-a"
    assert "Fuga tenant-b" not in result
    assert "Borrador tenant-a" not in result
    assert captured_urls
    assert "documentos.tenant_id=eq.tenant-a" in captured_urls[0]
    assert "documentos.estado=eq.publicado" in captured_urls[0]
