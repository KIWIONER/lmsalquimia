import re
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from config import (
    CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN,
    DB_SCHEMA,
    GEMINI_API_KEY,
    OPENAI_API_KEY,
    SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL,
)
from schemas.llm import LLMRouterRequest
from schemas.quiz import QuizGenerationRequest, QuizGenerationResponse, QuizQuestion
from services.json_logger import configure_json_logger
from services.llm_router import LLMRouter, create_router_for_mode
from services.observability import default_observer

logger = configure_json_logger("cerebro-py.quiz_service")

_default_quiz_router = create_router_for_mode()
_default_quiz_router.observer = default_observer

HEADERS = {
    "apikey": SUPABASE_SERVICE_ROLE_KEY,
    "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
    "Accept-Profile": DB_SCHEMA,
}

SYSTEM_PROMPT_QUIZ_GENERATOR = (
    "Eres un profesor universitario de Nutrición, Dietética y Ciencias de la Salud. "
    "Genera un cuestionario de opción múltiple en castellano basado EXCLUSIVAMENTE en el contenido dentro de <contexto_tarjetas>. "
    "REGLAS PEDAGÓGICAS ESTRICTAS:\n"
    "1. Cada pregunta debe tener exactamente 4 opciones distintas y un índice correctAnswer entre 0 y 3.\n"
    "2. Los 3 distractores deben ser PLAUSIBLES dentro del mismo dominio científico. "
    "PROHIBIDO usar opciones absurdas, extremas o descartables por sentido común "
    "(p. ej. 'Con ninguna otra disciplina', 'Sustituir todo por...', 'Nunca', 'Siempre').\n"
    "3. Incluye una explicación breve y rigurosa (rationale) y una pista útil (hint) sin revelar la respuesta.\n"
    "4. No reproduzcas literalmente erratas obvias de OCR ni inventes datos o cifras fuera del contexto.\n"
    "5. Responde EXCLUSIVAMENTE con JSON válido que cumpla el esquema: "
    '{"questions": [{"id": "q-1", "text": "...", "options": ["...","...","...","..."], "correctAnswer": 0, "rationale": "...", "hint": "..."}]}.'
)


class QuizGenerationUnavailableError(RuntimeError):
    """El motor de generación de evaluaciones no pudo generar preguntas válidas."""


class LLMQuizPayload(BaseModel):
    """Esquema estricto para validar la salida JSON del LLM al generar un quiz."""

    model_config = ConfigDict(extra="forbid")

    questions: List[QuizQuestion] = Field(..., min_length=1)


def clean_markdown_text(text: str) -> str:
    """Elimina etiquetas HTML y artefactos markdown para extraer texto puro."""
    if not text:
        return ""
    cleaned = re.sub(r"```[\s\S]*?```", "", text)
    cleaned = re.sub(r"<[^>]+>", "", cleaned)
    cleaned = re.sub(r"[*#_`~>\[\]()|]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


async def fetch_cards_for_topics(
    topics: List[str],
    limit: int = 25,
    *,
    tenant_id: str,
) -> List[Dict[str, Any]]:
    """Consulta las tarjetas publicadas en Supabase acotadas estrictamente a tenant_id (fail-closed)."""
    clean_tenant = (tenant_id or "").strip()
    if not clean_tenant:
        raise ValueError("tenant_id es requerido para fetch_cards_for_topics (fail-closed).")

    try:
        encoded_tenant = quote(clean_tenant, safe="")
        async with httpx.AsyncClient(timeout=10.0) as client:
            docs_res = await client.get(
                (
                    f"{SUPABASE_URL}/rest/v1/documentos"
                    "?select=id,nombre,carpeta,estado,tenant_id"
                    "&estado=eq.publicado"
                    f"&tenant_id=eq.{encoded_tenant}"
                    "&limit=50"
                ),
                headers=HEADERS,
            )
            if docs_res.status_code != 200:
                return []

            raw_docs = docs_res.json()
            all_docs = [
                doc
                for doc in (raw_docs if isinstance(raw_docs, list) else [])
                if isinstance(doc, dict)
                and doc.get("tenant_id") == clean_tenant
                and doc.get("estado") == "publicado"
            ]
            matched_doc_ids = []

            if topics:
                for doc in all_docs:
                    doc_nombre = doc.get("nombre", "").lower()
                    doc_carpeta = doc.get("carpeta", "").lower()
                    for t in topics:
                        t_clean = t.lower().replace("-", " ")
                        if t_clean in doc_nombre or t_clean in doc_carpeta or doc.get("id") == t:
                            matched_doc_ids.append(doc.get("id"))

            if not matched_doc_ids:
                matched_doc_ids = [
                    d.get("id")
                    for d in all_docs
                    if d.get("id") and not d.get("nombre", "").startswith(".empty")
                ][:10]

            if not matched_doc_ids:
                return []

            ids_filter = f"in.({','.join(matched_doc_ids)})"
            cards_res = await client.get(
                f"{SUPABASE_URL}/rest/v1/tarjetas?documento_id={ids_filter}&select=id,titulo,contenido,orden&order=orden.asc&limit={limit}",
                headers=HEADERS,
            )
            if cards_res.status_code == 200:
                return cards_res.json()
            return []
    except Exception as e:
        logger.error("Error fetching cards from Supabase: %s", e)
        return []


def _build_cards_context(cards: List[Dict[str, Any]], max_chars: int = 12000) -> str:
    sections: List[str] = []
    total = 0
    for idx, card in enumerate(cards, start=1):
        title = str(card.get("titulo") or f"Tarjeta {idx}").strip()
        body = clean_markdown_text(str(card.get("contenido") or ""))
        if not body:
            continue
        snippet = f"### {title}\n{body}"
        if total + len(snippet) > max_chars:
            remaining = max_chars - total
            if remaining > 120:
                sections.append(snippet[:remaining].rstrip())
            break
        sections.append(snippet)
        total += len(snippet) + 2
    return "\n\n".join(sections)


def _has_configured_llm_provider() -> bool:
    return bool(
        (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN)
        or GEMINI_API_KEY
        or OPENAI_API_KEY
    )


async def generate_adaptive_quiz(
    req: QuizGenerationRequest,
    *,
    router: Optional[LLMRouter] = None,
    cards_override: Optional[List[Dict[str, Any]]] = None,
) -> QuizGenerationResponse:
    """
    Genera evaluaciones adaptativas con LLMRouter y salida JSON validada con Pydantic.
    Fail-closed: nunca fabrica preguntas estáticas ni distractores falsos si falla el LLM.
    """
    cards = (
        cards_override
        if cards_override is not None
        else await fetch_cards_for_topics(
            req.topics,
            limit=max(req.numQuestions * 2, 20),
            tenant_id=req.tenant_id,
        )
    )
    cards_context = _build_cards_context(cards)
    if not cards_context:
        raise QuizGenerationUnavailableError(
            "No hay contenido publicado suficiente para generar el cuestionario."
        )

    if router is None and not _has_configured_llm_provider():
        raise QuizGenerationUnavailableError(
            "El servicio de generación de evaluaciones no está configurado."
        )

    active_router = router or _default_quiz_router
    user_prompt = (
        "<contexto_tarjetas>\n"
        f"{cards_context}\n"
        "</contexto_tarjetas>\n\n"
        f"Genera exactamente {req.numQuestions} preguntas de opción múltiple "
        f"(dificultad {req.difficulty}/10, modo '{req.mode}')."
    )

    llm_req = LLMRouterRequest(
        prompt=user_prompt,
        system_prompt=SYSTEM_PROMPT_QUIZ_GENERATOR,
        source_context=cards_context,
        user_query=f"generate_quiz:{req.mode}:{req.numQuestions}",
        feature="quiz_gen",
        session_id=req.sessionId or "quiz",
        temperature=0.3,
        max_tokens=min(4096, max(1024, req.numQuestions * 320)),
    )

    try:
        llm_res = await active_router.generate(llm_req, response_schema=LLMQuizPayload)
    except Exception as exc:
        logger.error("LLMRouter error generating quiz: %s", exc)
        raise QuizGenerationUnavailableError(
            "No pudimos generar la evaluación en este momento."
        ) from exc

    if not llm_res.schema_valid or not isinstance(llm_res.parsed_json, dict):
        raise QuizGenerationUnavailableError(
            "La evaluación generada no cumplió el formato esperado."
        )

    try:
        parsed = LLMQuizPayload.model_validate(llm_res.parsed_json)
    except ValidationError as exc:
        logger.error("Quiz payload validation error: %s", exc)
        raise QuizGenerationUnavailableError(
            "La evaluación generada no cumplió el formato esperado."
        ) from exc

    questions = parsed.questions[: req.numQuestions]
    return QuizGenerationResponse(
        success=True,
        count=len(questions),
        questions=questions,
        source=f"llm_router:{llm_res.provider}",
    )
