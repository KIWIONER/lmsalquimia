"""Chat RAG tutor endpoints router (SSE streaming and sync)."""

import json
import logging

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse

from routers.deps import (
    resolve_from_main,
    resolve_request_trace_id,
    verify_backend_api_key,
)
from schemas.chat import ChatRequest
from services.chat_service import stream_rag_tutor
from services.embedding_client import EmbeddingDimensionError, EmbeddingUnavailableError
from services.llm_budget import LLMBudgetExceededError, get_default_budget_manager
from services.vector_repository import QdrantSchemaMismatchError

logger = logging.getLogger("cerebro-py")

router = APIRouter()


@router.post("/api/chat/stream", dependencies=[Depends(verify_backend_api_key)])
async def chat_stream_endpoint(
    request: Request,
    payload: ChatRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Transmite la respuesta del Profesor en tiempo real vía Server-Sent Events."""
    trace_id = resolve_request_trace_id(request, x_correlation_id)
    query = payload.resolved_query
    session_id = payload.sessionId or "default"
    user_id = payload.userId or "anonymous"
    tenant_id = payload.resolved_tenant_id
    asignatura_id = payload.resolved_asignatura_id
    rama = payload.ramaCientifica
    topics = payload.resolved_topics

    # Reserve atomically BEFORE returning StreamingResponse so race exhaustion returns real HTTP 429
    budget_mgr = resolve_from_main("get_default_budget_manager", get_default_budget_manager)()
    est_tokens = max(1, len(query) // 4 + 640)
    reservation = await budget_mgr.reserve(user_id, est_tokens)
    if not reservation.allowed:
        return JSONResponse(
            status_code=429,
            content={"detail": "Cuota diaria de generación LLM agotada."},
            headers={
                "X-Trace-Id": trace_id,
                "X-Correlation-Id": trace_id,
                "X-LLM-Budget-State": "exhausted",
                "Retry-After": str(max(1, reservation.retry_after_s)),
            },
        )

    pre_res = reservation if budget_mgr.config.enabled else None
    # Seguridad: nunca aceptar includeDrafts/estado desde el cliente en el chat público
    history_payload = (
        [{"role": h.role, "content": h.content} for h in payload.history]
        if payload.history
        else None
    )
    stream_fn = resolve_from_main("stream_rag_tutor", stream_rag_tutor)
    return StreamingResponse(
        stream_fn(
            query,
            session_id=session_id,
            user_id=user_id,
            rama_cientifica=rama,
            topics=topics,
            include_drafts=False,
            trace_id=trace_id,
            pre_reservation=pre_res,
            tenant_id=tenant_id,
            asignatura_id=asignatura_id,
            mode=payload.mode,
            card_id=payload.card_id,
            card_text=payload.resolved_card_text,
            history=history_payload,
        ),
        media_type="text/event-stream",
        headers={
            "X-Trace-Id": trace_id,
            "X-Correlation-Id": trace_id,
            "X-LLM-Budget-State": reservation.state,
        },
    )


@router.post("/api/chat", dependencies=[Depends(verify_backend_api_key)])
async def chat_sync_endpoint(
    request: Request,
    payload: ChatRequest,
    response: Response,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Endpoint síncrono compatible con /api/cerebro si no se utiliza SSE."""
    trace_id = resolve_request_trace_id(request, x_correlation_id)
    query = payload.resolved_query
    session_id = payload.sessionId or "default"
    user_id = payload.userId or "anonymous"
    tenant_id = payload.resolved_tenant_id
    asignatura_id = payload.resolved_asignatura_id
    rama = payload.ramaCientifica
    topics = payload.resolved_topics

    budget_state, retry_after = await resolve_from_main(
        "get_default_budget_manager", get_default_budget_manager
    )().check_state(user_id)
    if budget_state == "exhausted":
        return JSONResponse(
            status_code=429,
            content={"detail": "Cuota diaria de generación LLM agotada."},
            headers={
                "X-Trace-Id": trace_id,
                "X-Correlation-Id": trace_id,
                "X-LLM-Budget-State": "exhausted",
                "Retry-After": str(max(1, retry_after)),
            },
        )
    response.headers["X-Trace-Id"] = trace_id
    response.headers["X-Correlation-Id"] = trace_id
    response.headers["X-LLM-Budget-State"] = budget_state

    collected = []
    citations = []
    history_payload = (
        [{"role": h.role, "content": h.content} for h in payload.history]
        if payload.history
        else None
    )
    try:
        # Seguridad: nunca aceptar includeDrafts/estado desde el cliente en el chat público
        stream_fn = resolve_from_main("stream_rag_tutor", stream_rag_tutor)
        async for chunk in stream_fn(
            query,
            session_id=session_id,
            user_id=user_id,
            rama_cientifica=rama,
            topics=topics,
            include_drafts=False,
            trace_id=trace_id,
            tenant_id=tenant_id,
            asignatura_id=asignatura_id,
            mode=payload.mode,
            card_id=payload.card_id,
            card_text=payload.resolved_card_text,
            history=history_payload,
        ):
            if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
                try:
                    data = json.loads(chunk[6:].strip())
                    if "citations" in data and isinstance(data["citations"], list):
                        citations = data["citations"]
                    elif "token" in data:
                        collected.append(data.get("token", ""))
                except Exception:
                    pass
    except LLMBudgetExceededError as exc:
        return JSONResponse(
            status_code=429,
            content={"detail": "Cuota diaria de generación LLM agotada."},
            headers={
                "X-Trace-Id": trace_id,
                "X-Correlation-Id": trace_id,
                "X-LLM-Budget-State": exc.state,
                "Retry-After": str(exc.retry_after_s),
            },
        )
    except EmbeddingDimensionError:
        logger.exception("Dimensión de embedding inválida en /api/chat [trace_id=%s]", trace_id)
        raise HTTPException(
            status_code=502,
            detail={
                "error": "El servicio de búsqueda semántica devolvió una respuesta inválida.",
                "correlation_id": trace_id,
            },
        )
    except (EmbeddingUnavailableError, QdrantSchemaMismatchError):
        logger.exception("Servicio vectorial no disponible en /api/chat [trace_id=%s]", trace_id)
        raise HTTPException(
            status_code=503,
            detail={
                "error": "El servicio de búsqueda semántica no está disponible en este momento.",
                "correlation_id": trace_id,
            },
        )
    return {"response": "".join(collected).strip(), "citations": citations}
