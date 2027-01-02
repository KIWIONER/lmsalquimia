"""Esquemas Pydantic estrictos para refinamiento 1→1 de tarjetas (POST /api/cards/refine)."""

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

CardRefineAction = Literal[
    "fix_ocr",
    "translate_es",
    "repair_table",
    "organize_headings",
    "custom",
]


class CardRefineRequest(BaseModel):
    """DTO estricto fail-closed para POST /api/cards/refine."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, max_length=120)
    documento_id: Optional[str] = Field(default=None, max_length=128)
    card_id: Optional[str] = Field(default=None, max_length=128)
    titulo: str = Field(..., min_length=1, max_length=300)
    contenido: str = Field(..., min_length=1, max_length=25000)
    instruction: Optional[str] = Field(default=None, max_length=500)
    action: Optional[CardRefineAction] = None
    user_id: Optional[str] = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _reject_blank_required(self) -> "CardRefineRequest":
        for field_name in ("tenant_id", "titulo", "contenido"):
            if not getattr(self, field_name).strip():
                raise ValueError(f"{field_name} no puede estar vacío (fail-closed).")
        return self


class CardRefineVerification(BaseModel):
    """Reporte de verificación devuelto junto a la propuesta (sin escribir en BD)."""

    diff_ok: bool
    missing_in_output: list[str] = Field(default_factory=list)
    invented_in_output: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    src_tables: int = 0
    out_tables: int = 0
    table_structure_preserved: bool = True
    language_is_spanish: bool = True
    language_retried: bool = False
    ocr_score_before: float = 1.0
    ocr_score_after: float = 1.0
    ocr_needs_review: bool = False
    needs_review: bool = False
    warnings: list[str] = Field(default_factory=list)


class CardRefineResponse(BaseModel):
    """Propuesta de tarjeta refinada + reporte de verificación."""

    success: bool = True
    titulo: str
    contenido: str
    verification: CardRefineVerification
    provider: str = ""
    model: str = ""
    latency_ms: float = 0.0
