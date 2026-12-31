import json
from typing import Any, Dict, List
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from main import app
from schemas.llm import LLMRouterRequest
from services import chat_service
from services.llm_router import LLMRouter
from services.observability import LangfuseObserver


@pytest.mark.asyncio
async def test_stream_rag_tutor_injects_active_unit_in_system_prompt_and_scopes_qdrant(monkeypatch):
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")

    calls: List[Dict[str, Any]] = []
    captured_req: Dict[str, Any] = {}

    class _FakeRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=3,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            calls.append({"filters": dict(filters or {}), "include_drafts": include_drafts})
            if filters and filters.get("asignatura") == "alimentacion-equilibrada":
                return [
                    {
                        "id": "ud1-1",
                        "tenant_id": tenant_id or "default",
                        "estado": "publicado",
                        "contenido_markdown": "UD1 Conceptos básicos de alimentación equilibrada.",
                    }
                ]
            return [
                {
                    "id": "ud2-decoy",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": "Unidad 2: contenido distinto.",
                }
            ]

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        captured_req["system_prompt"] = req.system_prompt
        captured_req["prompt"] = req.prompt
        captured_req["source_context"] = req.source_context
        return {
            "text": "Estamos en Alimentación Equilibrada, UD1 Conceptos Básicos.",
            "input_tokens": 25,
            "output_tokens": 12,
        }

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    chunks = [
        chunk
        async for chunk in chat_service.stream_rag_tutor(
            "¿en qué asignatura estamos ahora mismo?",
            topics=[
                "alimentacion-equilibrada/ud1-conceptos-basicos",
                "Alimentación Equilibrada",
                "UD1 Conceptos Básicos",
            ],
            vector_repo=_FakeRepo(),
            router=router,
            include_drafts=False,
            tenant_id="default",
        )
    ]
    full_text = "".join(
        json.loads(c[6:].strip()).get("token", "")
        for c in chunks
        if c.startswith("data: ") and not c.startswith("data: [DONE]")
    )
    citation_events = [
        json.loads(c[6:].strip())["citations"]
        for c in chunks
        if c.startswith("data: ") and not c.startswith("data: [DONE]") and "citations" in json.loads(c[6:].strip())
    ]
    assert len(citation_events) == 1
    assert isinstance(citation_events[0], list)

    assert len(calls) == 1
    assert calls[0]["filters"] == {
        "tenant_id": "default",
        "estado": "publicado",
        "asignatura": "alimentacion-equilibrada",
    }
    assert "ud1" in captured_req["system_prompt"].lower()
    assert "alimentacion equilibrada" in captured_req["system_prompt"].lower()
    assert "UD1 Conceptos Básicos" in captured_req["system_prompt"]
    assert "alimentacion-equilibrada/ud1-conceptos-basicos" not in captured_req["prompt"]
    assert "Unidad 2" not in captured_req["source_context"]
    assert "UD1" in full_text


@pytest.mark.asyncio
async def test_stream_rag_tutor_soft_falls_back_to_global_search_when_scoped_returns_empty(monkeypatch):
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")
    calls: List[Dict[str, Any]] = []

    class _EmptyScopedRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=3,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            calls.append(dict(filters or {}))
            if filters and filters.get("asignatura"):
                return []
            return [
                {
                    "id": "global-1",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": "Contenido global de respaldo.",
                }
            ]

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        return {"text": "Respuesta OK.", "input_tokens": 10, "output_tokens": 4}

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    _ = [
        c
        async for c in chat_service.stream_rag_tutor(
            "pregunta",
            topics=["alimentacion-equilibrada/ud1-conceptos-basicos"],
            vector_repo=_EmptyScopedRepo(),
            router=router,
            include_drafts=False,
            tenant_id="default",
        )
    ]

    assert len(calls) == 1
    assert calls[0] == {
        "tenant_id": "default",
        "estado": "publicado",
        "asignatura": "alimentacion-equilibrada",
    }


def test_chat_endpoint_forwards_topics_to_stream_rag_tutor(monkeypatch):
    monkeypatch.setenv("ALQUIMIA_BACKEND_API_KEY", "test-m2m-key")
    captured: Dict[str, Any] = {}

    async def fake_stream(query, **kwargs):
        captured["query"] = query
        captured.update(kwargs)
        yield f"data: {json.dumps({'token': 'ok'})}\n\n"
        yield "data: [DONE]\n\n"

    with patch("main.stream_rag_tutor", side_effect=fake_stream):
        client = TestClient(app)
        res = client.post(
            "/api/chat",
            headers={"X-API-Key": "test-m2m-key"},
            json={
                "query": "¿en qué asignatura estamos?",
                "tenant_id": "default",
                "topics": ["alimentacion-equilibrada/ud1-conceptos-basicos"],
            },
        )

    assert res.status_code == 200
    assert captured["topics"] == ["alimentacion-equilibrada/ud1-conceptos-basicos"]
    assert captured["include_drafts"] is False
