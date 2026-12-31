import json

import pytest
from pydantic import ValidationError

from schemas.chat import ChatRequest
from schemas.llm import LLMRouterResponse
from services import chat_service


class _NoCallVectorRepo:
    def __init__(self):
        self.called = False

    def hybrid_search(self, *args, **kwargs):
        self.called = True
        raise AssertionError("hybrid_search NO debe llamarse en modos de tarjeta")


class _CaptureRouter:
    def __init__(self, reply: str = "Pregunta 1\na) Uno\nb) Dos\nc) Tres\nd) Cuatro"):
        self.reply = reply
        self.last_request = None

    async def generate(self, req, pre_reservation=None):
        self.last_request = req
        return LLMRouterResponse(
            content=self.reply,
            provider="mock",
            model="mock-1",
            input_tokens=10,
            output_tokens=10,
        )


async def _collect_stream(gen) -> str:
    tokens = []
    async for chunk in gen:
        if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
            tokens.append(json.loads(chunk[6:].strip()).get("token", ""))
    return "".join(tokens).strip()


def test_chat_request_validates_mode_and_card_fields():
    req = ChatRequest(
        query="Genera pregunta 1",
        tenant_id="tenant-a",
        mode="card_quiz",
        card_id="card-1",
        card_text="Contenido exclusivo de la tarjeta 1.",
    )
    assert req.mode == "card_quiz"
    assert req.card_id == "card-1"
    assert req.resolved_card_text == "Contenido exclusivo de la tarjeta 1."

    with pytest.raises(ValidationError):
        ChatRequest(query="Hola", tenant_id="tenant-a", mode="unknown_mode")

    with pytest.raises(ValidationError):
        ChatRequest(query="Hola", tenant_id="tenant-a", mode="card_quiz", card_text="x" * 12001)


@pytest.mark.asyncio
async def test_card_quiz_bypasses_qdrant_and_supabase_and_uses_only_card_text(monkeypatch):
    repo = _NoCallVectorRepo()
    router = _CaptureRouter()
    supabase_called = False

    async def _fail_supabase(*args, **kwargs):
        nonlocal supabase_called
        supabase_called = True
        raise AssertionError("_fetch_supabase_context NO debe llamarse en card_quiz")

    monkeypatch.setattr(chat_service, "_fetch_supabase_context", _fail_supabase)
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-key")

    output = await _collect_stream(
        chat_service.stream_rag_tutor(
            query="Genera la pregunta 1 de 3 del mini-test de esta tarjeta.",
            tenant_id="tenant-a",
            vector_repo=repo,
            router=router,
            mode="card_quiz",
            card_id="card-1",
            card_text="La pasteurización HTST de la leche aplica 72 °C durante 15 segundos.",
        )
    )

    assert repo.called is False
    assert supabase_called is False
    assert router.last_request is not None
    assert "72 °C durante 15 segundos" in router.last_request.source_context
    assert "MODO EVALUACIÓN DE TARJETA CERRADA" in router.last_request.system_prompt
    assert "[[CORRECTA: X]]" in router.last_request.system_prompt
    assert "Pregunta 1" in output


@pytest.mark.asyncio
async def test_card_quiz_with_empty_card_text_does_not_fall_back_to_global_rag(monkeypatch):
    repo = _NoCallVectorRepo()
    supabase_called = False

    async def _fail_supabase(*args, **kwargs):
        nonlocal supabase_called
        supabase_called = True
        raise AssertionError("_fetch_supabase_context NO debe llamarse con card_text vacío")

    monkeypatch.setattr(chat_service, "_fetch_supabase_context", _fail_supabase)

    output = await _collect_stream(
        chat_service.stream_rag_tutor(
            query="Genera mini-test",
            tenant_id="tenant-a",
            vector_repo=repo,
            mode="card_quiz",
            card_id="card-empty",
            card_text="   ",
        )
    )

    assert repo.called is False
    assert supabase_called is False
    assert "No hay contenido de tarjeta disponible" in output
