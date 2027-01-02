"""Entrypoint FastAPI de cerebro-py con routers modulares."""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from ais_guard import AISGuardMiddleware, load_config
from config import (
    ALLOWED_ORIGINS,
    EMBEDDING_HASH_MODEL_ID,
    EMBEDDING_MODEL,
    HOST,
    PORT,
)
from routers import cards as cards_router
from routers import chat as chat_router
from routers import health as health_router
from routers import pdf as pdf_router
from routers import quiz as quiz_router
from routers import vector as vector_router
from routers.deps import (
    get_vector_repo as _get_vector_repo,
    resolve_request_trace_id as _resolve_request_trace_id,
    verify_backend_api_key,
)
from services.card_refine_service import refine_single_card
from services.chat_service import close_default_vector_repo, stream_rag_tutor
from services.llm_budget import get_default_budget_manager
from services.quiz_service import generate_adaptive_quiz

logger = logging.getLogger("cerebro-py")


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

app.include_router(health_router.router)
app.include_router(quiz_router.router)
app.include_router(pdf_router.router)
app.include_router(vector_router.router)
app.include_router(cards_router.router)
app.include_router(chat_router.router)

__all__ = [
    "app",
    "EMBEDDING_HASH_MODEL_ID",
    "EMBEDDING_MODEL",
    "_get_vector_repo",
    "_resolve_request_trace_id",
    "generate_adaptive_quiz",
    "get_default_budget_manager",
    "refine_single_card",
    "stream_rag_tutor",
    "verify_backend_api_key",
]

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host=HOST, port=PORT, reload=False)
