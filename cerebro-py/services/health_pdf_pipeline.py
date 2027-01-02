"""
Pipeline de 4 Capas para Ingesta Fiable de PDFs de Salud:
  Capa 1: Extracción literal determinista (PyMuPDF nativo: find_tables + get_text("dict")).
  Capa 2: Detección estricta de idioma (gallego/inglés/otro vs castellano) + estructuración
          por LLM Router con concurrencia controlada (asyncio.Semaphore) y aislamiento XML.
  Capa 3: Guardrails:
          - Diff Numérico Bidireccional (guardrails.py)
          - table_structure_preserved (conserva tablas GFM del origen)
          - language_check_es (reintenta una vez si quedan marcadores claros no españoles)
  Capa 4: Progreso en tiempo real + reporte de verificación para revisión en /admin.
"""
import asyncio
import inspect
import re
import time
from typing import Any, Callable, Dict, Optional

from schemas.llm import LLMRouterRequest, StructuredCardOutput
from services.guardrails import (
    detect_prompt_injection,
    strip_hidden_pdf_markup,
    validate_bidirectional_numerical_integrity,
)
from services.llm_router import LLMRouter, create_router_for_mode
from services.pdf_cleaner import assess_ocr_quality, clean_unicode_artifacts
from services.pdf_service import clean_card_title, extract_cards_from_pdf_bytes

SYSTEM_PROMPT_CARD_STRUCTURER = (
    "Eres un editor científico y sanitario riguroso. "
    "Tu única tarea es traducir al castellano natural (si el origen está en gallego, inglés u otro idioma) "
    "y limpiar el formato Markdown y el título de la tarjeta pedagógica recibida dentro de <documento_fuente>. "
    "REGLAS INQUEBRANTABLES:\n"
    "1. NO resumas, NO omitas información y NO inventes datos. Traduce el 100% del texto (incluidas celdas de tablas) al castellano.\n"
    "2. Conserva EXACTAMENTE todas las cifras, porcentajes, temperaturas, dosis y unidades (mg, µg, kcal, °C, %, UI, etc.).\n"
    "3. Devuelve un título breve, claro y profesional en castellano (sin dos puntos al final ni todo en mayúsculas), "
    "CONSERVANDO SIEMPRE la numeración jerárquica original del epígrafe si la tiene (ej. '2.3. Atmósfera gaseosa', '1.1. Concepto', 'II. Normas').\n"
    "4. Conserva la jerarquía Markdown de títulos/subtítulos (`##` / `###`) dentro del cuerpo.\n"
    "5. Si el contenido contiene una tabla (GFM Markdown o datos tabulares alineados en columnas), "
    "devuélvela SIEMPRE como tabla GFM Markdown válida (`| Cabecera 1 | Cabecera 2 |\\n| --- | --- |\\n| ... | ... |`). "
    "PROHIBIDO convertir tablas en listas o párrafos.\n"
    "6. PROHIBIDO convertir listas en un párrafo corrido: conserva CADA viñeta ('- ') y sub-viñeta ('  - ' con exactamente 2 espacios, nunca 4) en su propia línea usando saltos de línea \\n.\n"
    "7. Responde EXCLUSIVAMENTE con un objeto JSON válido con las claves: "
    '{"titulo": "...", "contenido_markdown": "..."}.'
)

REINFORCED_TRANSLATION_SYSTEM_PROMPT = (
    SYSTEM_PROMPT_CARD_STRUCTURER
    + "\nATENCIÓN CRÍTICA: El borrador anterior dejó palabras sin traducir al castellano. "
    "Traduce absolutamente CADA palabra en gallego o inglés al castellano natural y estándar "
    "(p. ej. 'peixe'→'pescado', 'leite'→'leche', 'do/da/dos/das'→'del/de la/de los/de las', "
    "'non'→'no', 'teñen'→'tienen', 'xeito'→'forma', 'the/and/of'→'el/la/y/de'), "
    "manteniendo intactas las tablas GFM, listas, jerarquía `##`/`###` y todas las cifras/unidades."
)

# Stopwords / marcadores exclusivos de gallego (no aparecen en castellano estándar)
_GL_STRONG_MARKERS = frozenset({
    "unha", "unhas", "dun", "dunha", "duns", "dunhas", "nun", "nunha", "nuns", "nunhas",
    "cun", "cunha", "cuns", "cunhas", "algúns", "algunhas", "moito", "moita", "moitos", "moitas",
    "outro", "outra", "outros", "outras", "tamén", "ademais", "mentres", "cando", "máis", "aínda",
    "polo", "pola", "polos", "polas", "súa", "seu", "seus", "súas", "non", "moi", "xeito", "xeitos",
    "auga", "augas", "graxa", "graxas", "graxo", "graxos", "semigraxos", "semigraxo",
    "inxesta", "inxestas", "inxerir", "enerxía", "enerxético", "enerxética", "enerxéticos",
    "doenza", "doenzas", "saúde", "persoa", "persoas", "doado", "doada", "doadamente",
    "xeral", "xerais", "temos", "pódese", "pódense", "teñen", "contén", "conteñen", "posúe", "posúen",
    "achega", "achegan", "atopar", "atópanse", "previr", "avaliar", "deseñar", "manter", "conter",
    "dixestión", "bromatoloxía", "aparello", "obxectivos", "crecemento", "fungos", "baixo", "baixa",
    "hixiene", "seguridade", "traballo", "peixe", "peixes", "leite", "ovo", "ovos", "queixo", "queixos",
    "fígado", "ósos", "óso", "corpo", "orixe", "estudo", "dereitos", "calidade", "cantidade",
    "coñecemento", "coñecementos", "patoloxía", "patoloxías", "alimentos",
})

# Contracciones gallegas frecuentes (se ponderan en ratio; 'do'/'da' nunca son castellano estándar)
_GL_SHORT_MARKERS = frozenset({"do", "da", "dos", "das", "ao", "aos", "ás", "na", "nas", "ou", "xa"})

# Stopwords exclusivas de inglés
_EN_STRONG_MARKERS = frozenset({
    "the", "and", "with", "from", "that", "this", "these", "those", "which", "their", "there",
    "would", "should", "could", "between", "during", "without", "because", "however", "therefore",
    "through", "intake", "health", "protein", "proteins", "nutrition", "nutritional", "disease",
    "diseases", "patients", "patient", "levels", "weight", "study", "studies", "table", "figure",
    "should", "must", "can", "will", "were", "have", "has", "been", "being", "about", "into",
    "over", "under", "after", "before", "while", "where", "when", "what", "who", "whose",
    "also", "more", "most", "some", "many", "such", "only", "both", "each", "other", "than",
})

# Stopwords claras de castellano
_ES_STOPWORDS = frozenset({
    "el", "la", "los", "las", "un", "una", "unos", "unas", "del", "al", "y", "pero", "porque",
    "aunque", "según", "también", "además", "entre", "sobre", "desde", "hasta", "para", "como",
    "cuando", "donde", "este", "esta", "estos", "estas", "ese", "esa", "esos", "esas",
    "son", "es", "está", "están", "fue", "fueron", "hay", "tiene", "tienen", "puede", "pueden",
    "debe", "deben", "más", "muy", "sin", "por", "con", "que", "su", "sus", "no", "sí",
})

_GL_SUFFIX_RE = re.compile(r"(?:cións\b|lóx\w*|xest\w*|iñ[oa]s?\b|ería\b)", re.IGNORECASE)
_GFM_SEP_RE = re.compile(r"(?m)^\|(?:\s*:?-+:?\s*\|)+\s*$")

ProgressCallback = Callable[[int, int, str, str, float], Any]


def _tokenize_words(text: str) -> list[str]:
    return re.findall(r"[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]+", (text or "").lower())


def _has_galician_markers(text: str) -> bool:
    """Detecta marcadores inequívocos de gallego (incluyendo léxico cotidiano sin lista corta)."""
    tokens = _tokenize_words(text)
    if not tokens:
        return False
    # Excluir 'alimentos' si no viene acompañado de otro marcador (es idéntica en es/gl)
    strong_hits = [t for t in tokens if t in _GL_STRONG_MARKERS and t != "alimentos"]
    short_hits = [t for t in tokens if t in _GL_SHORT_MARKERS]
    has_suffix = bool(_GL_SUFFIX_RE.search(text))
    if has_suffix:
        return True
    if len(strong_hits) >= 2:
        return True
    # Una sola palabra fuerte muy específica (excluyendo falsos amigos aislados)
    very_specific = set(strong_hits) - {"baixo", "baixa", "baixo", "estudo"}
    if very_specific:
        return True
    if len(short_hits) >= 2 and (len(short_hits) / len(tokens)) >= 0.05:
        return True
    return False


def _has_english_markers(text: str) -> bool:
    """Detecta marcadores claros de inglés en el texto."""
    tokens = _tokenize_words(text)
    if len(tokens) < 3:
        return False
    en_hits = sum(1 for t in tokens if t in _EN_STRONG_MARKERS)
    es_hits = sum(1 for t in tokens if t in _ES_STOPWORDS)
    if en_hits >= 2 and (en_hits / len(tokens)) >= 0.06 and en_hits >= es_hits:
        return True
    if en_hits >= 3 and en_hits > es_hits:
        return True
    return False


def _has_residual_non_spanish(text: str) -> bool:
    """Comprueba tras el LLM si quedan marcadores claros de gallego o inglés."""
    return _has_galician_markers(text) or _has_english_markers(text)


def _count_gfm_tables(markdown: str) -> int:
    return len(_GFM_SEP_RE.findall(markdown or ""))


def is_already_clean_spanish(title: str, body: str) -> bool:
    """
    Detección conservadora de castellano limpio (por ratio de stopwords/marcadores):
    - Ante cualquier duda (texto muy corto, mayúsculas sostenidas, señal de gallego o inglés),
      devuelve False para forzar el paso por el LLM.
    """
    combined = f"{title}\n{body}".strip()
    if not combined:
        return False
    letters = [c for c in title if c.isalpha()]
    if len(letters) >= 5 and title == title.upper():
        return False
    if _has_galician_markers(combined) or _has_english_markers(combined):
        return False
    tokens = _tokenize_words(combined)
    if len(tokens) < 4:
        return False
    es_hits = sum(1 for t in tokens if t in _ES_STOPWORDS)
    # Exigir presencia real de stopwords castellanas (>= 1 y ratio >= 5%)
    return es_hits >= 1 and (es_hits / len(tokens)) >= 0.05


async def _notify_progress(
    cb: Optional[ProgressCallback],
    completed: int,
    total: int,
    title: str,
    status: str,
    elapsed_s: float,
) -> None:
    if cb is None:
        return
    res = cb(completed, total, title, status, elapsed_s)
    if inspect.isawaitable(res):
        await res


async def process_pdf_with_4_layers(
    pdf_bytes: bytes,
    mode: Optional[str] = None,
    router: Optional[LLMRouter] = None,
    max_concurrency: Optional[int] = None,
    on_progress: Optional[ProgressCallback] = None,
    enable_language_fast_path: bool = True,
) -> Dict[str, Any]:
    """Ejecuta las Capas 1-4 sobre un PDF con concurrencia controlada y progreso en tiempo real."""
    t0 = time.perf_counter()

    # Capa 1: Extracción literal determinista (PyMuPDF nativo con tablas GFM y títulos reales)
    raw_cards = extract_cards_from_pdf_bytes(pdf_bytes, translate_to_es=False)
    active_router = router or create_router_for_mode(mode=mode)
    effective_mode = (mode or ("local_gpu" if active_router.primary_provider == "local_gpu" else "prod_api")).lower()

    if max_concurrency is None:
        concurrency = 1 if effective_mode == "local_gpu" else 6
    else:
        concurrency = max(1, max_concurrency)

    total_cards = len(raw_cards)
    semaphore = asyncio.Semaphore(concurrency)
    progress_lock = asyncio.Lock()
    completed_counter = 0

    async def _process_one(idx: int, raw: Dict[str, Any]) -> Dict[str, Any]:
        nonlocal completed_counter
        card_t0 = time.perf_counter()

        raw_title = strip_hidden_pdf_markup(
            clean_card_title(str(raw.get("titulo", f"Sección {idx + 1}")), f"Sección {idx + 1}")
        )
        raw_body = strip_hidden_pdf_markup(
            clean_unicode_artifacts(str(raw.get("contenido", "")).strip())
        )
        source_combined = f"{raw_title}\n{raw_body}"
        page_num = int(raw.get("pagina", 1))
        src_tables = _count_gfm_tables(raw_body)
        src_bullets = len(re.findall(r"^\s*[-*]\s+", raw_body, re.MULTILINE))

        result_card: Dict[str, Any]
        status_label = "OK"

        # Capa 2A: Defensa contra Prompt Injection en el PDF
        if detect_prompt_injection(source_combined):
            status_label = "BLOCKED_INJECTION"
            result_card = {
                "titulo": raw_title,
                "contenido": raw_body,
                "orden": idx,
                "pagina": page_num,
                "needs_review": True,
                "review_notes": {
                    "reason": "prompt_injection_detected",
                    "missing_in_output": [],
                    "invented_in_output": [],
                },
            }
        # Capa 2B: Fast-path conservador solo si hay evidencia positiva de castellano limpio
        elif enable_language_fast_path and is_already_clean_spanish(raw_title, raw_body):
            diff = validate_bidirectional_numerical_integrity(source_combined, source_combined)
            status_label = "FAST_PATH_ES"
            result_card = {
                "titulo": raw_title,
                "contenido": raw_body,
                "orden": idx,
                "pagina": page_num,
                "needs_review": False,
                "review_notes": {
                    "reason": "fast_path_already_spanish",
                    "source_dosages": diff["source_dosages"],
                },
            }
        else:
            # Capa 2C: Estructuración / Traducción con LLM Router bajo Semáforo
            prompt = (
                "Transforma el siguiente fragmento del documento original en JSON válido:\n"
                f"<documento_fuente>\nTítulo original: {raw_title}\n\n{raw_body}\n</documento_fuente>"
            )

            async with semaphore:
                try:
                    retried_lang = False
                    resp = await active_router.generate(
                        LLMRouterRequest(
                            prompt=prompt,
                            system_prompt=SYSTEM_PROMPT_CARD_STRUCTURER,
                            source_context=source_combined,
                            feature="card_structure",
                            temperature=0.0,
                            max_tokens=2048,
                        ),
                        response_schema=StructuredCardOutput,
                    )

                    # Guardrail language_check_es: reintentar UNA vez con prompt reforzado
                    if resp.schema_valid and resp.parsed_json:
                        candidate_combined = f"{resp.parsed_json['titulo']}\n{resp.parsed_json['contenido_markdown']}"
                        if _has_residual_non_spanish(candidate_combined):
                            retried_lang = True
                            retry_resp = await active_router.generate(
                                LLMRouterRequest(
                                    prompt=prompt,
                                    system_prompt=REINFORCED_TRANSLATION_SYSTEM_PROMPT,
                                    source_context=source_combined,
                                    feature="card_structure",
                                    temperature=0.0,
                                    max_tokens=2048,
                                ),
                                response_schema=StructuredCardOutput,
                            )
                            if retry_resp.schema_valid and retry_resp.parsed_json:
                                resp = retry_resp

                    if not resp.schema_valid or not resp.parsed_json:
                        status_label = "FALLBACK_SCHEMA"
                        result_card = {
                            "titulo": raw_title,
                            "contenido": raw_body,
                            "orden": idx,
                            "pagina": page_num,
                            "needs_review": True,
                            "review_notes": {
                                "reason": "schema_validation_failed_fallback_literal",
                                "missing_in_output": [],
                                "invented_in_output": [],
                            },
                        }
                    else:
                        out_title = clean_card_title(resp.parsed_json["titulo"], raw_title)
                        out_body = clean_unicode_artifacts(str(resp.parsed_json["contenido_markdown"]).strip())
                        out_combined = f"{out_title}\n{out_body}"

                        # Capa 3: Diff numérico + preservación de tablas GFM + listas + idioma destino
                        out_tables = _count_gfm_tables(out_body)
                        out_bullets = len(re.findall(r"^\s*[-*]\s+", out_body, re.MULTILINE))
                        lost_list_structure = src_bullets >= 3 and out_bullets == 0
                        lost_table_structure = src_tables > 0 and out_tables < src_tables
                        residual_non_es = _has_residual_non_spanish(out_combined)

                        diff = validate_bidirectional_numerical_integrity(source_combined, out_combined)
                        if not diff["ok"] or lost_table_structure or lost_list_structure or residual_non_es:
                            status_label = "NEEDS_REVIEW"
                            if lost_table_structure:
                                reason = "table_structure_lost"
                            elif not diff["ok"]:
                                reason = "numerical_diff_mismatch"
                            elif residual_non_es:
                                reason = "residual_non_spanish_language"
                            else:
                                reason = "list_structure_collapsed"
                            result_card = {
                                "titulo": out_title,
                                "contenido": out_body,
                                "orden": idx,
                                "pagina": page_num,
                                "needs_review": True,
                                "review_notes": {
                                    "reason": reason,
                                    "table_structure_preserved": not lost_table_structure,
                                    "missing_in_output": diff["missing_in_output"],
                                    "invented_in_output": diff["invented_in_output"],
                                    "errors": diff["errors"],
                                    "src_tables": src_tables,
                                    "out_tables": out_tables,
                                    "src_bullets": src_bullets,
                                    "out_bullets": out_bullets,
                                    "language_retried": retried_lang,
                                },
                            }
                        else:
                            status_label = "OK"
                            result_card = {
                                "titulo": out_title,
                                "contenido": out_body,
                                "orden": idx,
                                "pagina": page_num,
                                "needs_review": False,
                                "review_notes": {
                                    "reason": "verified",
                                    "table_structure_preserved": True,
                                    "source_dosages": diff["source_dosages"],
                                    "src_tables": src_tables,
                                    "out_tables": out_tables,
                                    "language_retried": retried_lang,
                                },
                            }
                except Exception as exc:
                    status_label = "FALLBACK_ERROR"
                    result_card = {
                        "titulo": raw_title,
                        "contenido": raw_body,
                        "orden": idx,
                        "pagina": page_num,
                        "needs_review": True,
                        "review_notes": {
                            "reason": f"llm_error_fallback_literal: {str(exc)[:160]}",
                            "missing_in_output": [],
                            "invented_in_output": [],
                        },
                    }

        elapsed_s = round(time.perf_counter() - card_t0, 2)
        ocr_check = assess_ocr_quality(f"{result_card.get('titulo', '')}\n{result_card.get('contenido', '')}")
        result_card["ocr_quality_score"] = ocr_check["score"]
        result_card["ocr_needs_review"] = ocr_check["needs_review"]
        result_card["ocr_reasons"] = ocr_check["reasons"]
        review_notes = result_card.setdefault("review_notes", {})
        if isinstance(review_notes, dict):
            review_notes["ocr_quality_score"] = ocr_check["score"]
            review_notes["ocr_needs_review"] = ocr_check["needs_review"]
            review_notes["ocr_reasons"] = ocr_check["reasons"]
        if ocr_check["needs_review"]:
            result_card["needs_review"] = True

        async with progress_lock:
            completed_counter += 1
            await _notify_progress(
                on_progress,
                completed_counter,
                total_cards,
                result_card["titulo"],
                status_label,
                elapsed_s,
            )

        return result_card

    processed_cards = list(
        await asyncio.gather(*[_process_one(i, raw) for i, raw in enumerate(raw_cards)])
    )

    verified_count = sum(1 for c in processed_cards if not c.get("needs_review"))
    review_count = sum(1 for c in processed_cards if c.get("needs_review"))
    ocr_review_count = sum(1 for c in processed_cards if c.get("ocr_needs_review"))
    fast_path_count = sum(
        1 for c in processed_cards if c.get("review_notes", {}).get("reason") == "fast_path_already_spanish"
    )
    total_latency_ms = round((time.perf_counter() - t0) * 1000, 2)

    return {
        "cards": processed_cards,
        "verification_report": {
            "total_cards": len(processed_cards),
            "verified_cards": verified_count,
            "needs_review_cards": review_count,
            "ocr_needs_review_cards": ocr_review_count,
            "fast_path_skipped_llm": fast_path_count,
            "max_concurrency": concurrency,
            "all_numbers_preserved": review_count == 0,
            "mode": effective_mode,
            "model_used": active_router.primary_model,
            "total_latency_ms": total_latency_ms,
        },
    }
