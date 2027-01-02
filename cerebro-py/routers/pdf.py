"""PDF structuring endpoints router."""

import logging

from fastapi import APIRouter, Depends, HTTPException

from routers.deps import verify_backend_api_key
from schemas.vector import PdfStructure4LayersRequest, PdfStructureRequest
from services.url_security import fetch_safe_pdf_bytes

logger = logging.getLogger("cerebro-py")

router = APIRouter()


@router.post("/api/pdf/structure", dependencies=[Depends(verify_backend_api_key)])
async def structure_pdf_endpoint(payload: PdfStructureRequest):
    """Procesa un PDF mediante PyMuPDF extrayendo tablas Markdown y metadatos de página."""
    pdf_url = (payload.pdf_url or "").strip() or None
    s3_key = (payload.s3_key or "").strip() or None
    tenant_id = payload.tenant_id.strip()
    if not tenant_id:
        raise HTTPException(status_code=400, detail="tenant_id es requerido (fail-closed).")
    if not pdf_url and not s3_key:
        raise HTTPException(status_code=400, detail="pdf_url o s3_key es requerido")
    try:
        from services.health_pdf_pipeline import is_already_clean_spanish
        from services.pdf_service import process_pdf_from_url

        cards = await process_pdf_from_url(pdf_url or "", s3_key=s3_key)
        warnings: list[str] = []
        non_es_count = sum(
            1
            for c in cards
            if not is_already_clean_spanish(str(c.get("titulo", "")), str(c.get("contenido", "")))
        )
        if non_es_count > 0:
            logger.warning(
                "/api/pdf/structure detectó %d tarjeta(s) con posible texto no castellano; usa /api/pdf/structure-4layers para traducción LLM.",
                non_es_count,
            )
            warnings.append(
                "Se detectaron tarjetas en otro idioma (gallego/inglés). Este endpoint síncrono no ejecuta traducción LLM; usa /api/pdf/structure-4layers."
            )
        return {
            "success": True,
            "total": len(cards),
            "cards": cards,
            **({"warnings": warnings} if warnings else {}),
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


@router.post("/api/pdf/structure-4layers", dependencies=[Depends(verify_backend_api_key)])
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
