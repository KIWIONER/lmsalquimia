"""Tests unitarios PR-PDF-1: extracción nativa de tablas/títulos, idioma y guardrails."""

from __future__ import annotations

import json

import pymupdf
import pytest

from schemas.llm import LLMRouterRequest
from services.health_pdf_pipeline import (
    _count_gfm_tables,
    is_already_clean_spanish,
    process_pdf_with_4_layers,
)
from services.llm_router import create_router_for_mode
from services.pdf_cleaner import assess_ocr_quality
from services.pdf_service import extract_cards_from_pdf_bytes


def _make_borderless_table_pdf() -> bytes:
    """Genera un PDF en memoria con un título grande, un subtítulo y una tabla sin bordes."""
    doc = pymupdf.open()
    page = doc.new_page()

    # Cuerpo normal para fijar body_size ~ 10pt
    for i in range(6):
        page.insert_text(
            (50, 140 + i * 16),
            "Los nutrientes esenciales deben aportarse diariamente en cantidades adecuadas para la salud.",
            fontsize=10,
        )

    # Título principal (>= 1.4x body_size -> ## / nueva tarjeta)
    page.insert_text((50, 60), "Composición nutricional básica", fontsize=18, fontname="hebo")

    # Subtítulo (>= 1.15x body_size -> ### dentro de la tarjeta)
    page.insert_text((50, 100), "Resumen de valores por ración", fontsize=12.5, fontname="hebo")

    # Tabla SIN bordes (columnas alineadas por x)
    rows = [
        ("Nutriente", "Cantidad", "Unidad"),
        ("Proteínas", "25", "g"),
        ("Lípidos", "10", "g"),
        ("Vitamina C", "80", "mg"),
    ]
    xs = [60, 220, 360]
    y0 = 280
    for r_idx, row in enumerate(rows):
        for c_idx, cell in enumerate(row):
            page.insert_text(
                (xs[c_idx], y0 + r_idx * 20),
                cell,
                fontsize=10,
                fontname="hebo" if r_idx == 0 else "helv",
            )

    pdf_bytes = doc.tobytes()
    doc.close()
    return pdf_bytes


def _make_typography_hierarchy_pdf() -> bytes:
    """Genera un PDF con H2 (18pt), H3 (12.5pt) y negrita aislada."""
    doc = pymupdf.open()
    page = doc.new_page()

    page.insert_text((50, 60), "Macronutrientes en clínica", fontsize=18, fontname="hebo")
    page.insert_text((50, 95), "Clasificación energética", fontsize=12.5, fontname="hebo")
    for i in range(6):
        page.insert_text(
            (50, 125 + i * 16),
            "Los hidratos de carbono aportan 4 kcal por gramo y son la fuente energética principal.",
            fontsize=10,
        )
    page.insert_text((50, 240), "Funciones clave", fontsize=10, fontname="hebo")
    page.insert_text(
        (50, 265),
        "Mantienen la glucemia estable y ahorran proteínas musculares durante el ayuno.",
        fontsize=10,
    )

    pdf_bytes = doc.tobytes()
    doc.close()
    return pdf_bytes


def test_borderless_table_extracted_as_atomic_gfm_and_not_duplicated():
    pdf_bytes = _make_borderless_table_pdf()
    cards = extract_cards_from_pdf_bytes(pdf_bytes)

    assert len(cards) >= 1
    combined = "\n\n".join(c["contenido"] for c in cards)
    assert _count_gfm_tables(combined) >= 1
    assert "| Nutriente | Cantidad | Unidad |" in combined
    assert "| --- | --- | --- |" in combined
    assert "| Proteínas | 25 | g |" in combined
    assert "| 80 | mg |" in combined
    # La tabla debe permanecer íntegra en una sola tarjeta
    cards_with_table = [c for c in cards if _count_gfm_tables(c["contenido"]) >= 1]
    assert len(cards_with_table) == 1
    # No debe duplicarse como líneas planas sueltas fuera de la tabla
    non_table_lines = [ln for ln in cards_with_table[0]["contenido"].splitlines() if not ln.strip().startswith("|")]
    assert not any(ln.strip() == "Vitamina C" for ln in non_table_lines)


def test_headings_classified_by_font_size_and_bold():
    pdf_bytes = _make_typography_hierarchy_pdf()
    cards = extract_cards_from_pdf_bytes(pdf_bytes)

    assert len(cards) == 1
    assert cards[0]["titulo"] == "Macronutrientes en clínica"
    assert "### Clasificación energética" in cards[0]["contenido"]
    assert "### Funciones clave" in cards[0]["contenido"]


def test_fast_path_rejects_galician_without_legacy_35_words_and_english():
    # Gallego cotidiano sin las ~35 palabras antiguas ('unha', 'auga', 'graxa', 'tamén', 'polo'...)
    assert is_already_clean_spanish(
        "Peixes e derivados",
        "O peixe, o leite, os ovos e o queixo non teñen o mesmo xeito de absorción do calcio da dieta.",
    ) is False

    # Inglés científico tampoco debe entrar en FAST_PATH_ES
    assert is_already_clean_spanish(
        "Macronutrient intake",
        "The study evaluates protein intake and nutritional status in patients with chronic disease.",
    ) is False

    # Castellano limpio sigue entrando en FAST_PATH_ES
    assert is_already_clean_spanish(
        "Pasteurización",
        "- Estos microorganismos no son destruidos.\n- Hay dos tipos según el proceso.",
    ) is True


@pytest.mark.asyncio
async def test_guardrail_table_structure_preserved_flags_dropped_table():
    pdf_bytes = _make_borderless_table_pdf()

    async def llm_drops_table(provider: str, model: str, req: LLMRouterRequest):
        return {
            "text": json.dumps(
                {
                    "titulo": "Composición nutricional básica",
                    "contenido_markdown": "- Proteínas: 25 g\n- Lípidos: 10 g\n- Vitamina C: 80 mg",
                }
            ),
            "input_tokens": 30,
            "output_tokens": 25,
        }

    router = create_router_for_mode(mode="prod_api", provider_caller=llm_drops_table)
    res = await process_pdf_with_4_layers(
        pdf_bytes,
        mode="prod_api",
        router=router,
        enable_language_fast_path=False,
    )

    table_cards = [c for c in res["cards"] if c["review_notes"].get("src_tables", 0) >= 1]
    assert len(table_cards) == 1
    assert table_cards[0]["needs_review"] is True
    assert table_cards[0]["review_notes"]["reason"] == "table_structure_lost"


@pytest.mark.asyncio
async def test_guardrail_language_check_retries_once_and_recovers():
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text(
        (50, 70),
        "1. Peixes e leite",
        fontsize=16,
        fontname="hebo",
    )
    page.insert_text(
        (50, 110),
        "O peixe e o leite non teñen o mesmo contido de calcio (120 mg) na dieta.",
        fontsize=10,
    )
    pdf_bytes = doc.tobytes()
    doc.close()

    calls: list[str] = []

    async def fake_llm(provider: str, model: str, req: LLMRouterRequest):
        calls.append(req.system_prompt or "")
        if len(calls) == 1:
            # 1er intento: deja texto en gallego
            return {
                "text": json.dumps(
                    {
                        "titulo": "1. Peixes e leite",
                        "contenido_markdown": "O peixe e o leite non teñen o mesmo contido de calcio (120 mg).",
                    }
                ),
                "input_tokens": 20,
                "output_tokens": 20,
            }
        # 2º intento (reforzado): devuelve castellano limpio
        return {
            "text": json.dumps(
                {
                    "titulo": "1. Pescados y leche",
                    "contenido_markdown": "El pescado y la leche no tienen el mismo contenido de calcio (120 mg) en la dieta.",
                }
            ),
            "input_tokens": 20,
            "output_tokens": 20,
        }

    router = create_router_for_mode(mode="prod_api", provider_caller=fake_llm)
    res = await process_pdf_with_4_layers(pdf_bytes, mode="prod_api", router=router)

    assert len(calls) == 2
    assert "ATENCIÓN CRÍTICA" in calls[1]
    assert len(res["cards"]) == 1
    assert res["cards"][0]["needs_review"] is False
    assert res["cards"][0]["review_notes"]["language_retried"] is True
    assert "Pescados y leche" in res["cards"][0]["titulo"]


@pytest.mark.asyncio
async def test_guardrail_language_check_marks_needs_review_if_retry_still_galician():
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((50, 70), "1. Peixes e leite", fontsize=16, fontname="hebo")
    page.insert_text(
        (50, 110),
        "O peixe e o leite non teñen o mesmo contido de calcio (120 mg) na dieta.",
        fontsize=10,
    )
    pdf_bytes = doc.tobytes()
    doc.close()

    calls = 0

    async def always_galician(provider: str, model: str, req: LLMRouterRequest):
        nonlocal calls
        calls += 1
        return {
            "text": json.dumps(
                {
                    "titulo": "1. Peixes e leite",
                    "contenido_markdown": "O peixe e o leite non teñen o mesmo contido de calcio (120 mg).",
                }
            ),
            "input_tokens": 20,
            "output_tokens": 20,
        }

    router = create_router_for_mode(mode="prod_api", provider_caller=always_galician)
    res = await process_pdf_with_4_layers(pdf_bytes, mode="prod_api", router=router)

    assert calls == 2
    assert res["cards"][0]["needs_review"] is True
    assert res["cards"][0]["review_notes"]["reason"] == "residual_non_spanish_language"


def test_assess_ocr_quality_allows_scientific_acronyms():
    text = "Según FAO y EFSA la RDA de vitamina B12 aporta 2400 KCAL al estudiar el DNA y RNA según la OMS."
    check = assess_ocr_quality(text)
    assert check["needs_review"] is False
    assert check["score"] >= 0.75
    assert "unexpected_mid_sentence_caps" not in check["reasons"]
