from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

ChatMode = Literal["chat", "card_quiz", "card_summary", "card_highlight"]


class ChatHistoryItem(BaseModel):
    """Turno acotado de historial conversacional enviado al tutor."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(..., min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    """Contrato Pydantic estricto para POST /api/chat y POST /api/chat/stream."""

    model_config = ConfigDict(extra="forbid")

    mode: ChatMode = Field(default="chat")
    query: Optional[str] = Field(default=None, max_length=12000)
    chatInput: Optional[str] = Field(default=None, max_length=12000)
    card_id: Optional[str] = Field(default=None, max_length=120)
    card_text: Optional[str] = Field(default=None, max_length=12000)
    sessionId: Optional[str] = Field(default="default", max_length=120)
    userId: Optional[str] = Field(default="anonymous", max_length=120)
    tenant_id: Optional[str] = Field(default=None, max_length=120)
    tenantId: Optional[str] = Field(default=None, max_length=120)
    asignatura_id: Optional[str] = Field(default=None, max_length=120)
    asignaturaId: Optional[str] = Field(default=None, max_length=120)
    ramaCientifica: Optional[str] = Field(default=None, max_length=80)
    topics: Optional[List[str]] = Field(default=None, max_length=20)
    history: Optional[List[ChatHistoryItem]] = Field(default=None, max_length=6)

    @property
    def resolved_query(self) -> str:
        return (self.query or self.chatInput or "").strip()

    @property
    def resolved_tenant_id(self) -> str:
        return (self.tenant_id or self.tenantId or "").strip()

    @property
    def resolved_asignatura_id(self) -> Optional[str]:
        val = (self.asignatura_id or self.asignaturaId or "").strip()
        return val or None

    @property
    def resolved_card_text(self) -> str:
        return (self.card_text or "").strip()

    @property
    def resolved_topics(self) -> Optional[List[str]]:
        if not self.topics:
            return None
        cleaned = [str(t).strip() for t in self.topics if str(t).strip()][:20]
        return cleaned or None

    @model_validator(mode="after")
    def validate_required_fields(self) -> "ChatRequest":
        if not self.resolved_tenant_id:
            raise ValueError("tenant_id es requerido (fail-closed).")
        if not self.resolved_query:
            raise ValueError("Se requiere 'query' o 'chatInput' no vacío.")
        return self
