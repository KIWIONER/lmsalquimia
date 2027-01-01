from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MIN_CHUNK_CHARS = 20
MAX_CHUNK_CHARS = 12000
MAX_DELETE_CARD_IDS = 500


class PdfStructureRequest(BaseModel):
    """Esquema estricto fail-closed para POST /api/pdf/structure."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, max_length=120)
    pdf_url: Optional[str] = Field(default=None, min_length=1, max_length=2048)
    s3_key: Optional[str] = Field(default=None, min_length=1, max_length=512)

    @model_validator(mode="after")
    def _validate_required_fields(self) -> "PdfStructureRequest":
        if not self.tenant_id.strip():
            raise ValueError("tenant_id es requerido (fail-closed).")
        if not (self.pdf_url or "").strip() and not (self.s3_key or "").strip():
            raise ValueError("pdf_url o s3_key es requerido.")
        return self


class PdfStructure4LayersRequest(BaseModel):
    """Esquema estricto para POST /api/pdf/structure-4layers."""

    model_config = ConfigDict(extra="forbid")

    pdf_url: Optional[str] = Field(default=None, min_length=1, max_length=2048)
    s3_key: Optional[str] = Field(default=None, min_length=1, max_length=512)
    tenant_id: Optional[str] = Field(default=None, min_length=1, max_length=120)
    mode: Optional[Literal["local_gpu", "prod_api"]] = None

    @model_validator(mode="after")
    def _require_source(self) -> "PdfStructure4LayersRequest":
        if not (self.pdf_url or "").strip() and not (self.s3_key or "").strip():
            raise ValueError("pdf_url o s3_key es requerido.")
        return self


class VectorCardInput(BaseModel):
    """Tarjeta individual para indexación controlada en Qdrant."""

    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = Field(default=None, max_length=128)
    titulo: str = Field(default="", max_length=300)
    contenido: str = Field(default="", max_length=20000)
    orden: Optional[int] = Field(default=None, ge=0, le=10000)
    pagina: int = Field(default=1, ge=1, le=5000)
    chunk_index: int = Field(default=0, ge=0, le=10000)
    content_hash: Optional[str] = Field(default=None, max_length=128)
    version: Optional[int] = Field(default=None, ge=1)
    expected_version: Optional[int] = Field(default=None, ge=0)
    needs_review: bool = False
    ocr_needs_review: bool = False


class IndexDocumentVectorsRequest(BaseModel):
    """Esquema estricto fail-closed para POST /api/vector/index-document."""

    model_config = ConfigDict(extra="forbid")

    documento_id: str = Field(..., min_length=1, max_length=128)
    tenant_id: str = Field(..., min_length=1, max_length=120)
    owner_id: str = Field(..., min_length=1, max_length=128)
    asignatura_id: str = Field(..., min_length=1, max_length=128)
    actor_user_id: Optional[str] = Field(default=None, max_length=128)
    asignatura: str = Field(default="general", min_length=1, max_length=120)
    rama_cientifica: str = Field(default="general", min_length=1, max_length=120)
    documento_origen: Optional[str] = Field(default=None, max_length=300)
    estado: Literal["borrador", "publicado"] = "borrador"
    s3_key: Optional[str] = Field(default=None, max_length=512)
    version: int = Field(default=1, ge=1)
    expected_version: Optional[int] = Field(default=None, ge=0)
    cards: list[VectorCardInput] = Field(..., max_length=500)

    @model_validator(mode="after")
    def _reject_blank_required_ids(self) -> "IndexDocumentVectorsRequest":
        for field_name in ("documento_id", "tenant_id", "owner_id", "asignatura_id"):
            val = getattr(self, field_name)
            if not str(val).strip():
                raise ValueError(f"{field_name} no puede estar vacío (fail-closed).")
        return self


class SetDocumentEstadoVectorsRequest(BaseModel):
    """Esquema estricto fail-closed para POST /api/vector/set-estado."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, max_length=120)
    documento_id: str = Field(..., min_length=1, max_length=128)
    estado: Literal["borrador", "publicado"]
    owner_id: Optional[str] = Field(default=None, max_length=128)
    asignatura_id: Optional[str] = Field(default=None, max_length=128)
    actor_user_id: Optional[str] = Field(default=None, max_length=128)

    @field_validator("estado", mode="before")
    @classmethod
    def _normalize_estado(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @model_validator(mode="after")
    def _reject_blank_required_ids(self) -> "SetDocumentEstadoVectorsRequest":
        if not self.tenant_id.strip():
            raise ValueError("tenant_id es requerido (fail-closed).")
        if not self.documento_id.strip():
            raise ValueError("documento_id es requerido.")
        return self


class DeleteDocumentVectorsRequest(BaseModel):
    """Esquema estricto fail-closed para POST /api/vector/delete-document."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, max_length=120)
    documento_id: str = Field(..., min_length=1, max_length=128)
    owner_id: Optional[str] = Field(default=None, max_length=128)
    asignatura_id: Optional[str] = Field(default=None, max_length=128)
    actor_user_id: Optional[str] = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _reject_blank_required_ids(self) -> "DeleteDocumentVectorsRequest":
        if not self.tenant_id.strip():
            raise ValueError("tenant_id es requerido (fail-closed).")
        if not self.documento_id.strip():
            raise ValueError("documento_id es requerido.")
        return self


class DeleteCardsVectorsRequest(BaseModel):
    """Esquema estricto fail-closed para POST /api/vector/delete-cards."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, max_length=120)
    tarjeta_ids: list[Annotated[str, Field(max_length=128)]] = Field(
        default_factory=list,
        max_length=MAX_DELETE_CARD_IDS,
    )
    documento_id: Optional[str] = Field(default=None, max_length=128)
    owner_id: Optional[str] = Field(default=None, max_length=128)
    asignatura_id: Optional[str] = Field(default=None, max_length=128)
    actor_user_id: Optional[str] = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _validate_target(self) -> "DeleteCardsVectorsRequest":
        if not self.tenant_id.strip():
            raise ValueError("tenant_id es requerido (fail-closed).")
        cleaned_ids = [tid.strip() for tid in self.tarjeta_ids if tid.strip()]
        doc_id = (self.documento_id or "").strip()
        if not cleaned_ids and not doc_id:
            raise ValueError("tarjeta_ids o documento_id es requerido.")
        return self


class DeleteAsignaturaVectorsRequest(BaseModel):
    """Esquema estricto fail-closed para POST /api/vector/delete-asignatura."""

    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, max_length=120)
    asignatura_id: str = Field(..., min_length=1, max_length=128)
    asignatura: Optional[str] = Field(default=None, max_length=120)
    owner_id: Optional[str] = Field(default=None, max_length=128)
    actor_user_id: Optional[str] = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _reject_blank_required_ids(self) -> "DeleteAsignaturaVectorsRequest":
        if not self.tenant_id.strip():
            raise ValueError("tenant_id es requerido (fail-closed).")
        if not self.asignatura_id.strip():
            raise ValueError("asignatura_id es requerido (fail-closed).")
        return self
