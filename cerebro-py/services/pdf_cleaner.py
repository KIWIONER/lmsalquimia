"""
Módulo de Limpieza Geométrica y Normalización Textual de PDFs.
LMS Alquimia - Fase 2: Extracción y Limpieza de Ruido Editorial.
"""
from __future__ import annotations

import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import pymupdf


def clean_unicode_artifacts(text: str) -> str:
    """
    Normaliza caracteres tipográficos especiales de PDFs que rompen la tokenización:
    - Comillas tipográficas (“ ”, « », „ “) -> comillas estándar "
    - Comillas simples tipográficas (‘ ’, ‚ ‘) -> '
    - Guiones largos, guiones medios y signos menos (—, –, −) -> -
    - Símbolos decorativos o fuentes extraídas como notas/mojibake (♫, ï, etc.)
    - Espacios duros (\u00a0, \u202f), zero-width spaces (\u200b), soft hyphens (\xad)
    """
    if not text:
        return ""
    # Espacios especiales y caracteres invisibles
    text = text.replace('\u00a0', ' ').replace('\u202f', ' ').replace('\u200b', '').replace('\xad', '')

    # Comillas tipográficas a estándar
    text = re.sub(r'[“”„«»]', '"', text)
    text = re.sub(r'[‘’‚‹›]', "'", text)

    # Guiones y signos menos
    text = re.sub(r'[—–−]', '-', text)

    # Símbolos decorativos de PDF (Wingdings/Dingbats/flechas de retorno)
    text = text.replace('↵', ': ')
    text = re.sub(r'[✔✓✅✖✗✘★☆✦✧➤➢➣▪▫●○◆◇■□▲△▼▽►◄]', ' ', text)

    # Rango Private Use Area (U+E000-U+F8FF) usado por fuentes embebidas de Word/PDF
    text = re.sub(r'[\uE000-\uF8FF]+', ' ', text)

    # Símbolos residuales de codificación o mojibake
    text = re.sub(r'[♫ï\ufffd\x00-\x08\x0b\x0c\x0e-\x1f]', '', text)
    # Eliminar etiquetas <u> / </u> de pymupdf4llm (evita subrayado en cascada en TipTap)
    text = re.sub(r'</?u\b[^>]*>', '', text, flags=re.IGNORECASE)
    # Colapsar múltiples espacios horizontales SOLO entre palabras (preserva sangría de listas '    - ')
    text = re.sub(r'(?<=[^\s])[ \t]{2,}', ' ', text)

    return text


def clean_hyphenation_and_newlines(raw_text: str) -> str:
    """
    Reconstruye palabras partidas por guion al final de línea (de-hyphenation)
    y normaliza los saltos de línea sin romper párrafos legítimos, tablas ni listas.

    Ejemplos:
      - 'me-\\ntabolismo' -> 'metabolismo'
      - 'omega-3' -> 'omega-3' (se preserva)
    """
    if not raw_text:
        return ""

    # 0. Limpieza tipográfica y de mojibake
    text = clean_unicode_artifacts(raw_text)

    # 1. Unir palabras separadas por guion al final de línea:
    text = re.sub(r'([a-zA-ZáéíóúÁÉÍÓÚñÑüÜ])-\s*\n\s*([a-zA-ZáéíóúÁÉÍÓÚñÑüÜ])', r'\1\2', text)

    # 2. Reemplazar saltos de línea dentro de párrafos continuos pero respetando
    # listas cortas, encabezados y oraciones que terminan en punto o dos puntos.
    lines = text.split('\n')
    processed_lines = []

    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue

        # Elementos estructurales que nunca se deben concatenar
        is_structural = (
            stripped.startswith(('#', '-', '*', '>', '|', '•'))
            or bool(re.match(r'^\d+[\.\)]\s+', stripped))
            or (stripped.isupper() and len(stripped) <= 40)
            or bool(re.match(r'^Vitamina\s+[A-Z0-9]+', stripped, re.IGNORECASE))
        )

        if is_structural:
            processed_lines.append(stripped)
        else:
            if processed_lines:
                prev = processed_lines[-1]
                # Si la línea anterior era estructural o terminaba en signo de puntuación fuerte (. : ? !)
                # mantenerla como línea independiente para no crear frases gigantes sin sentido.
                prev_ends_sentence = prev.endswith(('.', ':', '?', '!'))
                prev_is_structural = (
                    prev.startswith(('#', '-', '*', '>', '|', '•'))
                    or bool(re.match(r'^\d+[\.\)]\s+', prev))
                    or (prev.isupper() and len(prev) <= 40)
                    or bool(re.match(r'^Vitamina\s+[A-Z0-9]+', prev, re.IGNORECASE))
                )

                if prev_ends_sentence or prev_is_structural:
                    processed_lines.append(stripped)
                else:
                    processed_lines[-1] = f"{prev} {stripped}"
            else:
                processed_lines.append(stripped)

    result = '\n'.join(processed_lines)
    result = re.sub(r'[ \t]+', ' ', result)
    return result.strip()


def crop_page_margins(page: pymupdf.Page, top_margin_pct: float = 0.08, bottom_margin_pct: float = 0.08) -> str:
    """
    Extrae el texto de la página descartando los márgenes superior e inferior
    para eliminar cabeceras editoriales y números de página huérfanos.

    :param page: Objeto Page de PyMuPDF.
    :param top_margin_pct: Porcentaje superior a ignorar (default: 8%).
    :param bottom_margin_pct: Porcentaje inferior a ignorar (default: 8%).
    :return: Texto extraído del área útil (rectángulo central).
    """
    import pymupdf

    rect = page.rect
    total_height = rect.height

    # Calcular coordenadas del rectángulo útil (área de lectura)
    y0 = rect.y0 + (total_height * top_margin_pct)
    y1 = rect.y1 - (total_height * bottom_margin_pct)

    reading_box = pymupdf.Rect(rect.x0, y0, rect.x1, y1)

    # Extraer texto restringido únicamente a ese rectángulo geométrico
    cropped_text = page.get_text("text", clip=reading_box)
    return clean_hyphenation_and_newlines(cropped_text)


def is_non_pedagogical_page(page_text: str) -> bool:
    """
    Evalúa heurísticamente si una página es ruido editorial o preliminar
    (portada, créditos de copyright, ISBN, depósito legal o índice general).

    :param page_text: Texto extraído de la página.
    :return: True si la página debe ser descartada; False si contiene materia lectiva.
    """
    if not page_text or len(page_text.strip()) < 40:
        return True

    text_lower = page_text.lower()

    # 1. Patrones claros de páginas legales y de derechos
    legal_indicators = [
        "isbn",
        "depósito legal",
        "deposito legal",
        "todos os dereitos reservados",
        "todos los derechos reservados",
        "copyright",
        "impreso en",
        "impreso en españa",
        "tirada:",
        "edición:"
    ]
    legal_matches = sum(1 for ind in legal_indicators if ind in text_lower)
    if legal_matches >= 2:
        return True

    # 2. Patrones de índices o tablas de contenido extensas
    # Líneas repetidas con puntos continuos tipo '1.2 Concepto ....... 14'
    dot_leaders = len(re.findall(r'\.{4,}\s*\d+', page_text))
    if dot_leaders >= 4:
        return True

    # 3. Páginas con densidad léxica casi nula (portadas institucionales con pocos términos)
    words = page_text.split()
    if len(words) < 25 and ("módulo" in text_lower or "ciclo" in text_lower or "xunta" in text_lower):
        return True

    return False


_COMMON_OCR_GLITCH_TOKENS = frozenset(
    {
        "ingire",
        "ingir",
        "dixestión",
        "nutricon",
        "alimentacon",
        "educabe",
    }
)


def assess_ocr_quality(text: str) -> dict:
    """
    Heurística determinista de calidad de texto/OCR para marcar tarjetas con
    posibles erratas de extracción (`needs_review=True`) sin bloquear la ingesta.
    """
    raw = (text or "").strip()
    if not raw:
        return {"score": 0.0, "needs_review": True, "reasons": ["empty_text"]}

    reasons: list[str] = []
    penalty = 0.0

    # 1. Ratio anómalo de símbolos/caracteres no alfanuméricos sueltos
    non_space = re.sub(r"\s+", "", raw)
    if non_space:
        weird_chars = len(re.findall(r"[^\wáéíóúÁÉÍÓÚñÑüÜ.,;:!?¿¡()\[\]\"'%°℃/\-+*=#]", non_space))
        weird_ratio = weird_chars / len(non_space)
        if weird_ratio > 0.06:
            penalty += min(0.4, weird_ratio * 2.5)
            reasons.append("high_symbol_ratio")

    # 2. Secuencias raras de MAYÚSCULAS cortas incrustadas en mitad de frase (ej. "como LEO conjunto")
    mid_sentence_caps = re.findall(r"(?<=[a-záéíóúñ]\s)[A-ZÁÉÍÓÚÑ]{2,5}(?=\s+[a-záéíóúñ])", raw)
    allowed_acronyms = {
        "ATP", "ADN", "ARN", "DNA", "RNA", "IMC", "BMI", "GET", "GEB", "TMB",
        "OMS", "WHO", "FAO", "EFSA", "FDA", "RDA", "KCAL", "UE", "EU", "PH", "UV",
        "HTST", "UHT", "LDL", "HDL", "VLDL", "DHA", "EPA", "UI", "B12",
        "ISO", "HACCP", "APPCC", "CODEX", "BOE", "MAP",
        "IV", "II", "III", "VI", "DE", "LA", "EL", "EN", "NO", "SI", "UN",
    }
    suspicious_caps = [tok for tok in mid_sentence_caps if tok not in allowed_acronyms]
    if suspicious_caps:
        penalty += min(0.4, 0.2 * len(suspicious_caps))
        reasons.append("unexpected_mid_sentence_caps")

    # 3. Tokens conocidos de OCR corrupto
    words = re.findall(r"[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]+", raw)
    lower_words = [w.lower() for w in words]
    glitch_hits = [w for w in lower_words if w in _COMMON_OCR_GLITCH_TOKENS]
    if glitch_hits:
        penalty += min(0.4, 0.25 * len(glitch_hits))
        reasons.append("ocr_glitch_tokens")

    # 4. Fragmentación excesiva (muchas "palabras" de 1 sola letra fuera de conectores habituales)
    if len(words) >= 12:
        single_char_tokens = [w for w in lower_words if len(w) == 1 and w not in {"a", "e", "o", "u", "y"}]
        if (len(single_char_tokens) / len(words)) > 0.12:
            penalty += 0.25
            reasons.append("excessive_token_fragmentation")

    # 5. Patrones típicos de mala puntuación/OCR (ej. "ya que después, no")
    if re.search(r"\b(?:ya\s+que\s+después,\s+no)\b", raw, flags=re.IGNORECASE):
        penalty += 0.35
        reasons.append("corrupt_ocr_phrase")

    score = round(max(0.0, 1.0 - penalty), 2)
    needs_review = score < 0.75
    return {
        "score": score,
        "needs_review": needs_review,
        "reasons": reasons,
    }
