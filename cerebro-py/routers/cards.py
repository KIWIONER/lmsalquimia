"""Card refinement router (POST /api/cards/refine)."""

import logging
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse

from routers.deps import resolve_from_main, verify_backend_api_key
from schemas.card_refine import CardRefineRequest, CardRefineResponse
from services.card_refine_service import (
    CardRefineInjectionError,
    CardRefineUnavailableError,
    refine_single_card,
)
from services.llm_budget import LLMBudgetExceededError, get_default_budget_manager

logger = logging.getLogger("cerebro-py")

router = APIRouter()


@router.post(
    "/api/cards/refine",
    response_model=CardRefineResponse,
    dependencies=[Depends(verify_backend_api_key)],
)
async def refine_card_endpoint(
    payload: CardRefineRequest,
    x_correlation_id: str | None = Header(default=None, alias="X-Correlation-Id"),
):
    """Refina 1→1 una tarjeta sin escribir en BD y devuelve propuesta + verificación."""
    correlation_id = (x_correlation_id or str(uuid.uuid4())).strip()
    try:
        budget_mgr = resolve_from_main("get_default_budget_manager", get_default_budget_manager)()
        refine_fn = resolve_from_main("refine_single_card", refine_single_card)
        return await refine_fn(
            payload,
            budget_manager=budget_mgr,
            trace_id=correlation_id,
        )
    except CardRefineInjectionError as exc:
        logger.warning(
            "Prompt injection bloqueado en /api/cards/refine [correlation_id=%s]: %s",
            correlation_id,
            exc,
        )
        raise HTTPException(
            status_code=400,
            detail={
                "error": str(exc),
                "correlation_id": correlation_id,
            },
        )
    except LLMBudgetExceededError as exc:
        return JSONResponse(
            status_code=429,
            content={"detail": "Cuota diaria de generación LLM agotada."},
            headers={
                "X-Correlation-Id": correlation_id,
                "X-LLM-Budget-State": exc.state,
                "Retry-After": str(exc.retry_after_s),
            },
        )
    except CardRefineUnavailableError as exc:
        logger.warning(
            "Refinamiento no disponible en /api/cards/refine [correlation_id=%s]: %s",
            correlation_id,
            exc,
        )
        raise HTTPException(
            status_code=503,
            detail={
                "error": "No se pudo refinar la tarjeta en este momento.",
                "correlation_id": correlation_id,
            },
        )
    except Exception:
        logger.exception("Error inesperado en /api/cards/refine [correlation_id=%s]", correlation_id)
        raise HTTPException(
            status_code=500,
            detail={
                "error": "Error interno refinando la tarjeta.",
                "correlation_id": correlation_id,
            },
        )
