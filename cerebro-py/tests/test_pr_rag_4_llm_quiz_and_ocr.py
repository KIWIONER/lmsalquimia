import pytest

from schemas.llm import LLMRouterResponse
from schemas.quiz import QuizGenerationRequest
from services import quiz_service
from services.pdf_cleaner import assess_ocr_quality
from services.quiz_service import (
    LLMQuizPayload,
    QuizGenerationUnavailableError,
    generate_adaptive_quiz,
)


class _StubRouter:
    def __init__(self, response: LLMRouterResponse | None = None, error: Exception | None = None):
        self.response = response
        self.error = error
        self.last_req = None
        self.last_schema = None

    async def generate(self, req, response_schema=None):
        self.last_req = req
        self.last_schema = response_schema
        if self.error:
            raise self.error
        return self.response


@pytest.mark.asyncio
async def test_quiz_service_uses_llm_router_and_preserves_tenant_filter(monkeypatch):
    captured_urls = []

    class _FakeResp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    class _FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, headers=None):
            captured_urls.append(url)
            if "/rest/v1/documentos" in url:
                return _FakeResp(
                    200,
                    [{"id": "d-1", "nombre": "UD1", "carpeta": "nutricion", "estado": "publicado", "tenant_id": "t-alpha"}],
                )
            return _FakeResp(
                200,
                [{"id": "c-1", "titulo": "Pasteurización", "contenido": "La pasteurización HTST aplica 72 °C durante 15 segundos."}],
            )

    monkeypatch.setattr(quiz_service.httpx, "AsyncClient", lambda *a, **kw: _FakeClient())

    router = _StubRouter(
        response=LLMRouterResponse(
            content="{}",
            parsed_json={
                "questions": [
                    {
                        "id": "q-1",
                        "text": "¿Qué combinación tiempo-temperatura caracteriza la pasteurización HTST?",
                        "options": [
                            "72 °C durante 15 segundos.",
                            "63 °C durante 30 minutos.",
                            "135 °C durante 2 segundos.",
                            "55 °C durante 45 segundos.",
                        ],
                        "correctAnswer": 0,
                        "rationale": "La pasteurización HTST utiliza 72 °C durante 15 segundos.",
                        "hint": "Distingue HTST de LTLT y UHT.",
                    }
                ]
            },
            provider="gemini",
            model="gemini-3.5-flash-lite",
            schema_valid=True,
        )
    )

    req = QuizGenerationRequest(
        tenant_id="t-alpha",
        topics=["nutricion"],
        difficulty=5,
        numQuestions=1,
        mode="exam",
    )
    res = await generate_adaptive_quiz(req, router=router)

    assert res.success is True
    assert res.source == "llm_router:gemini"
    assert router.last_schema is LLMQuizPayload
    assert "72 °C durante 15 segundos" in router.last_req.source_context
    assert any("tenant_id=eq.t-alpha" in u and "estado=eq.publicado" in u for u in captured_urls)


@pytest.mark.asyncio
async def test_quiz_service_fails_explicitly_on_llm_error_or_invalid_schema():
    req = QuizGenerationRequest(tenant_id="t-1", topics=["nutricion"], numQuestions=2)
    cards = [{"titulo": "Nutrición", "contenido": "Proceso involuntario de transformación de nutrientes."}]

    failing_router = _StubRouter(error=RuntimeError("provider timeout"))
    with pytest.raises(QuizGenerationUnavailableError):
        await generate_adaptive_quiz(req, router=failing_router, cards_override=cards)

    invalid_router = _StubRouter(
        response=LLMRouterResponse(
            content="texto no json",
            parsed_json={"questions": [{"id": "bad"}]},
            provider="gemini",
            model="gemini-3.5-flash-lite",
            schema_valid=False,
        )
    )
    with pytest.raises(QuizGenerationUnavailableError):
        await generate_adaptive_quiz(req, router=invalid_router, cards_override=cards)


def test_assess_ocr_quality_flags_corrupt_text_and_passes_clean_text():
    corrupt = (
        "La nutrición se puede definir como LEO conjunto de procesos mediante los cuales "
        "el ser humano ingire alimentos. Se trata de un proceso involuntario y, ya que después, no educable."
    )
    corrupt_res = assess_ocr_quality(corrupt)
    assert corrupt_res["needs_review"] is True
    assert corrupt_res["score"] < 0.75
    assert "unexpected_mid_sentence_caps" in corrupt_res["reasons"]
    assert "ocr_glitch_tokens" in corrupt_res["reasons"]

    clean = (
        "La pasteurización HTST de la leche se realiza a 72 °C durante 15 segundos para "
        "reducir microorganismos patógenos conservando las propiedades nutricionales."
    )
    clean_res = assess_ocr_quality(clean)
    assert clean_res["needs_review"] is False
    assert clean_res["score"] == 1.0
    assert clean_res["reasons"] == []
