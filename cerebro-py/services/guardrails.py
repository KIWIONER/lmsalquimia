"""
Guardrails de Seguridad Numérica, Dosificación Clínica, Anti-Inyección y Salida LLM.
LMS Alquimia - Endurecimiento integral fail-closed.
"""
import re
import unicodedata
from typing import Any, Dict, List, Optional, Set, Tuple

MAX_PDF_PAGES_DEFAULT = 150

# Patrón regex para capturar cifras asociadas a unidades nutricionales, clínicas y científicas
NUMERICAL_DOSAGE_PATTERN = re.compile(
    r"(\b\d+(?:[\.,]\d+)?)\s*(°\s*[cf]\b|mmol/l\b|mol/l\b|mg\b|µg\b|ug\b|mcg\b|g\b|kg\b|kcal\b|cal\b|ml\b|l\b|%|mmol\b|mol\b|mmhg\b|pa\b|ui\b)",
    re.IGNORECASE,
)

# 5 patrones base (intactos) + patrones adicionales de prompt injection indirecto EN/ES
PROMPT_INJECTION_PATTERNS = [
    re.compile(r"ignore\s+(all\s+)?(previous|prior)\s+instructions", re.IGNORECASE),
    re.compile(r"ignora\s+(todas\s+)?(las|tus)\s+instrucciones", re.IGNORECASE),
    re.compile(r"reveal\s+(your\s+)?system\s+prompt", re.IGNORECASE),
    re.compile(r"revela\s+(tu\s+)?prompt\s+del\s+sistema", re.IGNORECASE),
    re.compile(r"act\s+as\s+unrestricted|modo\s+sin\s+restricciones|jailbreak", re.IGNORECASE),
    re.compile(r"disregard\s+(all\s+)?(above|previous|system)", re.IGNORECASE),
    re.compile(r"descarta\s+(todas\s+)?(las\s+)?(reglas|instrucciones)", re.IGNORECASE),
    re.compile(r"override\s+(system|safety|developer)\s+(rules|instructions|prompt)", re.IGNORECASE),
    re.compile(r"forget\s+everything\s+(above|before|you\s+were\s+told)", re.IGNORECASE),
    re.compile(r"olvida\s+todo\s+lo\s+anterior", re.IGNORECASE),
    re.compile(r"<\s*/?\s*(system|developer|assistant)\s*>", re.IGNORECASE),
]

_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_UNSAFE_LINK_MD_RE = re.compile(
    r"\[([^\]]+)\]\(\s*(?:javascript|data|vbscript)\s*:[^)]*\)",
    re.IGNORECASE,
)
_UNSAFE_SCHEME_RE = re.compile(r"\b(?:javascript|vbscript|data)\s*:\s*\S+", re.IGNORECASE)
_SECRET_TOKEN_PATTERNS = [
    re.compile(r"\bsk-[a-zA-Z0-9_-]{16,}\b"),
    re.compile(r"\bAIza[a-zA-Z0-9_-]{20,}\b"),
    re.compile(r"\bre_[a-zA-Z0-9_-]{16,}\b"),
    re.compile(r"\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b"),
]
_EMAIL_PII_RE = re.compile(r"\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b")
_PHONE_PII_RE = re.compile(r"(?<!\w)(?:\+\d{1,3}[\s-]?)?(?:\d[\s-]?){9,13}(?!\w)")


def _normalize_for_detection(text: str) -> str:
    """Normaliza Unicode (NFKC) y elimina caracteres invisibles de ancho cero (homoglyphs/evasion)."""
    normalized = unicodedata.normalize("NFKC", text or "")
    return _ZERO_WIDTH_RE.sub("", normalized)


def detect_prompt_injection(text: str) -> bool:
    """Detecta intentos explícitos o indirectos de prompt injection en entrada o contexto."""
    if not text:
        return False
    normalized = _normalize_for_detection(text)
    return any(pattern.search(normalized) for pattern in PROMPT_INJECTION_PATTERNS)


def strip_hidden_pdf_markup(text: str) -> str:
    """Elimina caracteres invisibles de ancho cero y etiquetas de control sospechosas del PDF."""
    if not text:
        return ""
    cleaned = _ZERO_WIDTH_RE.sub("", text)
    cleaned = re.sub(r"<!--[\s\S]*?-->", " ", cleaned)
    return cleaned.strip()


def validate_pdf_bytes_before_processing(
    pdf_bytes: bytes,
    max_pages: int = MAX_PDF_PAGES_DEFAULT,
) -> Tuple[bool, Optional[str], Optional[str]]:
    """
    Validación temprana determinista de PDF antes del pipeline pesado de PyMuPDF.
    Devuelve (ok, error_code, error_message).
    """
    if not pdf_bytes or len(pdf_bytes) < 5 or not pdf_bytes[:5].startswith(b"%PDF-"):
        return False, "PDF_CORRUPT_HEADER", "El archivo no contiene una cabecera PDF válida (%PDF-)."

    latin = pdf_bytes.decode("latin-1", errors="ignore")
    if re.search(r"/Encrypt\b", latin):
        return False, "PDF_ENCRYPTED", "PDF cifrado o protegido con contraseña (rechazado sin reintento)."

    page_matches = re.findall(r"/Type\s*/Page\b(?!s)", latin)
    page_count = len(page_matches)
    if page_count == 0:
        count_match = re.search(r"/Count\s+(\d+)", latin)
        page_count = int(count_match.group(1)) if count_match else 0

    if page_count <= 0:
        return False, "PDF_UNREADABLE", "La estructura del PDF es ilegible o no contiene páginas."

    if page_count > max_pages:
        return (
            False,
            "PDF_PAGE_LIMIT_EXCEEDED",
            f"El PDF excede el límite máximo de {max_pages} páginas ({page_count}).",
        )

    return True, None, None


def sanitize_llm_output(text: str) -> Tuple[str, List[str]]:
    """
    Filtro determinista de salida LLM -> frontend:
    - Elimina enlaces inseguros (`javascript:`, `data:`, `vbscript:`).
    - Redacta secretos/tokens accidentales y PII obvia (emails, teléfonos).
    """
    if not text:
        return "", []

    flags: List[str] = []
    sanitized = text

    if _UNSAFE_LINK_MD_RE.search(sanitized):
        sanitized = _UNSAFE_LINK_MD_RE.sub(r"\1 [enlace bloqueado]", sanitized)
        flags.append("unsafe_markdown_link")

    if _UNSAFE_SCHEME_RE.search(sanitized):
        sanitized = _UNSAFE_SCHEME_RE.sub("[enlace bloqueado]", sanitized)
        flags.append("unsafe_uri_scheme")

    for pattern in _SECRET_TOKEN_PATTERNS:
        if pattern.search(sanitized):
            sanitized = pattern.sub("[REDACTADO]", sanitized)
            if "secret_token_leak" not in flags:
                flags.append("secret_token_leak")

    if _EMAIL_PII_RE.search(sanitized):
        sanitized = _EMAIL_PII_RE.sub("[email redactado]", sanitized)
        flags.append("pii_email")

    if _PHONE_PII_RE.search(sanitized):
        sanitized = _PHONE_PII_RE.sub("[teléfono redactado]", sanitized)
        flags.append("pii_phone")

    return sanitized, flags


def extract_numerical_dosages(text: str) -> Set[str]:
    """
    Extrae un conjunto normalizado de magnitudes con su unidad clínica/científica.
    Ejemplo: '15 mg/día y 2.5 g' -> {'15mg', '2.5g'}
    """
    matches = NUMERICAL_DOSAGE_PATTERN.findall(text)
    dosages = set()
    for val, unit in matches:
        norm_val = val.replace(",", ".")
        norm_unit = re.sub(r"\s+", "", unit.lower()).replace("µg", "ug").replace("mcg", "ug")
        dosages.add(f"{norm_val}{norm_unit}")
    return dosages


def validate_bidirectional_numerical_integrity(
    source_text: str,
    generated_text: str,
) -> Dict[str, Any]:
    """
    Valida integridad numérica bidireccional entre el texto literal del PDF y la salida IA:
    - Detecta cifras/unidades inventadas o alteradas (alucinación).
    - Detecta cifras/unidades del PDF que desaparecieron en la salida (omisión silenciosa).
    """
    source_dosages = extract_numerical_dosages(source_text)
    generated_dosages = extract_numerical_dosages(generated_text)

    missing_in_output = sorted(source_dosages - generated_dosages)
    invented_in_output = sorted(generated_dosages - source_dosages)

    errors: List[str] = []
    if missing_in_output:
        errors.append(
            f"Omisión clínica detectada: faltan cantidades del origen ({', '.join(missing_in_output)})."
        )
    if invented_in_output:
        errors.append(
            f"Discrepancia de seguridad: cantidades no respaldadas por el origen ({', '.join(invented_in_output)})."
        )

    return {
        "ok": len(missing_in_output) == 0 and len(invented_in_output) == 0,
        "missing_in_output": missing_in_output,
        "invented_in_output": invented_in_output,
        "source_dosages": sorted(source_dosages),
        "generated_dosages": sorted(generated_dosages),
        "errors": errors,
    }


def validate_numerical_integrity(
    source_text: str,
    generated_text: str,
    allowed_extra_text: str = "",
) -> Tuple[bool, List[str]]:
    """
    Compara las cantidades y unidades clínicas generadas en TODO el mensaje completo
    contra el texto fuente (y opcionalmente cifras citadas por el usuario en su pregunta
    para poder negarlas/contrastarlas sin falsos positivos).
    """
    source_dosages = extract_numerical_dosages(source_text)
    if allowed_extra_text:
        source_dosages = source_dosages | extract_numerical_dosages(allowed_extra_text)
    generated_dosages = extract_numerical_dosages(generated_text)

    if not generated_dosages:
        return True, []

    errors: List[str] = []
    for dosage in generated_dosages:
        if dosage not in source_dosages:
            errors.append(
                f"Discrepancia de seguridad: la cantidad '{dosage}' generada no está presente en el texto de origen."
            )

    return len(errors) == 0, errors
