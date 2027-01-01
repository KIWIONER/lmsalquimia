"""Adaptive quiz generation router."""

import logging

from fastapi import APIRouter, Depends, HTTPException

from routers.deps import resolve_from_main, verify_backend_api_key
from schemas.quiz import QuizGenerationRequest, QuizGenerationResponse
from services.quiz_service import QuizGenerationUnavailableError, generate_adaptive_quiz

logger = logging.getLogger("cerebro-py")

router = APIRouter()


@router.post(
    "/api/quiz/generate",
    response_model=QuizGenerationResponse,
    dependencies=[Depends(verify_backend_api_key)],
)
async def generate_quiz_endpoint(request: QuizGenerationRequest):
    """Genera evaluaciones adaptativas validadas con Pydantic basadas en tarjetas reales."""
    try:
        quiz_fn = resolve_from_main("generate_adaptive_quiz", generate_adaptive_quiz)
        response = await quiz_fn(request)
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
