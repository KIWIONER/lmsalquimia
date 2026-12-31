from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator


class QuizQuestion(BaseModel):
    id: str = Field(..., description="Identificador único de la pregunta")
    text: str = Field(..., min_length=15, description="Enunciado clínico/académico de la pregunta")
    options: List[str] = Field(..., min_length=4, max_length=4, description="Exactamente 4 alternativas de respuesta")
    correctAnswer: int = Field(..., ge=0, le=3, description="Índice de la respuesta correcta (0 a 3)")
    rationale: str = Field(..., description="Justificación clínica y evidencia científica de la respuesta correcta")
    hint: str = Field(..., description="Pista orientativa para el modo de estudio/práctica")


class QuizGenerationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tenant_id: str = Field(..., min_length=1, description="Identificador obligatorio del tenant (fail-closed)")
    topics: List[str] = Field(default_factory=list, max_length=20, description="Lista de slugs o nombres de unidades temáticas seleccionadas")
    difficulty: int = Field(default=5, ge=1, le=10, description="Nivel de dificultad (1 a 10)")
    numQuestions: int = Field(default=10, ge=1, le=25, description="Número de preguntas a generar")
    mode: Literal["practice", "exam"] = Field(default="practice", description="Modo: 'practice' o 'exam'")
    sessionId: Optional[str] = None

    @field_validator("tenant_id")
    @classmethod
    def validate_non_empty_tenant(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("tenant_id no puede estar vacío (fail-closed).")
        return cleaned


class QuizGenerationResponse(BaseModel):
    success: bool
    count: int
    questions: List[QuizQuestion]
    source: str = Field(default="cerebro_py_engine")
    error: Optional[str] = None
