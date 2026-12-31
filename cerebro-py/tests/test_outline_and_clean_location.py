import json
from typing import Any, Dict, List
from unittest.mock import AsyncMock, patch

import pytest

from schemas.llm import LLMRouterRequest
from services import chat_service
from services.llm_router import LLMRouter
from services.observability import LangfuseObserver


def test_format_active_location_excludes_raw_slug():
    loc = chat_service._format_active_location(
        [
            "alimentacion-equilibrada/ud1-conceptos-basicos",
            "Alimentación Equilibrada",
            "UD1 Conceptos Básicos",
        ]
    )

    assert "slug=" not in loc
    assert "alimentacion-equilibrada/ud1-conceptos-basicos" not in loc
    assert "asignatura='Alimentacion Equilibrada'" in loc
    assert "unidad='UD1 Conceptos Basicos'" in loc
    assert "Alimentación Equilibrada" in loc
    assert "UD1 Conceptos Básicos" in loc


def test_format_active_location_single_topic_excludes_raw_slug():
    loc = chat_service._format_active_location(["nutricion-clinica"])

    assert "slug=" not in loc
    assert "nutricion-clinica" not in loc
    assert "tema='Nutricion Clinica'" in loc


@pytest.mark.asyncio
async def test_outline_query_uses_supabase_ordered_cards_and_max_tokens_900(monkeypatch):
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setattr(chat_service, "SUPABASE_URL", "https://example.supabase.co")

    repo_calls: List[Dict[str, Any]] = []
    captured_req: Dict[str, Any] = {}
    captured_urls: List[str] = []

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
            repo_calls.append({"query": query_text, "top_k": top_k})
            return []

    class _FakeResponse:
        status_code = 200

        def json(self):
            return [
                {
                    "titulo": "Macronutrientes",
                    "contenido": "Hidratos, proteínas y lípidos.",
                    "orden": 2,
                    "documentos": {
                        "id": "doc-ud1",
                        "nombre": "UD1 Conceptos básicos",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "publicado",
                    },
                },
                {
                    "titulo": "Introducción",
                    "contenido": "Bases de la alimentación equilibrada.",
                    "orden": 1,
                    "documentos": {
                        "id": "doc-ud1",
                        "nombre": "UD1 Conceptos básicos",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "publicado",
                    },
                },
                {
                    "titulo": "Borrador oculto",
                    "contenido": "No debe aparecer.",
                    "orden": 3,
                    "documentos": {
                        "id": "doc-draft",
                        "nombre": "UD1 Conceptos básicos",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "borrador",
                    },
                },
            ]

    async def fake_get(self, url, headers=None):
        captured_urls.append(url)
        return _FakeResponse()

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        captured_req["max_tokens"] = req.max_tokens
        captured_req["system_prompt"] = req.system_prompt
        captured_req["source_context"] = req.source_context
        return {
            "text": "- 1. Introducción\n- 2. Macronutrientes",
            "input_tokens": 40,
            "output_tokens": 20,
        }

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    with patch.object(chat_service, "_get_supabase_headers", return_value={"apikey": "k"}), patch(
        "services.chat_service.httpx.AsyncClient.get",
        new=fake_get,
    ):
        chunks = [
            c
            async for c in chat_service.stream_rag_tutor(
                "puedes hacer un esquema del tema entero?",
                topics=["alimentacion-equilibrada/ud1-conceptos-basicos"],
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

    assert len(captured_urls) == 1
    assert "order=orden.asc" in captured_urls[0]
    assert "documentos.estado=eq.publicado" in captured_urls[0]
    assert "documentos.carpeta=eq.alimentacion-equilibrada" in captured_urls[0]
    assert repo_calls == []
    assert captured_req["max_tokens"] == 900
    assert "slug=" not in captured_req["system_prompt"]
    assert "no menciones slugs internos" in captured_req["system_prompt"].lower()
    assert "bullets estructurados y concisos" in captured_req["system_prompt"].lower()
    assert "1. Introducción:" in captured_req["source_context"]
    assert "2. Macronutrientes:" in captured_req["source_context"]
    assert "Borrador oculto" not in captured_req["source_context"]
    assert "Introducción" in full_text


@pytest.mark.asyncio
async def test_outline_query_falls_back_to_rag_when_supabase_empty(monkeypatch):
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")

    repo_calls: List[Dict[str, Any]] = []
    captured_req: Dict[str, Any] = {}

    class _FallbackRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=3,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            repo_calls.append({"top_k": top_k, "filters": dict(filters or {})})
            return [
                {
                    "id": "rag-1",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": "Fragmento RAG de respaldo.",
                }
            ]

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        captured_req["max_tokens"] = req.max_tokens
        captured_req["source_context"] = req.source_context
        return {"text": "- Punto de respaldo", "input_tokens": 12, "output_tokens": 6}

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    with patch.object(
        chat_service,
        "_fetch_unit_outline_from_supabase",
        new=AsyncMock(return_value=""),
    ) as mock_outline:
        _ = [
            c
            async for c in chat_service.stream_rag_tutor(
                "puedes hacer un esquema del tema entero?",
                topics=["alimentacion-equilibrada/ud1-conceptos-basicos"],
                vector_repo=_FallbackRepo(),
                router=router,
                include_drafts=False,
                tenant_id="default",
            )
        ]

    mock_outline.assert_awaited_once()
    assert len(repo_calls) == 1
    assert repo_calls[0]["top_k"] == 3
    assert captured_req["max_tokens"] == 900
    assert "Fragmento RAG de respaldo." in captured_req["source_context"]


@pytest.mark.asyncio
async def test_normal_chat_uses_max_tokens_640_and_skips_outline_fetch(monkeypatch):
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")
    captured_req: Dict[str, Any] = {}

    class _NormalRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=3,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            return [
                {
                    "id": "rag-normal",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": "La fibra favorece la salud intestinal.",
                }
            ]

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        captured_req["max_tokens"] = req.max_tokens
        return {"text": "Respuesta breve.", "input_tokens": 10, "output_tokens": 5}

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    with patch.object(
        chat_service,
        "_fetch_unit_outline_from_supabase",
        new=AsyncMock(return_value="NO DEBE USARSE"),
    ) as mock_outline:
        _ = [
            c
            async for c in chat_service.stream_rag_tutor(
                "¿qué es la fibra?",
                topics=["alimentacion-equilibrada/ud1-conceptos-basicos"],
                vector_repo=_NormalRepo(),
                router=router,
                include_drafts=False,
                tenant_id="default",
            )
        ]

    mock_outline.assert_not_awaited()
    assert captured_req["max_tokens"] == 640


@pytest.mark.asyncio
async def test_pasame_el_indice_del_tema_entero_matches_dotted_doc_name_and_skips_hybrid_search(
    monkeypatch,
):
    """Regresión prod: 'UD1.Conceptos basicos' (con punto) debe hacer match y devolver el índice real sin hybrid_search."""
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setattr(chat_service, "SUPABASE_URL", "https://example.supabase.co")

    repo_calls: List[Dict[str, Any]] = []
    captured_req: Dict[str, Any] = {}

    class _SpyRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=3,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            repo_calls.append({"query": query_text, "top_k": top_k})
            return [
                {
                    "id": "decoy-indice",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": "Índice de saturación de transferrina",
                }
            ]

    class _FakeResponse:
        status_code = 200

        def json(self):
            return [
                {
                    "titulo": "5. Bibliografía",
                    "contenido": "Referencias básicas.",
                    "orden": 5,
                    "documentos": {
                        "id": "doc-ud1",
                        "nombre": "UD1.Conceptos basicos",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "publicado",
                    },
                },
                {
                    "titulo": "4. Codex Alimentariaus",
                    "contenido": "Normas alimentarias internacionales.",
                    "orden": 4,
                    "documentos": {
                        "id": "doc-ud1",
                        "nombre": "UD1.Conceptos basicos",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "publicado",
                    },
                },
                {
                    "titulo": "Índice de saturación de transferrina",
                    "contenido": "Tarjeta de otra unidad.",
                    "orden": 1,
                    "documentos": {
                        "id": "doc-ud5",
                        "nombre": "UD5.Valoracion nutricional",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "publicado",
                    },
                },
                {
                    "titulo": "1. Alimentación y Nutrición",
                    "contenido": "Definiciones esenciales.",
                    "orden": 1,
                    "documentos": {
                        "id": "doc-ud1",
                        "nombre": "UD1.Conceptos basicos",
                        "carpeta": "alimentacion-equilibrada",
                        "estado": "publicado",
                    },
                },
            ]

    async def fake_get(self, url, headers=None):
        return _FakeResponse()

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        captured_req["source_context"] = req.source_context
        captured_req["max_tokens"] = req.max_tokens
        return {
            "text": "Índice:\n1. Alimentación y Nutrición\n4. Codex Alimentariaus\n5. Bibliografía",
            "input_tokens": 30,
            "output_tokens": 18,
        }

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    with patch.object(chat_service, "_get_supabase_headers", return_value={"apikey": "k"}), patch(
        "services.chat_service.httpx.AsyncClient.get",
        new=fake_get,
    ):
        _ = [
            c
            async for c in chat_service.stream_rag_tutor(
                "pasame el indice del tema entero",
                topics=["alimentacion-equilibrada/ud1-conceptos-basicos"],
                vector_repo=_SpyRepo(),
                router=router,
                include_drafts=False,
                tenant_id="default",
            )
        ]

    assert repo_calls == []
    assert captured_req["max_tokens"] == 900
    assert "4. Codex Alimentariaus" in captured_req["source_context"]
    assert "5. Bibliografía" in captured_req["source_context"]
    assert "transferrina" not in captured_req["source_context"].lower()


@pytest.mark.asyncio
async def test_stream_rag_tutor_truncates_oversized_context_without_validation_error(monkeypatch):
    """Regresión prod 14:46:10Z: contexto >20.000 chars no debe lanzar ValidationError (max_length=16000)."""
    monkeypatch.setattr(chat_service, "GEMINI_API_KEY", "fake-gemini")

    huge_context = ("## RACIONES Y MACRONUTRIENTES\nContenido extenso sobre nutrición clínica. " * 400)
    assert len(huge_context) > 20000
    user_question = "¿Cuáles son los principios clave de las raciones?"
    captured_req: Dict[str, Any] = {}

    class _HugeRepo:
        def hybrid_search(
            self,
            query_text,
            top_k=3,
            filters=None,
            include_drafts=False,
            tenant_id=None,
            asignatura_id=None,
        ):
            return [
                {
                    "id": "huge-1",
                    "tenant_id": tenant_id or "default",
                    "estado": "publicado",
                    "contenido_markdown": huge_context,
                }
            ]

    async def fake_caller(provider: str, model: str, req: LLMRouterRequest):
        captured_req["prompt"] = req.prompt
        captured_req["system_prompt"] = req.system_prompt
        captured_req["source_context"] = req.source_context
        return {"text": "Resumen válido dentro del límite.", "input_tokens": 500, "output_tokens": 20}

    router = LLMRouter(
        observer=LangfuseObserver(public_key="", secret_key=""),
        provider_caller=fake_caller,
    )

    chunks = [
        c
        async for c in chat_service.stream_rag_tutor(
            user_question,
            topics=["alimentacion-equilibrada/ud1-conceptos-basicos"],
            vector_repo=_HugeRepo(),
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

    assert "no está disponible temporalmente" not in full_text
    assert len(captured_req["prompt"]) <= 16000
    assert user_question in captured_req["prompt"]
    assert "</pregunta_usuario>" in captured_req["prompt"]
    assert "## RACIONES Y MACRONUTRIENTES" in captured_req["prompt"]
    assert len(captured_req["source_context"]) < len(huge_context)


