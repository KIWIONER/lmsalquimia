"""Shared dependencies and helpers for cerebro-py APIRouters."""

import hmac
import os
import sys

from fastapi import Header, HTTPException, Request

from ais_guard.detectors import sanitize_trace_id
from config import ALQUIMIA_BACKEND_API_KEY
from services.chat_service import get_default_vector_repo
from services.vector_repository import QdrantVectorRepository

_ORIGINAL_QDRANT_REPO_CLS = QdrantVectorRepository


def get_vector_repo():
    """Devuelve el singleton vectorial compartido (Qdrant + HttpEmbeddingClient)."""
    from services import vector_repository as vr

    if vr.QdrantVectorRepository is not _ORIGINAL_QDRANT_REPO_CLS:
        return vr.QdrantVectorRepository()
    return get_default_vector_repo()


def resolve_from_main(attr_name: str, fallback):
    """Resuelve un símbolo respetando monkeypatch en main.<attr_name>."""
    main_mod = sys.modules.get("main")
    if main_mod is not None and hasattr(main_mod, attr_name):
        return getattr(main_mod, attr_name)
    return fallback


def resolve_vector_repo():
    """Resuelve el repo vectorial respetando monkeypatch en main._get_vector_repo."""
    getter = resolve_from_main("_get_vector_repo", get_vector_repo)
    if callable(getter):
        return getter()
    return get_vector_repo()


def resolve_request_trace_id(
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
