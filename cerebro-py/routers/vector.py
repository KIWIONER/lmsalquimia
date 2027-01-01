"""Qdrant vector indexing and mutation endpoints router."""

import logging
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException

from config import EMBEDDING_HASH_MODEL_ID, EMBEDDING_MODEL
from routers.deps import resolve_from_main, resolve_vector_repo, verify_backend_api_key
from schemas.vector import (
    DeleteAsignaturaVectorsRequest,
    DeleteCardsVectorsRequest,
    DeleteDocumentVectorsRequest,
    IndexDocumentVectorsRequest,
    MAX_CHUNK_CHARS,
    MIN_CHUNK_CHARS,
    SetDocumentEstadoVectorsRequest,
)
from services.embedding_client import EmbeddingDimensionError, EmbeddingUnavailableError
from services.vector_repository import QdrantSchemaMismatchError

logger = logging.getLogger("cerebro-py")

router = APIRouter()


@router.post("/api/vector/index-document", dependencies=[Depends(verify_backend_api_key)])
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

    repo = resolve_vector_repo()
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
            hash_model_id = (
                resolve_from_main("EMBEDDING_HASH_MODEL_ID", EMBEDDING_HASH_MODEL_ID)
                or resolve_from_main("EMBEDDING_MODEL", EMBEDDING_MODEL)
            )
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


@router.post("/api/vector/set-estado", dependencies=[Depends(verify_backend_api_key)])
async def set_document_estado_vectors(
    payload: SetDocumentEstadoVectorsRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Actualiza el estado ('borrador' | 'publicado') de los puntos de un documento en Qdrant."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = payload.documento_id.strip()
    tenant_id = payload.tenant_id.strip()
    owner_id = (payload.owner_id or "").strip() or None
    estado = payload.estado

    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not documento_id:
        raise HTTPException(status_code=400, detail="documento_id es requerido")

    repo = resolve_vector_repo()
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


@router.post("/api/vector/delete-document", dependencies=[Depends(verify_backend_api_key)])
async def delete_document_vectors(
    payload: DeleteDocumentVectorsRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Elimina de Qdrant todos los vectores asociados a un documento_id."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = payload.documento_id.strip()
    tenant_id = payload.tenant_id.strip()
    owner_id = (payload.owner_id or "").strip() or None

    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not documento_id:
        raise HTTPException(status_code=400, detail="documento_id es requerido")

    repo = resolve_vector_repo()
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


@router.post("/api/vector/delete-cards", dependencies=[Depends(verify_backend_api_key)])
async def delete_cards_vectors(
    payload: DeleteCardsVectorsRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Elimina de Qdrant los vectores asociados a tarjeta_ids o documento_id."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    documento_id = (payload.documento_id or "").strip()
    tenant_id = payload.tenant_id.strip()
    owner_id = (payload.owner_id or "").strip() or None
    tarjeta_ids = [tid.strip() for tid in payload.tarjeta_ids if tid.strip()]

    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not tarjeta_ids and not documento_id:
        raise HTTPException(
            status_code=400,
            detail="tarjeta_ids o documento_id es requerido",
        )

    repo = resolve_vector_repo()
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


@router.post("/api/vector/delete-asignatura", dependencies=[Depends(verify_backend_api_key)])
async def delete_asignatura_vectors(
    payload: DeleteAsignaturaVectorsRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Elimina de Qdrant todos los vectores asociados a una asignatura."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    tenant_id = payload.tenant_id.strip()
    asignatura_id = payload.asignatura_id.strip()
    asignatura = (payload.asignatura or "").strip()
    owner_id = (payload.owner_id or "").strip() or None

    if not tenant_id or not asignatura_id:
        raise HTTPException(
            status_code=400,
            detail="tenant_id y asignatura_id son requeridos (fail-closed).",
        )

    repo = resolve_vector_repo()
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
