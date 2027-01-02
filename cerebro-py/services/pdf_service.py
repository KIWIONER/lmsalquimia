from __future__ import annotations

import re
from collections import Counter
from statistics import median
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple

if TYPE_CHECKING:
    import pymupdf

from services.pdf_cleaner import clean_unicode_artifacts, is_non_pedagogical_page
from services.translator import translate_gl_to_es
from services.url_security import fetch_safe_pdf_bytes

_TABLE_SEPARATOR_RE = re.compile(r"^\|(?:\s*:?-+:?\s*\|)+$")
_NUMBERING_PREFIX_RE = re.compile(
    r"^(?:UD\s*\d+(?:[.\-]\d+)*\.?|\d+(?:\.\d+)*\.?|[IVXLCDM]+\.)\s+\S",
    re.IGNORECASE,
)


def clean_card_title(raw: str, default_title: str) -> str:
    cleaned = re.sub(
        r"</?(?:u|b|i|strong|em|mark|span|sub|sup|small|font)(?:\s[^>]*)?>",
        "",
        raw,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(r"^[-*#\s_•]+", "", cleaned)
    cleaned = re.sub(r"[-*#\s_:•]+$", "", cleaned).strip()
    if not cleaned:
        return default_title

    # Si está en MAYÚSCULAS sostenidas (> 4 letras), pasar a formato legible
    letters = [c for c in cleaned if c.isalpha()]
    if len(letters) >= 4 and cleaned == cleaned.upper():
        words = cleaned.split()
        normalized_words = []
        keep_upper = {
            "ADN", "ARN", "ATP", "OMS", "FAO", "UE", "PH", "EFSA", "RDA", "KCAL",
            "UD1", "UD2", "UD3", "UD4", "UD5", "UD6", "UD7", "UD8", "UD9",
        }
        for idx, w in enumerate(words):
            w_clean = re.sub(r"[^A-ZÁÉÍÓÚÑÜ0-9]", "", w)
            if w_clean in keep_upper or re.fullmatch(r"UD\d+([.-]\d+)?", w_clean):
                normalized_words.append(w)
            elif idx == 0:
                normalized_words.append(w.capitalize())
            else:
                normalized_words.append(w.lower())
        cleaned = " ".join(normalized_words)

    return cleaned[:100]


def _numbering_depth(title: str) -> int:
    m = re.match(r"^(\d+(?:\.\d+)*)\.?(\s+)", title.strip())
    if m:
        return len(m.group(1).split("."))
    if re.match(r"^[IVXLCDM]+\.\s+", title.strip()):
        return 1
    if re.match(r"^UD\s*\d+\b", title.strip(), re.IGNORECASE):
        return 1
    return 0


def _has_numbering(title: str) -> bool:
    return _numbering_depth(title) > 0


def _is_table_line(line: str) -> bool:
    s = line.strip()
    return s.startswith("|") and s.endswith("|") and s.count("|") >= 2


def _is_heading_line(line: str) -> bool:
    s = line.strip()
    if not s or len(s) > 120:
        return False
    # Las filas de tabla Markdown nunca son encabezados
    if _is_table_line(s):
        return False
    # Las viñetas de lista simples o citas no son encabezados (salvo "- **2.1. Título**")
    if s.startswith(">"):
        return False
    if re.match(r"^[-*•]\s+\*\*[^*]{3,90}\*\*$", s):
        inner = re.sub(r"^[-*•]\s+\*\*|\*\*$", "", s).strip()
        if _NUMBERING_PREFIX_RE.match(inner):
            return True
    if re.match(r"^[-*•]\s+", s):
        return False
    # 1. Markdown header (# Título)
    if re.match(r"^#{1,4}\s+\S", s):
        return True
    # 2. Línea independiente en negrita (**Título**) sin ser una frase larga
    if re.match(r"^\*\*[^*]{3,90}\*\*$", s) and not s.endswith("."):
        return True
    # 3. Epígrafe numerado jerárquico (ej. "2.3. Atmósfera gaseosa", "1.2 Factores", "II. Normas")
    if re.match(r"^(?:\d+(?:\.\d+)+\.?|\d+\.)\s+[A-ZÁÉÍÓÚÑ]", s) and not s.endswith("."):
        return True
    if re.match(r"^[IVXLCDM]+\.\s+[A-ZÁÉÍÓÚÑ]", s) and not s.endswith("."):
        return True
    if re.match(r"^UD\s*\d+(?:[.\-]\d+)*\.?\s+\S", s, re.IGNORECASE):
        return True
    # 4. Todo en mayúsculas (4..80 chars, con letras, sin punto final)
    letters = [c for c in s if c.isalpha()]
    if len(letters) >= 4 and len(s) <= 80 and s == s.upper() and not s.endswith((".", ";", ",")):
        return True
    # 5. Epígrafe corto terminado en ':' (1 a 5 palabras)
    if s.endswith(":") and 1 <= len(s.split()) <= 5:
        return True
    return False


def _sanitize_table_cell(raw_cell: Any) -> str:
    if raw_cell is None:
        return ""
    text = clean_unicode_artifacts(str(raw_cell))
    text = re.sub(r"\s+", " ", text).strip()
    return text.replace("|", "\\|")


def _is_valid_table_matrix(rows: List[List[str]]) -> bool:
    """Valida mínimamente una matriz de tabla para evitar falsos positivos en texto corrido."""
    if len(rows) < 2:
        return False
    col_count = max((len(r) for r in rows), default=0)
    if col_count < 2:
        return False
    non_empty_cells = sum(1 for r in rows for c in r if c.strip())
    total_cells = len(rows) * col_count
    if total_cells == 0 or (non_empty_cells / total_cells) < 0.35:
        return False
    # Evitar capturar párrafos largos partidos en 2 columnas artificiales por strategy="text"
    avg_len = sum(len(c) for r in rows for c in r if c.strip()) / max(1, non_empty_cells)
    if avg_len > 140:
        return False
    # Al menos 2 filas con >= 2 celdas no vacías
    populated_rows = sum(1 for r in rows if sum(1 for c in r if c.strip()) >= 2)
    return populated_rows >= 2


def _matrix_to_gfm(rows: List[List[str]]) -> str:
    col_count = max(len(r) for r in rows)
    padded = [r + [""] * (col_count - len(r)) for r in rows]
    header = padded[0]
    separator = ["---"] * col_count
    body = padded[1:]
    lines = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join(separator) + " |",
    ]
    for row in body:
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def _bboxes_overlap(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float], tol: float = 2.0) -> bool:
    return not (
        a[2] <= b[0] + tol
        or a[0] >= b[2] - tol
        or a[3] <= b[1] + tol
        or a[1] >= b[3] - tol
    )


def _extract_page_tables(page: pymupdf.Page) -> List[Tuple[Tuple[float, float, float, float], str]]:
    """
    Detecta tablas con PyMuPDF nativo (`strategy='lines'`, fallback `strategy='text'`)
    y las devuelve como tuplas `(bbox, gfm_markdown)` validadas.
    """
    results: List[Tuple[Tuple[float, float, float, float], str]] = []
    seen_bboxes: List[Tuple[float, float, float, float]] = []

    if not hasattr(page, "find_tables"):
        return results

    def _collect(strategy: str) -> None:
        try:
            finder = page.find_tables(strategy=strategy)
        except Exception:
            return
        tables = getattr(finder, "tables", None) or []
        for tbl in tables:
            bbox = tuple(float(v) for v in tbl.bbox)
            if any(_bboxes_overlap(bbox, prev) for prev in seen_bboxes):
                continue
            try:
                raw_rows = tbl.extract()
            except Exception:
                continue
            if not raw_rows:
                continue
            matrix = [[_sanitize_table_cell(c) for c in row] for row in raw_rows if row]
            # Eliminar filas completamente vacías
            matrix = [r for r in matrix if any(c.strip() for c in r)]
            if not _is_valid_table_matrix(matrix):
                continue
            results.append((bbox, _matrix_to_gfm(matrix)))
            seen_bboxes.append(bbox)

    _collect("lines")
    if not results:
        _collect("text")
    return results


def _compute_document_body_size(doc: pymupdf.Document) -> float:
    """Calcula la mediana ponderada por caracteres del tamaño de fuente del documento."""
    samples: List[float] = []
    for page in doc:
        try:
            page_dict = page.get_text("dict")
        except Exception:
            continue
        for block in page_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = (span.get("text") or "").strip()
                    size = float(span.get("size") or 0.0)
                    if text and size > 0:
                        # Ponderación acotada por longitud para no disparar memoria
                        weight = min(len(text), 40)
                        samples.extend([round(size, 1)] * max(1, weight))
    return float(median(samples)) if samples else 11.0


def _span_is_bold(span: Dict[str, Any]) -> bool:
    flags = int(span.get("flags") or 0)
    font = str(span.get("font") or "").lower()
    return bool(flags & 16) or "bold" in font or "black" in font or "demi" in font


def _classify_line_heading_level(
    text: str,
    max_size: float,
    all_bold: bool,
    body_size: float,
) -> Optional[int]:
    """
    Clasifica una línea como encabezado real:
    - 2 (`##`): tamaño >= 1.4x body_size, o numeración top-level/UD con negrita o tamaño mayor.
    - 3 (`###`): tamaño >= 1.15x body_size, negrita aislada corta, o numeración anidada (1.1, 2.3.1).
    - None: párrafo normal / viñeta / celda.
    """
    s = text.strip()
    if not s or len(s) > 120:
        return None
    if _is_table_line(s) or s.startswith(">"):
        return None
    # Ignorar viñetas simples salvo numeradas/en negrita
    if re.match(r"^[-*•]\s+", s) and not _NUMBERING_PREFIX_RE.match(re.sub(r"^[-*•]\s+", "", s)):
        return None

    # Encabezados Markdown explícitos ya presentes en el PDF
    m_md = re.match(r"^(#{1,4})\s+\S", s)
    if m_md:
        return 2 if len(m_md.group(1)) <= 2 else 3

    # Tamaño tipográfico dominante del documento
    if body_size > 0 and max_size >= body_size * 1.4:
        return 2
    if body_size > 0 and max_size >= body_size * 1.15 and not s.endswith((".", ";", ",")):
        return 3

    # Numeración jerárquica (1., 1.1, 2.3.1, UD1, II.)
    depth = _numbering_depth(s)
    if depth == 1 and re.match(r"^(?:UD\s*\d+|\d+\.|[IVXLCDM]+\.)\s+[A-ZÁÉÍÓÚÑ]", s, re.IGNORECASE):
        if not s.endswith("."):
            return 2
    if depth >= 2 and re.match(r"^\d+(?:\.\d+)+\.?\s+[A-ZÁÉÍÓÚÑ]", s):
        if not s.endswith("."):
            return 3

    # Negrita aislada corta
    if all_bold and 3 <= len(s) <= 85 and not s.endswith((".", ";", ",")):
        if depth == 1:
            return 2
        return 3

    # Todo en mayúsculas corto sin puntuación final
    letters = [c for c in s if c.isalpha()]
    if len(letters) >= 4 and len(s) <= 80 and s == s.upper() and not s.endswith((".", ";", ",")):
        return 2 if max_size >= body_size * 1.08 else 3

    return None


def _extract_native_page_blocks(
    page: pymupdf.Page,
    body_size: float,
) -> List[Dict[str, Any]]:
    """
    Extrae elementos ordenados verticalmente para una página usando PyMuPDF nativo:
    - Tablas GFM atómicas (`kind='table'`)
    - Líneas de texto/encabezados (`kind='text' | 'heading'`) excluyendo bboxes de tablas.
    """
    tables = _extract_page_tables(page)
    table_bboxes = [bbox for bbox, _ in tables]
    items: List[Tuple[float, float, Dict[str, Any]]] = []

    for bbox, gfm in tables:
        items.append((bbox[1], bbox[0], {"kind": "table", "text": gfm}))

    page_dict = page.get_text("dict")
    for block in page_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            bbox = tuple(float(v) for v in line.get("bbox", (0, 0, 0, 0)))
            if any(_bboxes_overlap(bbox, t_bbox) for t_bbox in table_bboxes):
                continue
            spans = [sp for sp in line.get("spans", []) if (sp.get("text") or "").strip()]
            if not spans:
                continue
            raw_text = "".join(str(sp.get("text") or "") for sp in line.get("spans", []))
            text = clean_unicode_artifacts(raw_text).strip()
            if not text:
                continue
            max_size = max(float(sp.get("size") or body_size) for sp in spans)
            all_bold = all(_span_is_bold(sp) for sp in spans)
            level = _classify_line_heading_level(text, max_size, all_bold, body_size)
            if level is not None:
                items.append((bbox[1], bbox[0], {"kind": "heading", "level": level, "text": text}))
            else:
                items.append((bbox[1], bbox[0], {"kind": "text", "text": text}))

    items.sort(key=lambda it: (round(it[0], 1), round(it[1], 1)))
    return [it[2] for it in items]


def _strip_repeated_headers_footers(pages_data: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Elimina cabeceras/pies repetidos entre páginas y números sueltos de página."""
    if len(pages_data) <= 1:
        return pages_data

    edge_counter: Counter = Counter()
    for page in pages_data:
        lines = [ln.strip() for ln in page.get("text", "").splitlines() if ln.strip()]
        for ln in lines[:2] + lines[-2:]:
            if len(ln) <= 80 and not _is_table_line(ln):
                edge_counter[ln] += 1

    repeated = {ln for ln, count in edge_counter.items() if count >= 2}
    cleaned_pages: List[Dict[str, Any]] = []

    for page in pages_data:
        raw_lines = page.get("text", "").splitlines()
        kept: List[str] = []
        for idx, raw_ln in enumerate(raw_lines):
            s = raw_ln.strip()
            if _is_table_line(s):
                kept.append(raw_ln)
                continue
            # Número de página suelto al principio o final
            if re.fullmatch(r"\d{1,3}", s) and (idx < 3 or idx >= len(raw_lines) - 3):
                continue
            if s in repeated:
                continue
            # Cabeceras típicas tipo "UD1 ← ..." o "UD1 -> ..."
            if re.match(r"^UD\s*\d+\s*[←→\-–]", s, re.IGNORECASE):
                continue
            kept.append(raw_ln)
        cleaned_pages.append({
            "metadata": page.get("metadata", {}),
            "text": "\n".join(kept),
        })

    return cleaned_pages


async def process_pdf_from_url(
    pdf_url: str,
    s3_key: str | None = None,
    translate_to_es: bool = False,
) -> List[Dict[str, Any]]:
    pdf_bytes = await fetch_safe_pdf_bytes(pdf_url=pdf_url, s3_key=s3_key)
    return extract_cards_from_pdf_bytes(pdf_bytes, translate_to_es=translate_to_es)


def _normalize_section_bullet_indentation(body: str) -> str:
    """Preserva la indentación de párrafos y sub-viñetas sin tocar bloques de tabla GFM."""
    lines = body.splitlines()
    out: List[str] = []
    in_section_bullet = False
    prev_was_bullet = False

    section_bullet_re = re.compile(r"^- \*\*[^*]{2,80}:\*\*\s*$")

    for raw in lines:
        stripped = raw.strip()
        if not stripped:
            out.append("")
            continue

        # Proteger filas de tabla GFM literalmente
        if _is_table_line(stripped):
            in_section_bullet = False
            prev_was_bullet = False
            out.append(stripped)
            continue

        if re.match(r"^#{1,6}\s+", stripped):
            in_section_bullet = False
            prev_was_bullet = False
            out.append(stripped)
            continue

        if section_bullet_re.match(stripped):
            in_section_bullet = True
            prev_was_bullet = True
            out.append(stripped)
            continue

        is_indented_bullet = bool(re.match(r"^\s+[-*•]\s+", raw))
        is_flat_bullet = bool(re.match(r"^[-*•]\s+", stripped)) and not is_indented_bullet

        if in_section_bullet:
            if is_indented_bullet:
                content = re.sub(r"^\s+[-*•]\s+", "", raw).strip()
                out.append(f"    - {content}")
                prev_was_bullet = True
            elif is_flat_bullet:
                content = re.sub(r"^[-*•]\s+", "", stripped)
                out.append(f"  - {content}")
                prev_was_bullet = True
            elif stripped.startswith(">"):
                in_section_bullet = False
                prev_was_bullet = False
                out.append(raw)
            else:
                out.append(f"  {stripped}")
                prev_was_bullet = False
        else:
            if is_indented_bullet and not prev_was_bullet:
                content = re.sub(r"^\s+[-*•]\s+", "", raw).strip()
                out.append(f"- {content}")
                prev_was_bullet = True
            elif is_indented_bullet:
                content = re.sub(r"^\s+[-*•]\s+", "", raw).strip()
                out.append(f"  - {content}")
                prev_was_bullet = True
            elif is_flat_bullet:
                content = re.sub(r"^[-*•]\s+", "", stripped)
                out.append(f"- {content}")
                prev_was_bullet = True
            else:
                out.append(raw)
                prev_was_bullet = False

    return "\n".join(out).strip()


def extract_cards_from_pdf_bytes(
    pdf_bytes: bytes,
    translate_to_es: bool = False,
) -> List[Dict[str, Any]]:
    """
    Extrae tarjetas estructuradas en Markdown desde los bytes de un PDF usando
    PyMuPDF nativo (`page.find_tables()` + `page.get_text("dict")`).
    - Detecta tablas con bordes y sin bordes (fallback `strategy="text"`) y las
      mantiene como bloques GFM atómicos sin duplicarlas como texto plano.
    - Clasifica encabezados `##` / `###` por tamaño de fuente relativo (`body_size`),
      negrita y numeración jerárquica.
    - Elimina cabeceras/pies repetidos y números de página.
    - Opcionalmente normaliza gallego -> castellano mediante translator.py.
    """
    import pymupdf

    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        body_size = _compute_document_body_size(doc)
        native_pages: List[Dict[str, Any]] = []
        edge_counter: Counter = Counter()

        for page_idx, page in enumerate(doc, start=1):
            blocks = _extract_native_page_blocks(page, body_size)
            text_lines = [b["text"] for b in blocks if b["kind"] != "table"]
            for ln in text_lines[:2] + text_lines[-2:]:
                s = ln.strip()
                if s and len(s) <= 80:
                    edge_counter[s] += 1
            native_pages.append({"page_num": page_idx, "blocks": blocks})
    finally:
        doc.close()

    repeated_edges = (
        {ln for ln, count in edge_counter.items() if count >= 2}
        if len(native_pages) > 1
        else set()
    )

    sections: List[Dict[str, Any]] = []
    current: Dict[str, Any] | None = None

    for page_item in native_pages:
        page_num = int(page_item["page_num"])
        blocks = page_item["blocks"]
        combined_page_text = "\n".join(b["text"] for b in blocks).strip()
        if not combined_page_text:
            continue
        if page_num <= 2 and is_non_pedagogical_page(combined_page_text):
            continue

        total_blocks = len(blocks)
        for b_idx, block in enumerate(blocks):
            kind = block["kind"]

            # Tablas GFM: unidad atómica protegida (nunca pasa por _is_heading_line ni se parte)
            if kind == "table":
                if current is None:
                    current = {
                        "titulo": "Tabla",
                        "lines": ["", block["text"], ""],
                        "pagina": page_num,
                    }
                else:
                    current["lines"].extend(["", block["text"], ""])
                continue

            line = block["text"]
            stripped = line.strip()
            if not stripped:
                continue

            # Filtrar cabeceras/pies repetidos y números de página sueltos
            if re.fullmatch(r"\d{1,3}", stripped) and (b_idx < 3 or b_idx >= total_blocks - 3):
                continue
            if stripped in repeated_edges:
                continue
            if re.match(r"^UD\s*\d+\s*[←→\-–]", stripped, re.IGNORECASE):
                continue

            # Normalizar sub-listas (1..N espacios) a exactamente 2 espacios
            if re.match(r"^\s+[-*•]\s+", line):
                line = re.sub(r"^\s+[-*•]\s+", "  - ", line)
            line = re.sub(r"([\]\.\)])\s+-\s+(\*\*)", r"\1\n- \2", line)
            stripped = line.strip()

            if re.fullmatch(r'[-*•"\'.,;:]+', stripped) or re.fullmatch(r'[-*•]\s*["\'.,;:]+', stripped):
                continue

            in_toc_card = (
                current is not None
                and page_num == current["pagina"]
                and bool(
                    re.search(
                        r"\b(contenidos?|índice|indice|sumario|tabla de contenidos?)\b",
                        current["titulo"],
                        re.IGNORECASE,
                    )
                )
            )
            if in_toc_card:
                current["lines"].append(line)
                continue

            heading_level: Optional[int] = block.get("level") if kind == "heading" else None
            if heading_level is None and _is_heading_line(stripped):
                depth = _numbering_depth(clean_card_title(stripped, "Sección"))
                heading_level = 2 if depth == 1 else 3

            if heading_level is not None:
                title = clean_card_title(stripped, "Sección")
                current_body = "\n".join(current["lines"]).strip() if current is not None else ""
                has_table_in_current = any(_TABLE_SEPARATOR_RE.match(ln.strip()) for ln in (current["lines"] if current else []))

                if heading_level == 3 and current is not None:
                    # Subtítulo real: permanece dentro de la tarjeta actual como ###
                    current["lines"].extend(["", f"### {title}", ""])
                elif current is not None and not current_body:
                    cur_depth = _numbering_depth(current["titulo"])
                    new_depth = _numbering_depth(title)
                    if cur_depth > 0 and (new_depth == 0 or new_depth > cur_depth):
                        current["lines"].append(f"### {title}")
                    else:
                        current["titulo"] = title
                elif current is not None and len(current_body) < 60 and not has_table_in_current:
                    current["lines"].extend(["", f"### {title}", ""])
                else:
                    if current is not None and len(current_body) >= 20:
                        sections.append(current)
                    current = {
                        "titulo": title,
                        "lines": [],
                        "pagina": page_num,
                    }
            else:
                if current is None:
                    current = {
                        "titulo": "Introducción",
                        "lines": [line],
                        "pagina": page_num,
                    }
                else:
                    current["lines"].append(line)

    if current is not None and len("\n".join(current["lines"]).strip()) >= 20:
        sections.append(current)

    cards: List[Dict[str, Any]] = []
    for idx, sec in enumerate(sections):
        body = "\n".join(sec["lines"]).strip()
        body = re.sub(r"\n{3,}", "\n\n", body)
        body = re.sub(r"\n{2,}(  - )", r"\n\1", body)
        body = re.sub(r"</?mark(?:\s[^>]*)?>", "", body, flags=re.IGNORECASE)
        body = re.sub(r"(?m)^\s*[-*•]\s*$\n?", "", body).strip()
        body = _normalize_section_bullet_indentation(body)
        title = sec["titulo"]

        if translate_to_es:
            title = clean_card_title(translate_gl_to_es(title), title)
            body = translate_gl_to_es(body)

        cards.append({
            "titulo": title[:100],
            "contenido": body,
            "orden": idx,
            "pagina": sec["pagina"],
        })

    return cards
