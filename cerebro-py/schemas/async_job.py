import re
from typing import Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, model_validator

JobType = Literal["pdf_structure", "generate_quiz_long", "progress_report"]

_SAFE_TENANT_RE = re.compile(r"^[a-zA-Z0-9_-]{1,120}$")


def validate_s3_key_for_tenant(s3_key: str, tenant_id: str) -> str:
    """Valida que s3_key pertenezca estrictamente al prefijo tenants/{tenant_id}/ sin path traversal."""
    clean_key = (s3_key or "").strip()
    clean_tenant = (tenant_id or "").strip()
    if not clean_tenant or not _SAFE_TENANT_RE.match(clean_tenant):
        raise ValueError("tenant_id inválido o vacío (fail-closed).")
    if not clean_key or ".." in clean_key or "\\" in clean_key:
        raise ValueError("s3_key inválido o con path traversal.")
    expected_prefix = f"tenants/{clean_tenant}/"
    if not clean_key.startswith(expected_prefix):
        raise ValueError(
            f"s3_key fuera del perímetro permitido para el tenant (requiere '{expected_prefix}')."
        )
    return clean_key


class PdfStructureJobPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    s3Key: Optional[str] = Field(default=None, min_length=1, max_length=512)
    s3_key: Optional[str] = Field(default=None, min_length=1, max_length=512)
    asignatura: Optional[str] = Field(default=None, max_length=120)
    documentoId: Optional[str] = Field(default=None, max_length=120)
    document_id: Optional[str] = Field(default=None, max_length=120)
    mode: Optional[Literal["local_gpu", "prod_api"]] = None

    @model_validator(mode="after")
    def _require_key(self) -> "PdfStructureJobPayload":
        key = (self.s3Key or self.s3_key or "").strip()
        if not key:
            raise ValueError("pdf_structure requiere s3Key o s3_key.")
        if not key.lower().endswith(".pdf"):
            raise ValueError("s3_key debe apuntar a un archivo .pdf.")
        return self

    def resolved_s3_key(self) -> str:
        return (self.s3Key or self.s3_key or "").strip()


class GenerateQuizLongJobPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topics: list[str] = Field(..., min_length=1, max_length=25)
    difficulty: int = Field(default=5, ge=1, le=10)
    numQuestions: int = Field(default=10, ge=1, le=50)
    mode: Literal["practice", "exam"] = "practice"


class ProgressReportJobPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    periodDays: int = Field(default=30, ge=1, le=365)


class AsyncJobMessage(BaseModel):
    """Contrato estricto de mensaje SQS para trabajos asíncronos de Alquimia LMS."""

    model_config = ConfigDict(extra="forbid")

    job_id: str = Field(..., min_length=1, max_length=128)
    user_id: str = Field(..., min_length=1, max_length=128)
    tenant_id: str = Field(..., min_length=1, max_length=120)
    owner_id: str = Field(..., min_length=1, max_length=128)
    job_type: JobType
    payload: Union[
        PdfStructureJobPayload,
        GenerateQuizLongJobPayload,
        ProgressReportJobPayload,
    ]
    correlation_id: str = Field(..., min_length=1, max_length=128)
    created_at: str = Field(..., min_length=1, max_length=64)

    @model_validator(mode="after")
    def _validate_tenant_and_payload(self) -> "AsyncJobMessage":
        if not _SAFE_TENANT_RE.match(self.tenant_id.strip()):
            raise ValueError("tenant_id contiene caracteres no permitidos.")
        if self.job_type == "pdf_structure":
            if not isinstance(self.payload, PdfStructureJobPayload):
                raise ValueError("Payload incompatible con job_type='pdf_structure'.")
            validate_s3_key_for_tenant(self.payload.resolved_s3_key(), self.tenant_id)
        elif self.job_type == "generate_quiz_long":
            if not isinstance(self.payload, GenerateQuizLongJobPayload):
                raise ValueError("Payload incompatible con job_type='generate_quiz_long'.")
        elif self.job_type == "progress_report":
            if not isinstance(self.payload, ProgressReportJobPayload):
                raise ValueError("Payload incompatible con job_type='progress_report'.")
        return self
