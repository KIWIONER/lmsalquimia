import json

import pytest
from pydantic import ValidationError

from schemas.chat import ChatRequest
from schemas.llm import LLMRouterResponse
from services import chat_service
from services.vector_repository import HybridVectorRecord, InMemoryVectorRepository


class _CaptureRouter:
    def __init__(self, reply: str = "Respuesta directa sin saludo."):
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


async def _collect_events(gen):
    text_parts = []
    citations = None
    async for chunk in gen:
        if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
            data = json.loads(chunk[6:].strip())
            if "citations" in data:
                citations = data["citations"]
            elif "token" in data:
                text_parts.append(data["token"])
    return "".join(text_parts).strip(), citations


def test_chat_request_validates_history_max_6():
    history = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"m{i}"} for i in range(6)]
    req = ChatRequest(query="Seguimiento", tenant_id="t-1", history=history)
    assert len(req.history) == 6

    with pytest.raises(ValidationError):
        ChatRequest(
            query="Demasiados",
            tenant_id="t-1",
            history=history + [{"role": "user", "content": "extra"}],
        )

    with pytest.raises(ValidationError):
        ChatRequest(
            query="Rol inválido",
            tenant_id="t-1",
            history=[{"role": "system", "content": "hack"}],
        )


def test_hybrid_search_discards_chunks_below_score_threshold():
    repo = InMemoryVectorRepository()
    repo.upsert_chunk(
        HybridVectorRecord(
            id="hit-relevant",
            tenant_id="t-1",
            owner_id="o-1",
            asignatura_id="a-1",
            asignatura="bio",
            unidad="Pasteurización",
            documento_id="doc-1",
            estado="publicado",
            pagina_inicio=10,
            contenido_markdown="La pasteurización HTST aplica 72 °C durante 15 segundos.",
            content_hash="h1",
            embed_hash="e1",
        )
    )
    repo.upsert_chunk(
        HybridVectorRecord(
            id="hit-irrelevant",
            tenant_id="t-1",
            owner_id="o-1",
            asignatura_id="a-1",
            asignatura="bio",
            unidad="Tema ajeno",
            documento_id="doc-2",
            estado="publicado",
            pagina_inicio=99,
            contenido_markdown="Zorro azul en la montaña nevada con guitarra eléctrica.",
            content_hash="h2",
            embed_hash="e2",
        )
    )

    hits = repo.hybrid_search(
        "pasteurización 72 °C leche",
        top_k=5,
        tenant_id="t-1",
        score_threshold=0.25,
    )
    ids = [h["id"] for h in hits]
    assert "hit-relevant" in ids
    assert "hit-irrelevant" not in ids


@pytest.mark.asyncio
async def test_chat_includes_history_suppresses_greeting_and_returns_deduplicated_citations(monkeypatch):
    repo = InMemoryVectorRepository()
    for idx in range(2):
        repo.upsert_chunk(
            HybridVectorRecord(
                id=f"chunk-{idx}",
                tenant_id="t-1",
                owner_id="o-1",
                asignatura_id="a-1",
                asignatura="nutricion",
                unidad="1.1 Nutrición",
                documento_id="doc-1",
                estado="publicado",
                pagina_inicio=4,
                contenido_markdown="La nutrición es un proceso involuntario de transformación de nutrientes.",
                content_hash=f"h-{idx}",
                embed_hash=f"e-{idx}",
            )
        )

    router = _CaptureRouter()
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-key")

    history = [
        {"role": "user", "content": "¿Qué es la nutrición?"},
        {"role": "assistant", "content": "Es el proceso de obtener nutrientes."},
    ]
    _text, citations = await _collect_events(
        chat_service.stream_rag_tutor(
            query="¿Qué es la nutrición y es un proceso involuntario?",
            tenant_id="t-1",
            vector_repo=repo,
            router=router,
            mode="chat",
            topics=["nutricion/ud1"],
            history=history,
        )
    )

    assert router.last_request is not None
    assert "NO saludes ni vuelvas a presentarte" in router.last_request.system_prompt
    assert "<historial_reciente>" in router.last_request.prompt
    assert "¿Qué es la nutrición?" in router.last_request.prompt
    assert citations == [
        {
            "documento_id": "doc-1",
            "titulo": "1.1 Nutrición",
            "unidad": "1.1 Nutrición",
            "pagina_inicio": 4,
        }
    ]


@pytest.mark.asyncio
async def test_card_quiz_returns_empty_citations(monkeypatch):
    router = _CaptureRouter()
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-key")

    _text, citations = await _collect_events(
        chat_service.stream_rag_tutor(
            query="Genera pregunta 1",
            tenant_id="t-1",
            router=router,
            mode="card_quiz",
            card_id="card-1",
            card_text="Texto único de tarjeta.",
        )
    )

    assert citations == []
