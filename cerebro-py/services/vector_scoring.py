"""Tokenizador científico, scoring híbrido, modelos y protocolos del repositorio vectorial."""

import hashlib
import math
import re
import unicodedata
from typing import Any, Dict, List, Optional, Protocol, Tuple

from pydantic import BaseModel, Field

from config import EMBEDDING_DIMENSION
from services.embedding_client import EmbeddingDimensionError, validate_embedding_vector

COLLECTION_SCHEMA_V2_INDEXES: Tuple[str, ...] = (
    "estado",
    "asignatura",
    "asignatura_id",
    "tenant_id",
    "owner_id",
    "rama_cientifica",
    "documento_id",
    "tarjeta_id",
    "s3_key",
    "content_hash",
)


class QdrantSchemaMismatchError(RuntimeError):
    """La colección existente en Qdrant no coincide con la dimensión esperada."""


class VectorVersionConflictError(RuntimeError):
    """Conflicto de versión optimista (CAS) al indexar un chunk obsoleto en Qdrant."""


_NTILDE_SENTINEL = "\u0001"
_SCIENTIFIC_TOKEN_RE = re.compile(
    r"°\s*[cf]\b|[a-zñ0-9µμ]+(?:[.,][0-9]+)?(?:[/_-][a-zñ0-9µμ]+(?:[.,][0-9]+)?)*%?"
)


def _fold_accents_preserve_enie(text: str) -> str:
    """
    Normaliza tildes y diéresis (á→a, é→e, í→i, ó→o, ú→u, ü→u) para búsqueda insensible
    a acentos, preservando 'ñ' (evita colisiones año/ano) y símbolos científicos (µ, μ, °).
    """
    protected = text.lower().replace("ñ", _NTILDE_SENTINEL)
    decomposed = unicodedata.normalize("NFD", protected)
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return stripped.replace(_NTILDE_SENTINEL, "ñ")


def tokenize_scientific_terms(text: str) -> List[str]:
    """
    Tokenizador Unicode determinista para español/gallego y vocabulario científico:
    - No parte palabras con tildes, diéresis ni ñ (intrínsecos, pasteurización, niños).
    - Normaliza tildes (búsqueda insensible a acentos) preservando 'ñ'.
    - Preserva unidades, decimales, rangos y fórmulas (72 °C, 95-99%, pH, mg/dL, mmol/L, µg, ATP).
    """
    if not text:
        return []
    normalized = _fold_accents_preserve_enie(text)
    tokens: List[str] = []
    for match in _SCIENTIFIC_TOKEN_RE.findall(normalized):
        tok = re.sub(r"^°\s+([cf])$", r"°\1", match)
        tokens.append(tok)
    return tokens


def compute_deterministic_dense_vector(text: str, dim: int = 64) -> List[float]:
    """Vector denso determinista SOLO para tests herméticos en InMemoryVectorRepository."""
    vec = [0.0] * dim
    tokens = tokenize_scientific_terms(text)
    if not tokens:
        return vec
    for tok in tokens:
        digest = hashlib.sha256(tok.encode("utf-8")).digest()
        idx = int.from_bytes(digest[:2], "big") % dim
        sign = 1.0 if (digest[2] & 1) == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def compute_sparse_terms(text: str) -> Dict[str, float]:
    """Representación dispersa TF normalizada para términos científicos exactos."""
    tokens = tokenize_scientific_terms(text)
    if not tokens:
        return {}
    counts: Dict[str, int] = {}
    for t in tokens:
        counts[t] = counts.get(t, 0) + 1
    total = float(len(tokens))
    return {t: round(c / total, 6) for t, c in counts.items()}


def _extract_collection_vector_size(collection_info: Dict[str, Any]) -> Optional[int]:
    """Extrae la dimensión de vector configurada en la respuesta de GET /collections/{name}."""
    vectors = (
        collection_info.get("result", {})
        .get("config", {})
        .get("params", {})
        .get("vectors")
    )
    if not isinstance(vectors, dict):
        return None
    if "size" in vectors and isinstance(vectors["size"], int):
        return vectors["size"]
    dense = vectors.get("dense")
    if isinstance(dense, dict) and isinstance(dense.get("size"), int):
        return dense["size"]
    return None


def _require_non_empty(value: Optional[str], field_name: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        raise ValueError(f"{field_name} es requerido (fail-closed).")
    return cleaned


def _enforce_published_filter(
    filters: Optional[Dict[str, str]],
    include_drafts: bool,
    *,
    tenant_id: Optional[str] = None,
    asignatura_id: Optional[str] = None,
) -> Dict[str, str]:
    """
    Fuerza tenant_id obligatorio y estado='publicado' salvo include_drafts=True interno.
    Ignora cualquier intento del llamante de relajar u omitir 'estado' cuando include_drafts=False.
    """
    raw_filters = filters or {}
    resolved_tenant = _require_non_empty(
        tenant_id if tenant_id is not None else raw_filters.get("tenant_id"),
        "tenant_id",
    )
    effective = {
        k: v
        for k, v in raw_filters.items()
        if k not in ("estado", "tenant_id") and v
    }
    effective["tenant_id"] = resolved_tenant
    if asignatura_id and asignatura_id.strip():
        effective["asignatura_id"] = asignatura_id.strip()
    if not include_drafts:
        effective["estado"] = "publicado"
    elif raw_filters.get("estado"):
        effective["estado"] = raw_filters["estado"]
    return effective


class HybridVectorRecord(BaseModel):
    id: str
    parent_id: Optional[str] = None
    tenant_id: Optional[str] = None
    owner_id: Optional[str] = None
    asignatura_id: Optional[str] = None
    rama_cientifica: str = "general"
    asignatura: str = "general"
    documento_origen: str = ""
    documento_id: Optional[str] = None
    tarjeta_id: Optional[str] = None
    estado: str = "borrador"  # Fail-closed: requiere 'publicado' explícito para ser visible en RAG
    s3_key: Optional[str] = None
    unidad: str = ""
    pagina_inicio: int = 1
    pagina_fin: int = 1
    contenido_markdown: str
    content_hash: str
    embed_hash: str
    version: int = 1
    metadata: Dict[str, Any] = Field(default_factory=dict)
    embedding: Optional[List[float]] = None
    sparse_terms: Optional[Dict[str, float]] = None


class VectorRepository(Protocol):
    def get_existing_hashes(self, chunk_ids: List[str]) -> Dict[str, Tuple[str, str]]:
        ...

    def upsert_chunk(self, record: HybridVectorRecord) -> bool:
        ...

    def backfill_embedding(
        self, chunk_id: str, new_embed_hash: str, embedding: List[float]
    ) -> bool:
        ...

    def hybrid_search(
        self,
        query_text: str,
        top_k: int = 5,
        filters: Optional[Dict[str, str]] = None,
        include_drafts: bool = False,
        tenant_id: Optional[str] = None,
        asignatura_id: Optional[str] = None,
        score_threshold: Optional[float] = None,
    ) -> List[Dict[str, Any]]:
        ...

    def delete_by_documento_id(
        self,
        documento_id: str,
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> Any:
        ...

    def delete_by_tarjeta_ids(
        self,
        tarjeta_ids: List[str],
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> Any:
        ...

    def delete_by_asignatura(
        self,
        asignatura: str = "",
        *,
        tenant_id: str,
        asignatura_id: Optional[str] = None,
        owner_id: Optional[str] = None,
    ) -> Any:
        ...

    def set_estado_by_documento_id(
        self,
        documento_id: str,
        estado: str,
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> Any:
        ...


def ensure_vector_dim_match(vector: List[float], expected_dim: int = EMBEDDING_DIMENSION) -> List[float]:
    """Alias público de validación estricta de dimensión."""
    if len(vector) != expected_dim:
        raise EmbeddingDimensionError(
            f"Dimensión de embedding inválida: esperada={expected_dim}, recibida={len(vector)}."
        )
    return validate_embedding_vector(vector, expected_dim=expected_dim)


def _matches_filters(rec: HybridVectorRecord, filters: Dict[str, str]) -> bool:
    for key, expected in filters.items():
        if not expected:
            continue
        if getattr(rec, key, None) != expected:
            return False
    return True
