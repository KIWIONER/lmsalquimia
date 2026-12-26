import hmac
import logging
import os

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from ais_guard import AISGuardMiddleware, load_config
from config import ALLOWED_ORIGINS, ALQUIMIA_BACKEND_API_KEY, HOST, PORT
from schemas.quiz import QuizGenerationRequest, QuizGenerationResponse
from services.chat_service import stream_rag_tutor
from services.pdf_service import process_pdf_from_url
from services.quiz_service import generate_adaptive_quiz
from services.url_security import fetch_safe_pdf_bytes

logger = logging.getLogger("cerebro-py")

app = FastAPI(
    title="Cerebro Python Core - LMS Alquimia",
    description="Microservicio de alto rendimiento para IA, Quizzes y Procesamiento de PDFs",
    version="1.0.0"
)

app.add_middleware(AISGuardMiddleware, config=load_config())

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-API-Key", "X-Correlation-Id"],
)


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

@app.post("/api/quiz/generate", response_model=QuizGenerationResponse, dependencies=[Depends(verify_backend_api_key)])
async def generate_quiz_endpoint(request: QuizGenerationRequest):
    """Genera evaluaciones adaptativas validadas con Pydantic basadas en tarjetas reales."""
    try:
        response = await generate_adaptive_quiz(request)
        return response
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
        cards = await process_pdf_from_url(pdf_url or "", s3_key=s3_key)
        return {
            "success": True,
            "total": len(cards),
            "cards": cards
        }
    except ValueError:
        logger.warning("Solicitud inválida en /api/pdf/structure")
        raise HTTPException(status_code=400, detail="Parámetros de PDF inválidos")
    except Exception:
        logger.exception("Error procesando PDF en /api/pdf/structure")
        raise HTTPException(status_code=500, detail="Error interno procesando PDF")


@app.post("/api/pdf/structure-4layers", dependencies=[Depends(verify_backend_api_key)])
async def structure_pdf_4layers_endpoint(payload: dict):
    """Procesa un PDF desde S3 o URL validada con el pipeline fiable de 4 capas."""
    pdf_url = payload.get("pdf_url")
    s3_key = payload.get("s3_key")
    mode = payload.get("mode")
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
    except ValueError:
        logger.warning("Solicitud inválida en /api/pdf/structure-4layers")
        raise HTTPException(status_code=400, detail="Parámetros de PDF inválidos")
    except Exception:
        logger.exception("Error procesando PDF (4 capas)")
        raise HTTPException(status_code=500, detail="Error interno procesando PDF (4 capas)")


@app.post("/api/vector/index-document", dependencies=[Depends(verify_backend_api_key)])
async def index_document_vectors(payload: dict):
    """Indexa las tarjetas publicadas de un documento en Qdrant (best-effort)."""
    import hashlib

    from services.vector_repository import HybridVectorRecord, QdrantVectorRepository

    documento_id = str(payload.get("documento_id") or "")
    asignatura = str(payload.get("asignatura") or "general")
    documento_origen = str(payload.get("documento_origen") or documento_id)
    cards = payload.get("cards") or []

    if not documento_id or not isinstance(cards, list):
        raise HTTPException(status_code=400, detail="documento_id y cards son requeridos")

    repo = QdrantVectorRepository()
    try:
        repo.ensure_collection()
        indexed = 0
        for idx, c in enumerate(cards):
            title = str(c.get("titulo") or f"Tema #{idx + 1}")
            body = str(c.get("contenido") or "")
            markdown = f"## {title}\n{body}".strip()
            if not markdown:
                continue
            card_id = str(c.get("id") or f"{documento_id}-{idx}")
            content_hash = hashlib.sha256(markdown.encode("utf-8")).hexdigest()
            record = HybridVectorRecord(
                id=card_id,
                parent_id=documento_id,
                rama_cientifica="nutricion",
                asignatura=asignatura,
                documento_origen=documento_origen,
                unidad=title,
                pagina_inicio=int(c.get("pagina") or 1),
                pagina_fin=int(c.get("pagina") or 1),
                contenido_markdown=markdown,
                content_hash=content_hash,
                embed_hash=content_hash,
                metadata={"orden": int(c.get("orden") or idx), "titulo": title},
            )
            if repo.upsert_chunk(record):
                indexed += 1
        return {"success": True, "indexed": indexed, "total": len(cards)}
    except Exception:
        logger.exception("Error indexando documento en Qdrant")
        return {"success": False, "indexed": 0, "error": "Error interno indexando documento"}

@app.post("/api/chat/stream", dependencies=[Depends(verify_backend_api_key)])
async def chat_stream_endpoint(payload: dict):
    """Transmite la respuesta del Profesor en tiempo real vía Server-Sent Events."""
    query = payload.get("query") or payload.get("chatInput") or ""
    session_id = payload.get("sessionId") or "default"
    user_id = payload.get("userId") or "anonymous"
    rama = payload.get("ramaCientifica")
    if not query:
        raise HTTPException(status_code=400, detail="Query no proporcionada")

    return StreamingResponse(
        stream_rag_tutor(query, session_id=session_id, user_id=user_id, rama_cientifica=rama),
        media_type="text/event-stream"
    )

@app.post("/api/chat", dependencies=[Depends(verify_backend_api_key)])
async def chat_sync_endpoint(payload: dict):
    """Endpoint síncrono compatible con /api/cerebro si no se utiliza SSE."""
    query = payload.get("query") or payload.get("chatInput") or ""
    session_id = payload.get("sessionId") or "default"
    user_id = payload.get("userId") or "anonymous"
    rama = payload.get("ramaCientifica")
    if not query:
        raise HTTPException(status_code=400, detail="Query no proporcionada")

    import json
    collected = []
    async for chunk in stream_rag_tutor(
        query, session_id=session_id, user_id=user_id, rama_cientifica=rama
    ):
        if chunk.startswith("data: ") and not chunk.startswith("data: [DONE]"):
            try:
                data = json.loads(chunk[6:].strip())
                collected.append(data.get("token", ""))
            except Exception:
                pass
    return {"response": "".join(collected).strip()}

if __name__ == "__main__":
    uvicorn.run("main:app", host=HOST, port=PORT, reload=False)
