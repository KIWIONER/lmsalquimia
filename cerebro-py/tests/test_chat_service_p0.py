import json

import pytest

from schemas.llm import LLMRouterRequest
from services import chat_service
from services.llm_router import LLMRouter
from services.observability import LangfuseObserver
from services.vector_repository import InMemoryVectorRepository


@pytest.mark.asyncio
async def test_stream_rag_tutor_no_prompt_leak_and_marks_fallback_on_llm_failure(monkeypatch):
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setattr(chat_service, "OPENAI_API_KEY", "fake-openai")

    test_observer = LangfuseObserver(public_key="", secret_key="")
    monkeypatch.setattr(chat_service, "default_observer", test_observer)

    async def always_fail(provider: str, model: str, req: LLMRouterRequest):
        raise RuntimeError(f"{provider} down (simulated)")

    async def fake_supabase_context(_query: str, *, tenant_id: str | None = None) -> str:
        assert tenant_id == "default"
        return ""

    monkeypatch.setattr(chat_service, "_fetch_supabase_context", fake_supabase_context)
    failing_router = LLMRouter(observer=test_observer, provider_caller=always_fail)
    repo = InMemoryVectorRepository()

    sentinel_query = "SECRETO_INTERNO_TEST EVALUACIÓN DE LA PREGUNTA 1 [[CORRECTA: B]]"
    chunks = []
    async for raw in chat_service.stream_rag_tutor(
        sentinel_query,
        session_id="sess-p0-test",
        user_id="user-p0-test",
        vector_repo=repo,
        router=failing_router,
        tenant_id="default",
    ):
        if raw.startswith("data: ") and not raw.startswith("data: [DONE]"):
            payload = json.loads(raw[6:].strip())
            if "token" in payload:
                chunks.append(payload["token"])

    full_text = "".join(chunks).strip()
    assert "Gema de Sabiduría" not in full_text
    assert "rigor científico y clínico" not in full_text
    assert "SECRETO_INTERNO_TEST" not in full_text
    assert "CORRECTA:" not in full_text
    assert "no está disponible temporalmente" in full_text

    assert len(test_observer.traces) == 1
    assert test_observer.traces[0]["fallback_used"] is True
    assert test_observer.traces[0]["provider"] == "unavailable"


def test_truncate_at_boundary_does_not_cut_mid_word():
    sample = "Primera frase completa. Segunda frase con la conexión entre la insulina y la glucosa."
    truncated = chat_service._truncate_at_boundary(sample, 48)
    assert truncated == "Primera frase completa."

    no_period = "Explicación extensa sobre la conexión entre la insulina y la glucosa en sangre"
    word_cut = chat_service._truncate_at_boundary(no_period, 42)
    assert not word_cut.endswith("in…")
    assert word_cut.endswith("…")
    assert word_cut == "Explicación extensa sobre la conexión…"
