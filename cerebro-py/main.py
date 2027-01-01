import hmac
import logging
import os
import uuid
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from ais_guard import AISGuardMiddleware, load_config
from ais_guard.detectors import sanitize_trace_id
from config import (
    ALLOWED_ORIGINS,
    ALQUIMIA_BACKEND_API_KEY,
    EMBEDDING_HASH_MODEL_ID,
    EMBEDDING_MODEL,
    HOST,
    PORT,
)
from schemas.chat import ChatRequest
from schemas.quiz import QuizGenerationRequest, QuizGenerationResponse
from schemas.vector import (
    IndexDocumentVectorsRequest,
    MAX_CHUNK_CHARS,
    MIN_CHUNK_CHARS,
    PdfStructure4LayersRequest,
)
from services.chat_service import (
    close_default_vector_repo,
    get_default_vector_repo,
    stream_rag_tutor,
)
from services.embedding_client import EmbeddingDimensionError, EmbeddingUnavailableError
from services.llm_budget import LLMBudgetExceededError, get_default_budget_manager
from services.quiz_service import QuizGenerationUnavailableError, generate_adaptive_quiz
from services.url_security import fetch_safe_pdf_bytes
from services.vector_repository import QdrantSchemaMismatchError, QdrantVectorRepository

logger = logging.getLogger("cerebro-py")

_ORIGINAL_QDRANT_REPO_CLS = QdrantVectorRepository


def _get_vector_repo():
    """Devuelve el singleton vectorial compartido (Qdrant + HttpEmbeddingClient)."""
    from services import vector_repository as vr

    if vr.QdrantVectorRepository is not _ORIGINAL_QDRANT_REPO_CLS:
        return vr.QdrantVectorRepository()
    return get_default_vector_repo()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        yield
    finally:
        close_default_vector_repo()


app = FastAPI(
    title="Cerebro Python Core - LMS Alquimia",
    description="Microservicio de alto rendimiento para IA, Quizzes y Procesamiento de PDFs",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(AISGuardMiddleware, config=load_config())

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-API-Key", "X-Correlation-Id", "X-Trace-Id"],
    expose_headers=["X-Trace-Id", "X-Correlation-Id", "X-LLM-Budget-State", "X-AIS-Action"],
)


def _resolve_request_trace_id(
    request: Request,
    x_correlation_id: str | None = None,
) -> str:
    """Reuse trace_id from ais_guard request.state when available, otherwise sanitize header."""
    state_trace = getattr(request.state, "trace_id", None)
    if isinstance(state_trace, str) and state_trace.strip():
        return state_trace.strip()
    raw = request.headers.get("x-trace-id")
    if raw is None:
        raw = x_correlation_id or request.headers.get("x-correlation-id")
    trace_id, _ = sanitize_trace_id(raw)
    return trace_id


def verify_backend_api_key(
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    authorization: str | None = Header(default=None, alias="Authorization"),
) -> None:
    """Valida autenticación M2M mediante ALQUIMIA_BACKEND_API_KEY (fail-closed fuera de pytest)."""
    expected = os.getenv("ALQUIMIA_BACKEND_API_KEY", ALQUIMIA_BACKEND_API_KEY).strip()
    if not expected:
        if os.getenv("PYTEST_CURRENT_TEST"):
            return
        raise HTTPException(
            status_code=503,
            detail="ALQUIMIA_BACKEND_API_KEY no configurada en el servidor.",
        )

    provided = (x_api_key or "").strip()
    if not provided and authorization and authorization.lower().startswith("bearer "):
        provided = authorization[7:].strip()

    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="No autorizado: API Key M2M inválida.")


@app.get("/health")
async def health_check():
    return {
        "status": "healthy",
        "service": "cerebro-py",
        "version": "1.0.0",
        "modules": ["quiz_generator", "pdf_structure", "chat_streaming"]
    }

@app.get("/health/ais", dependencies=[Depends(verify_backend_api_key)])
def health_ais():
    """Diagnóstico operativo de AIS (autenticado con X-API-Key, sin LLM)."""
    cfg = load_config()
    redis_ok = False
    stream_len: int | None = None
    dlq_len: int | None = None

    if cfg.redis_url:
        client = None
        try:
            import redis

            client = redis.from_url(
                cfg.redis_url,
                decode_responses=True,
                socket_connect_timeout=0.5,
                socket_timeout=0.5,
            )
            redis_ok = bool(client.ping())
            if redis_ok:
                stream_len = int(client.xlen(cfg.events_stream_key))
                dlq_len = int(client.xlen(cfg.worker_dlq_stream))
        except Exception:
            redis_ok = False
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    is_healthy = redis_ok and (dlq_len or 0) == 0
    return JSONResponse(
        status_code=200 if is_healthy else 503,
        headers={"Cache-Control": "no-store"},
        content={
            "status": "ok" if is_healthy else "degraded",
            "mode": cfg.mode,
            "app_id": cfg.app_id,
            "stream_key": cfg.events_stream_key,
            "strict_schema": cfg.worker_strict_schema,
            "fail_open": cfg.fail_open,
            "redis_configured": bool(cfg.redis_url),
            "redis_ping_ok": redis_ok,
            "stream_len": stream_len,
            "dlq_len": dlq_len,
            "deploy_sha": cfg.deploy_sha,
        },
    )

@app.post("/api/quiz/generate", response_model=QuizGenerationResponse, dependencies=[Depends(verify_backend_api_key)])
async def generate_quiz_endpoint(request: QuizGenerationRequest):
    """Genera evaluaciones adaptativas validadas con Pydantic basadas en tarjetas reales."""
    try:
        response = await generate_adaptive_quiz(request)
        return response
    except QuizGenerationUnavailableError as exc:
        logger.warning("Evaluación no disponible: %s", exc)
        raise HTTPException(
            status_code=503,
            detail="El servicio de generación de evaluaciones no está disponible en este momento.",
        )
    except Exception:
        logger.exception("Error generando evaluación adaptativa")
        raise HTTPException(status_code=500, detail="Error interno generando evaluación adaptativa")

@app.post("/api/pdf/structure", dependencies=[Depends(verify_backend_api_key)])
async def structure_pdf_endpoint(payload: dict):
    """Procesa un PDF mediante PyMuPDF extrayendo tablas Markdown y metadatos de página."""
    pdf_url = payload.get("pdf_url")
    s3_key = payload.get("s3_key")
    if not pdf_url and not s3_key:
        raise HTTPException(status_code=400, detail="pdf_url o s3_key es requerido")
    try:
        from services.pdf_service import process_pdf_from_url

        cards = await process_pdf_from_url(pdf_url or "", s3_key=s3_key)
        return {
            "success": True,
            "total": len(cards),
            "cards": cards
        }
    except ImportError:
        logger.warning("pymupdf no disponible en este runtime para /api/pdf/structure")
        raise HTTPException(
            status_code=501,
            detail="Procesamiento síncrono de PDF no disponible en este runtime (sin pymupdf). Delega la estructuración al worker SQS/Lambda.",
        )
    except ValueError:
        logger.warning("Solicitud inválida en /api/pdf/structure")
        raise HTTPException(status_code=400, detail="Parámetros de PDF inválidos")
    except Exception:
        logger.exception("Error procesando PDF en /api/pdf/structure")
        raise HTTPException(status_code=500, detail="Error interno procesando PDF")


@app.post("/api/pdf/structure-4layers", dependencies=[Depends(verify_backend_api_key)])
async def structure_pdf_4layers_endpoint(payload: PdfStructure4LayersRequest):
    """Procesa un PDF desde S3 o URL validada con el pipeline fiable de 4 capas."""
    pdf_url = payload.pdf_url
    s3_key = payload.s3_key
    mode = payload.mode
    if not pdf_url and not s3_key:
        raise HTTPException(status_code=400, detail="pdf_url o s3_key es requerido")
    try:
        from services.health_pdf_pipeline import process_pdf_with_4_layers

        pdf_bytes = await fetch_safe_pdf_bytes(pdf_url=pdf_url, s3_key=s3_key)
        outcome = await process_pdf_with_4_layers(pdf_bytes, mode=mode)
        cards = outcome.get("cards", [])
        return {
            "success": True,
            "total": len(cards),
            "cards": cards,
            "report": outcome.get("report", {}),
        }
    except ImportError:
        logger.warning("pymupdf no disponible en este runtime para /api/pdf/structure-4layers")
        raise HTTPException(
            status_code=501,
            detail="Procesamiento síncrono de PDF (4 capas) no disponible en este runtime (sin pymupdf). Delega la estructuración al worker SQS/Lambda.",
        )
    except ValueError:
        logger.warning("Solicitud inválida en /api/pdf/structure-4layers")
        raise HTTPException(status_code=400, detail="Parámetros de PDF inválidos")
    except Exception:
        logger.exception("Error procesando PDF (4 capas)")
        raise HTTPException(status_code=500, detail="Error interno procesando PDF (4 capas)")


@app.post("/api/vector/index-document", dependencies=[Depends(verify_backend_api_key)])
async def index_document_vectors(
    payload: IndexDocumentVectorsRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Indexa las tarjetas de un documento en Qdrant v2 (fail-closed en embeddings, longitud y cuarentena)."""
    from services.hash_manager import compute_content_hash, compute_embed_hash
    from services.s3_catalog import compute_deterministic_point_id, validate_s3_key
    from services.vector_repository import HybridVectorRecord, VectorVersionConflictError

    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = payload.documento_id.strip()
    tenant_id = payload.tenant_id.strip()
    owner_id = payload.owner_id.strip()
    asignatura_id = payload.asignatura_id.strip()
    actor_user_id = (payload.actor_user_id or "").strip() or None
    asignatura = payload.asignatura.strip()
    rama_cientifica = payload.rama_cientifica.strip()
    documento_origen = (payload.documento_origen or documento_id).strip()
    estado = payload.estado
    s3_key: str | None = None
    if payload.s3_key:
        try:
            s3_key = validate_s3_key(payload.s3_key)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    cards = payload.cards

    if actor_user_id:
        logger.info(
            "index-document audit [correlation_id=%s tenant_id=%s owner_id=%s actor_user_id=%s documento_id=%s]",
            correlation_id,
            tenant_id,
            owner_id,
            actor_user_id,
            documento_id,
        )

    repo = _get_vector_repo()
    try:
        repo.ensure_collection()
        indexed = 0
        quarantined = 0
        skipped_length = 0
        for idx, c in enumerate(cards):
            title = (c.titulo or f"Tema #{idx + 1}").strip()
            body = (c.contenido or "").strip()
            markdown = f"## {title}\n{body}".strip()
            if len(markdown) < MIN_CHUNK_CHARS or len(markdown) > MAX_CHUNK_CHARS:
                logger.warning(
                    "Chunk omitido por longitud (%d chars fuera de [%d, %d]) [correlation_id=%s doc=%s idx=%d]",
                    len(markdown),
                    MIN_CHUNK_CHARS,
                    MAX_CHUNK_CHARS,
                    correlation_id,
                    documento_id,
                    idx,
                )
                skipped_length += 1
                continue

            # Cuarentena fail-closed: nunca indexar como 'publicado' un chunk marcado para revisión u OCR.
            card_estado = estado
            if estado == "publicado" and (c.ocr_needs_review or c.needs_review):
                logger.warning(
                    "Chunk puesto en cuarentena (estado=borrador) por revisión/OCR [correlation_id=%s doc=%s idx=%d]",
                    correlation_id,
                    documento_id,
                    idx,
                )
                card_estado = "borrador"
                quarantined += 1

            card_id = (c.id or "").strip()
            chunk_index = c.chunk_index if card_id else idx
            point_id = compute_deterministic_point_id(
                "tarjeta" if card_id else "documento",
                card_id or documento_id,
                chunk_index,
            )
            content_hash = (c.content_hash or compute_content_hash(markdown)).strip()
            hash_model_id = EMBEDDING_HASH_MODEL_ID or EMBEDDING_MODEL
            embed_hash = compute_embed_hash(content_hash, model_id=hash_model_id)
            version = max(1, int(c.version if c.version is not None else payload.version))
            expected_version = c.expected_version if c.expected_version is not None else payload.expected_version
            record = HybridVectorRecord(
                id=point_id,
                parent_id=documento_id,
                tenant_id=tenant_id,
                owner_id=owner_id,
                asignatura_id=asignatura_id,
                rama_cientifica=rama_cientifica,
                asignatura=asignatura,
                documento_origen=documento_origen,
                documento_id=documento_id,
                tarjeta_id=card_id or None,
                estado=card_estado,
                s3_key=s3_key,
                unidad=title,
                pagina_inicio=c.pagina,
                pagina_fin=c.pagina,
                contenido_markdown=markdown,
                content_hash=content_hash,
                embed_hash=embed_hash,
                version=version,
                metadata={
                    "orden": c.orden if c.orden is not None else idx,
                    "titulo": title,
                    "needs_review": c.needs_review,
                    "ocr_needs_review": c.ocr_needs_review,
                },
            )
            if expected_version is not None:
                upserted = repo.upsert_chunk(record, expected_version=expected_version)
            else:
                upserted = repo.upsert_chunk(record)
            if upserted:
                indexed += 1
        return {
            "success": True,
            "indexed": indexed,
            "quarantined": quarantined,
            "skipped_length": skipped_length,
            "total": len(cards),
            "collection": repo.collection,
        }
    except VectorVersionConflictError:
        logger.warning(
            "Conflicto de versión optimista en /api/vector/index-document [correlation_id=%s]",
            correlation_id,
        )
        raise HTTPException(
            status_code=409,
            detail={
                "error": "Conflicto de versión al indexar el documento (escritura obsoleta descartada).",
                "correlation_id": correlation_id,
            },
        )
    except EmbeddingDimensionError:
        logger.exception("Dimensión de embedding inválida [correlation_id=%s]", correlation_id)
        raise HTTPException(
            status_code=502,
            detail={
                "error": "El servicio de embeddings devolvió una respuesta incompatible.",
                "correlation_id": correlation_id,
            },
        )
    except (EmbeddingUnavailableError, QdrantSchemaMismatchError):
        logger.exception("Servicio vectorial no disponible [correlation_id=%s]", correlation_id)
        raise HTTPException(
            status_code=503,
            detail={
                "error": "El índice vectorial no está disponible en este momento.",
                "correlation_id": correlation_id,
            },
        )
    except Exception:
        logger.exception("Error indexando documento en Qdrant [correlation_id=%s]", correlation_id)
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Error interno indexando documento.",
                "correlation_id": correlation_id,
            },
        )


@app.post("/api/vector/set-estado", dependencies=[Depends(verify_backend_api_key)])
async def set_document_estado_vectors(
    payload: dict,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Actualiza el estado ('borrador' | 'publicado') de los puntos de un documento en Qdrant."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = str(payload.get("documento_id") or "").strip()
    tenant_id = str(payload.get("tenant_id") or "").strip()
    owner_id = str(payload.get("owner_id") or "").strip() or None
    estado = str(payload.get("estado") or "").strip().lower()

    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not documento_id:
        raise HTTPException(status_code=400, detail="documento_id es requerido")
    if estado not in ("borrador", "publicado"):
        raise HTTPException(status_code=400, detail="estado debe ser 'borrador' o 'publicado'")

    repo = _get_vector_repo()
    try:
        repo.set_estado_by_documento_id(
            documento_id,
            estado,
            tenant_id=tenant_id,
            owner_id=owner_id,
        )
        return {
            "success": True,
            "documento_id": documento_id,
            "estado": estado,
            "collection": repo.collection,
        }
    except Exception:
        logger.exception(
            "Error actualizando estado en Qdrant [correlation_id=%s]", correlation_id
        )
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Error interno actualizando estado en el índice vectorial.",
                "correlation_id": correlation_id,
            },
        )


@app.post("/api/vector/delete-document", dependencies=[Depends(verify_backend_api_key)])
async def delete_document_vectors(
    payload: dict,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Elimina de Qdrant todos los vectores asociados a un documento_id."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = str(payload.get("documento_id") or "").strip()
    tenant_id = str(payload.get("tenant_id") or "").strip()
    owner_id = str(payload.get("owner_id") or "").strip() or None

    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not documento_id:
        raise HTTPException(status_code=400, detail="documento_id es requerido")

    repo = _get_vector_repo()
    try:
        repo.delete_by_documento_id(
            documento_id,
            tenant_id=tenant_id,
            owner_id=owner_id,
        )
        return {
            "success": True,
            "documento_id": documento_id,
            "collection": repo.collection,
        }
    except Exception:
        logger.exception(
            "Error eliminando documento en Qdrant [correlation_id=%s]", correlation_id
        )
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Error interno eliminando vectores del documento.",
                "correlation_id": correlation_id,
            },
        )


@app.post("/api/vector/delete-cards", dependencies=[Depends(verify_backend_api_key)])
async def delete_cards_vectors(
    payload: dict,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Elimina de Qdrant los vectores asociados a tarjeta_ids o documento_id."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = str(payload.get("documento_id") or "").strip()
    tenant_id = str(payload.get("tenant_id") or "").strip()
    owner_id = str(payload.get("owner_id") or "").strip() or None
    raw_ids = payload.get("tarjeta_ids")
    tarjeta_ids: list[str] = []
    if isinstance(raw_ids, list):
        tarjeta_ids = [str(tid).strip() for tid in raw_ids if str(tid).strip()]

    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not tarjeta_ids and not documento_id:
        raise HTTPException(
            status_code=400,
            detail="tarjeta_ids o documento_id es requerido",
        )

    repo = _get_vector_repo()
    try:
        if tarjeta_ids:
            repo.delete_by_tarjeta_ids(
                tarjeta_ids,
                tenant_id=tenant_id,
                owner_id=owner_id,
            )
        else:
            repo.delete_by_documento_id(
                documento_id,
                tenant_id=tenant_id,
                owner_id=owner_id,
            )
        return {
            "success": True,
            "deleted_tarjeta_ids": len(tarjeta_ids),
            "documento_id": documento_id or None,
            "collection": repo.collection,
        }
    except Exception:
        logger.exception(
            "Error eliminando tarjetas en Qdrant [correlation_id=%s]", correlation_id
        )
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Error interno eliminando vectores de tarjetas.",
                "correlation_id": correlation_id,
            },
        )


@app.post("/api/vector/delete-asignatura", dependencies=[Depends(verify_backend_api_key)])
async def delete_asignatura_vectors(
    payload: dict,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Elimina de Qdrant todos los vectores asociados a una asignatura."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    tenant_id = str(payload.get("tenant_id") or "").strip()
    asignatura_id = str(payload.get("asignatura_id") or "").strip()
    asignatura = str(payload.get("asignatura") or "").strip()
    owner_id = str(payload.get("owner_id") or "").strip() or None

    if not tenant_id or not asignatura_id:
        raise HTTPException(
            status_code=400,
            detail="tenant_id y asignatura_id son requeridos (fail-closed).",
        )

    repo = _get_vector_repo()
    try:
        repo.delete_by_asignatura(
            asignatura,
            tenant_id=tenant_id,
            asignatura_id=asignatura_id,
            owner_id=owner_id,
        )
        return {
            "success": True,
            "asignatura_id": asignatura_id,
            "asignatura": asignatura or None,
            "collection": repo.collection,
        }
    except Exception:
        logger.exception(
            "Error eliminando asignatura en Qdrant [correlation_id=%s]", correlation_id
        )
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Error interno eliminando vectores de la asignatura.",
                "correlation_id": correlation_id,
            },
        )


@app.post("/api/chat/stream", dependencies=[Depends(verify_backend_api_key)])
async def chat_stream_endpoint(
    request: Request,
    payload: ChatRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Transmite la respuesta del Profesor en tiempo real vía Server-Sent Events."""
    trace_id = _resolve_request_trace_id(request, x_correlation_id)
    query = payload.resolved_query
    session_id = payload.sessionId or "default"
    user_id = payload.userId or "anonymous"
    tenant_id = payload.resolved_tenant_id
    asignatura_id = payload.resolved_asignatura_id
    rama = payload.ramaCientifica
    topics = payload.resolved_topics

    # Reserve atomically BEFORE returning StreamingResponse so race exhaustion returns real HTTP 429
    budget_mgr = get_default_budget_manager()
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
    return StreamingResponse(
        stream_rag_tutor(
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


@app.post("/api/chat", dependencies=[Depends(verify_backend_api_key)])
async def chat_sync_endpoint(
    request: Request,
    payload: ChatRequest,
    response: Response,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Endpoint síncrono compatible con /api/cerebro si no se utiliza SSE."""
    trace_id = _resolve_request_trace_id(request, x_correlation_id)
    query = payload.resolved_query
    session_id = payload.sessionId or "default"
    user_id = payload.userId or "anonymous"
    tenant_id = payload.resolved_tenant_id
    asignatura_id = payload.resolved_asignatura_id
    rama = payload.ramaCientifica
    topics = payload.resolved_topics

    budget_state, retry_after = await get_default_budget_manager().check_state(user_id)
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

    import json

    collected = []
    citations = []
    history_payload = (
        [{"role": h.role, "content": h.content} for h in payload.history]
        if payload.history
        else None
    )
    try:
        # Seguridad: nunca aceptar includeDrafts/estado desde el cliente en el chat público
        async for chunk in stream_rag_tutor(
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

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host=HOST, port=PORT, reload=False)
