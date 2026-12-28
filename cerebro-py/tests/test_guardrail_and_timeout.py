from typing import Any, Dict, List

import pytest

from schemas.llm import LLMRouterRequest
from services import llm_router
from services.llm_router import LLMRouter
from services.observability import LangfuseObserver


@pytest.mark.asyncio
async def test_guardrail_allows_user_question_figure_when_negated_with_rag_context():
    async def fake_caller(provider: str, model: str, req: LLMRouterRequest) -> Dict[str, Any]:
        return {
            "text": "No, 60 °C no es suficiente. Según el texto se requiere pasteurizar a 72 °C.",
            "input_tokens": 20,
            "output_tokens": 18,
        }

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )
    res = await router.generate(
        LLMRouterRequest(
            prompt="<contexto_rag>72 °C</contexto_rag><pregunta_usuario>¿Se pasteuriza a 60 °C?</pregunta_usuario>",
            source_context="La pasteurización HTST requiere 72 °C durante 15 segundos.",
            user_query="¿Es suficiente calentar la leche a 60 °C para pasteurizarla?",
        )
    )

    assert res.guardrail_passed is True
    assert res.guardrail_errors == []
    assert "72 °C" in res.content


@pytest.mark.asyncio
async def test_guardrail_still_blocks_figure_absent_from_context_and_question():
    async def fake_caller(provider: str, model: str, req: LLMRouterRequest) -> Dict[str, Any]:
        return {
            "text": "Se requieren 72 °C o tomar 5000 mg de suplemento.",
            "input_tokens": 20,
            "output_tokens": 15,
        }

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )
    res = await router.generate(
        LLMRouterRequest(
            prompt="¿Se pasteuriza a 60 °C?",
            source_context="La pasteurización HTST requiere 72 °C durante 15 segundos.",
            user_query="¿Es suficiente calentar la leche a 60 °C para pasteurizarla?",
        )
    )

    assert res.guardrail_passed is False
    assert any("5000mg" in err for err in res.guardrail_errors)
    assert "bloqueada por seguridad científica" in res.content


@pytest.mark.asyncio
async def test_cloudflare_uses_dedicated_timeout_env(monkeypatch):
    monkeypatch.setattr(llm_router, "CLOUDFLARE_ACCOUNT_ID", "acc-test")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_API_TOKEN", "tok-test")
    monkeypatch.setattr(llm_router, "CLOUDFLARE_LLM_TIMEOUT_S", 9.0)
    monkeypatch.setattr(llm_router, "LLM_REQUEST_TIMEOUT_S", 5.2)

    seen_timeouts: List[float] = []

    class FakeResponse:
        status_code = 200

        def json(self) -> Dict[str, Any]:
            return {
                "choices": [{"message": {"content": "Respuesta OK."}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 3},
            }

    class FakeAsyncClient:
        def __init__(self, timeout: float) -> None:
            seen_timeouts.append(timeout)

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def post(self, url: str, headers=None, json=None):
            return FakeResponse()

    monkeypatch.setattr(llm_router.httpx, "AsyncClient", FakeAsyncClient)

    router = LLMRouter(
        provider_chain=[("cloudflare", "@cf/google/gemma-4-26b-a4b-it")],
        observer=LangfuseObserver(public_key="", secret_key=""),
    )
    res = await router.generate(LLMRouterRequest(prompt="Test"))

    assert res.provider == "cloudflare"
    assert seen_timeouts == [9.0]
