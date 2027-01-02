"""Servicio de refinamiento quirúrgico 1→1 de tarjetas reutilizando los guardrails de PR-PDF-1."""

from __future__ import annotations

import time
from typing import Optional

from schemas.card_refine import (
    CardRefineRequest,
    CardRefineResponse,
    CardRefineVerification,
)
from schemas.llm import LLMRouterRequest, StructuredCardOutput
from services.guardrails import (
    detect_prompt_injection,
    strip_hidden_pdf_markup,
    validate_bidirectional_numerical_integrity,
)
from services.llm_budget import LLMBudgetManager, get_default_budget_manager
from services.llm_router import LLMRouter, create_router_for_mode

_ACTION_INSTRUCTIONS: dict[str, str] = {
    "fix_ocr": (
        "Corrige las erratas evidentes de OCR, letras mal reconocidas y redacción truncada "
        "manteniendo exactamente todos los datos, cifras, unidades y estructura original."
    ),
    "translate_es": (
        "Traduce el 100% del título, texto, listas y celdas de tabla al castellano natural "
        "sin resumir ni omitir ningún dato ni cifra."
    ),
    "repair_table": (
        "Reconoce y reconstruye cualquier información tabular o lista de pares/columnas como "
        "tablas GFM Markdown válidas (`| Cabecera 1 | Cabecera 2 |\\n| --- | --- |`). "
        "No conviertas tablas existentes en listas."
    ),
    "organize_headings": (
        "Ordena y limpia la jerarquía de títulos y subtítulos usando Markdown (`##` / `###`) "
        "conservando la numeración jerárquica original si existe y sin resumir el contenido."
    ),
}


class CardRefineInjectionError(ValueError):
    """Se detectó un posible intento de prompt injection en la instrucción o tarjeta."""


class CardRefineUnavailableError(RuntimeError):
    """El modelo LLM no pudo generar una propuesta válida para la tarjeta."""


def _resolve_teacher_instruction(payload: CardRefineRequest) -> str:
    parts: list[str] = []
    if payload.action and payload.action in _ACTION_INSTRUCTIONS:
        parts.append(_ACTION_INSTRUCTIONS[payload.action])
    custom = (payload.instruction or "").strip()
    if custom:
        parts.append(custom)
    if not parts:
        parts.append(_ACTION_INSTRUCTIONS["fix_ocr"])
    return "\n".join(parts)


async def refine_single_card(
    payload: CardRefineRequest,
    *,
    router: Optional[LLMRouter] = None,
    budget_manager: Optional[LLMBudgetManager] = None,
    trace_id: str = "",
) -> CardRefineResponse:
    """
    Refina UNA tarjeta sin escribir en BD ni en Qdrant.
    Aísla `<instruccion_docente>` de `<documento_fuente>`, aplica cuotas LLM y ejecuta
    diff numérico, table_structure_preserved, language_check_es y assess_ocr_quality.
    """
    t0 = time.perf_counter()

    # Lazy imports para evitar cargar pymupdf en cold-start de Vercel (api/cerebro_py.py)
    from services.health_pdf_pipeline import (
        REINFORCED_TRANSLATION_SYSTEM_PROMPT,
        SYSTEM_PROMPT_CARD_STRUCTURER,
        _count_gfm_tables,
        _has_residual_non_spanish,
    )
    from services.pdf_cleaner import assess_ocr_quality, clean_unicode_artifacts
    from services.pdf_service import clean_card_title

    raw_title = strip_hidden_pdf_markup(clean_card_title(payload.titulo, "Sección"))
    raw_body = strip_hidden_pdf_markup(clean_unicode_artifacts(payload.contenido.strip()))
    source_combined = f"{raw_title}\n{raw_body}"
    teacher_instruction = _resolve_teacher_instruction(payload)

    # Seguridad: bloquear prompt injection tanto en la instrucción docente como en la tarjeta
    if detect_prompt_injection(teacher_instruction):
        raise CardRefineInjectionError(
            "La instrucción docente contiene patrones no permitidos de prompt injection."
        )
    if detect_prompt_injection(source_combined):
        raise CardRefineInjectionError(
            "El contenido de la tarjeta contiene patrones sospechosos de prompt injection."
        )

    # Presupuesto LLM (fail-closed cuando excede cuota diaria)
    mgr = budget_manager or get_default_budget_manager()
    est_tokens = max(1, (len(source_combined) + len(teacher_instruction)) // 4 + 800)
    reservation = await mgr.reserve(payload.user_id or "admin", est_tokens)
    if not reservation.allowed:
        from services.llm_budget import LLMBudgetExceededError

        raise LLMBudgetExceededError(
            state=reservation.state,
            retry_after_s=max(1, reservation.retry_after_s),
        )

    src_tables = _count_gfm_tables(raw_body)
    ocr_before = assess_ocr_quality(source_combined)
    ocr_score_before = float(ocr_before["score"])

    prompt = (
        "Refina la siguiente tarjeta educativa en formato JSON válido siguiendo la instrucción "
        "docente dentro de <instruccion_docente> y respetando todas las reglas inquebrantables.\n"
        f"<instruccion_docente>\n{teacher_instruction}\n</instruccion_docente>\n"
        f"<documento_fuente>\nTítulo original: {raw_title}\n\n{raw_body}\n</documento_fuente>"
    )

    active_router = router or create_router_for_mode()
    pre_res = reservation if mgr.config.enabled else None

    retried_lang = False
    resp = await active_router.generate(
        LLMRouterRequest(
            prompt=prompt,
            system_prompt=SYSTEM_PROMPT_CARD_STRUCTURER,
            source_context=source_combined,
            feature="card_structure",
            temperature=0.0,
            max_tokens=2048,
            trace_id=trace_id or "",
            user_id=payload.user_id or "anonymous",
        ),
        response_schema=StructuredCardOutput,
        pre_reservation=pre_res,
    )

    if resp.schema_valid and resp.parsed_json:
        cand_combined = f"{resp.parsed_json['titulo']}\n{resp.parsed_json['contenido_markdown']}"
        if _has_residual_non_spanish(cand_combined):
            retried_lang = True
            retry_resp = await active_router.generate(
                LLMRouterRequest(
                    prompt=prompt,
                    system_prompt=REINFORCED_TRANSLATION_SYSTEM_PROMPT,
                    source_context=source_combined,
                    feature="card_structure",
                    temperature=0.0,
                    max_tokens=2048,
                    trace_id=trace_id or "",
                    user_id=payload.user_id or "anonymous",
                ),
                response_schema=StructuredCardOutput,
            )
            if retry_resp.schema_valid and retry_resp.parsed_json:
                resp = retry_resp

    if not resp.schema_valid or not resp.parsed_json:
        raise CardRefineUnavailableError(
            "El modelo no devolvió un JSON válido para la tarjeta refinada."
        )

    out_title = clean_card_title(resp.parsed_json["titulo"], raw_title)
    out_body = clean_unicode_artifacts(str(resp.parsed_json["contenido_markdown"]).strip())
    out_combined = f"{out_title}\n{out_body}"

    diff = validate_bidirectional_numerical_integrity(source_combined, out_combined)
    out_tables = _count_gfm_tables(out_body)
    table_preserved = not (src_tables > 0 and out_tables < src_tables)
    residual_non_es = _has_residual_non_spanish(out_combined)
    ocr_after = assess_ocr_quality(out_combined)
    ocr_score_after = float(ocr_after["score"])

    warnings: list[str] = []
    if not diff["ok"]:
        warnings.append("Se detectaron cambios en cifras o unidades respecto al texto original.")
    if not table_preserved:
        warnings.append("La propuesta redujo el número de tablas GFM presentes en el origen.")
    if residual_non_es:
        warnings.append("Aún se detectan posibles palabras en gallego o inglés tras el reintento.")
    if ocr_after["needs_review"]:
        warnings.append("La puntuación de calidad OCR sigue por debajo del umbral recomendado.")

    needs_review = (not diff["ok"]) or (not table_preserved) or residual_non_es or bool(ocr_after["needs_review"])
    latency_ms = round((time.perf_counter() - t0) * 1000, 2)

    return CardRefineResponse(
        success=True,
        titulo=out_title,
        contenido=out_body,
        verification=CardRefineVerification(
            diff_ok=bool(diff["ok"]),
            missing_in_output=list(diff["missing_in_output"]),
            invented_in_output=list(diff["invented_in_output"]),
            errors=list(diff["errors"]),
            src_tables=src_tables,
            out_tables=out_tables,
            table_structure_preserved=table_preserved,
            language_is_spanish=not residual_non_es,
            language_retried=retried_lang,
            ocr_score_before=ocr_score_before,
            ocr_score_after=ocr_score_after,
            ocr_needs_review=bool(ocr_after["needs_review"]),
            needs_review=needs_review,
            warnings=warnings,
        ),
        provider=resp.provider,
        model=resp.model,
        latency_ms=latency_ms,
    )
