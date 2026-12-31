"""
Repositorio Vectorial Desacoplado con Búsqueda Híbrida (Densa + Dispersa) e Idempotencia Doble-Hash.
LMS Alquimia - Fase 3: RAG Científico en Qdrant (alquimia_ciencia_v2, BAAI/bge-m3 1024d).

Esquema v2:
- Vector denso: `EMBEDDING_DIMENSION` (1024d) con distancia Cosine.
- Vector disperso científico: `sparse_terms` (TF normalizado que preserva unidades y fórmulas
  como mmol/L, µg, ATP, CYP3A4) almacenado en payload para reranking híbrido explícito.
- Índices keyword: estado, asignatura, rama_cientifica, documento_id, tarjeta_id, s3_key, content_hash.
- Fail-closed estricto:
  - Sin fallback a vectores cero, aleatorios, hash o mock en QdrantVectorRepository.
  - Aborta con QdrantSchemaMismatchError si la colección existente no coincide en dimensión.
  - Filtro obligatorio estado = 'publicado' salvo flag interno explícito include_drafts=True.
"""
import hashlib
import math
import re
import time
import unicodedata
from typing import Any, Dict, List, Optional, Protocol, Tuple

import httpx
from pydantic import BaseModel, Field

from config import (
    EMBEDDING_DIMENSION,
    QDRANT_API_KEY,
    QDRANT_COLLECTION,
    QDRANT_SCORE_THRESHOLD,
    QDRANT_URL,
)
from services.embedding_client import (
    EmbeddingClient,
    EmbeddingDimensionError,
    EmbeddingUnavailableError,
    HttpEmbeddingClient,
    validate_embedding_vector,
)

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


class InMemoryVectorRepository:
    """Implementación en memoria con scoring híbrido (coseno denso + sparse exacto) para tests."""

    def __init__(self) -> None:
        self._store: Dict[str, HybridVectorRecord] = {}

    def get_existing_hashes(self, chunk_ids: List[str]) -> Dict[str, Tuple[str, str]]:
        return {
            cid: (self._store[cid].content_hash, self._store[cid].embed_hash)
            for cid in chunk_ids
            if cid in self._store
        }

    def upsert_chunk(
        self,
        record: HybridVectorRecord,
        *,
        expected_version: Optional[int] = None,
    ) -> bool:
        _require_non_empty(record.tenant_id, "tenant_id")
        _require_non_empty(record.owner_id, "owner_id")
        _require_non_empty(record.asignatura_id, "asignatura_id")
        existing = self._store.get(record.id)
        if existing is not None:
            if expected_version is not None and existing.version != expected_version:
                raise VectorVersionConflictError(
                    f"Conflicto CAS en {record.id}: esperada v{expected_version}, actual v{existing.version}."
                )
            if existing.version > record.version:
                raise VectorVersionConflictError(
                    f"Escritura obsoleta descartada en {record.id}: entrante v{record.version} < actual v{existing.version}."
                )
        elif expected_version is not None and expected_version != 0:
            raise VectorVersionConflictError(
                f"Conflicto CAS en {record.id}: esperada v{expected_version}, el punto no existe."
            )
        if record.embedding is None:
            record.embedding = compute_deterministic_dense_vector(record.contenido_markdown)
        if record.sparse_terms is None:
            record.sparse_terms = compute_sparse_terms(record.contenido_markdown)
        self._store[record.id] = record
        return True

    def backfill_embedding(
        self, chunk_id: str, new_embed_hash: str, embedding: List[float]
    ) -> bool:
        if chunk_id not in self._store:
            return False
        rec = self._store[chunk_id]
        rec.embed_hash = new_embed_hash
        rec.embedding = embedding
        return True

    def delete_by_documento_id(
        self,
        documento_id: str,
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> int:
        doc_id = _require_non_empty(documento_id, "documento_id")
        tid = _require_non_empty(tenant_id, "tenant_id")
        oid = (owner_id or "").strip() or None
        to_delete = [
            cid
            for cid, rec in self._store.items()
            if rec.documento_id == doc_id
            and rec.tenant_id == tid
            and (oid is None or rec.owner_id == oid)
        ]
        for cid in to_delete:
            del self._store[cid]
        return len(to_delete)

    def delete_by_tarjeta_ids(
        self,
        tarjeta_ids: List[str],
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> int:
        tid = _require_non_empty(tenant_id, "tenant_id")
        oid = (owner_id or "").strip() or None
        clean_ids = {str(cid).strip() for cid in tarjeta_ids if str(cid).strip()}
        if not clean_ids:
            return 0
        to_delete = [
            cid
            for cid, rec in self._store.items()
            if rec.tarjeta_id in clean_ids
            and rec.tenant_id == tid
            and (oid is None or rec.owner_id == oid)
        ]
        for cid in to_delete:
            del self._store[cid]
        return len(to_delete)

    def delete_by_asignatura(
        self,
        asignatura: str = "",
        *,
        tenant_id: str,
        asignatura_id: Optional[str] = None,
        owner_id: Optional[str] = None,
    ) -> int:
        tid = _require_non_empty(tenant_id, "tenant_id")
        aid = (asignatura_id or "").strip() or None
        subject = (asignatura or "").strip() or None
        if not aid and not subject:
            raise ValueError("asignatura_id o asignatura es requerida")
        oid = (owner_id or "").strip() or None
        to_delete = [
            cid
            for cid, rec in self._store.items()
            if rec.tenant_id == tid
            and (aid is None or rec.asignatura_id == aid)
            and (aid is not None or rec.asignatura == subject)
            and (oid is None or rec.owner_id == oid)
        ]
        for cid in to_delete:
            del self._store[cid]
        return len(to_delete)

    def set_estado_by_documento_id(
        self,
        documento_id: str,
        estado: str,
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> int:
        doc_id = _require_non_empty(documento_id, "documento_id")
        tid = _require_non_empty(tenant_id, "tenant_id")
        oid = (owner_id or "").strip() or None
        normalized_estado = estado.strip().lower()
        if normalized_estado not in ("borrador", "publicado"):
            raise ValueError("estado debe ser 'borrador' o 'publicado'")
        updated = 0
        for rec in self._store.values():
            if (
                rec.documento_id == doc_id
                and rec.tenant_id == tid
                and (oid is None or rec.owner_id == oid)
            ):
                rec.estado = normalized_estado
                updated += 1
        return updated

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
        q_dense = compute_deterministic_dense_vector(query_text)
        q_sparse = compute_sparse_terms(query_text)
        effective_filters = _enforce_published_filter(
            filters,
            include_drafts=include_drafts,
            tenant_id=tenant_id,
            asignatura_id=asignatura_id,
        )

        effective_threshold = QDRANT_SCORE_THRESHOLD if score_threshold is None else float(score_threshold)
        scored: List[Tuple[float, HybridVectorRecord]] = []
        for rec in self._store.values():
            if not _matches_filters(rec, effective_filters):
                continue
            # Descarte defensivo explícito de borradores/payloads incompletos
            if not include_drafts and rec.estado != "publicado":
                continue

            dense_vec = rec.embedding or compute_deterministic_dense_vector(rec.contenido_markdown)
            dense_score = sum(a * b for a, b in zip(q_dense, dense_vec))

            sparse_vec = rec.sparse_terms or compute_sparse_terms(rec.contenido_markdown)
            sparse_score = sum(q_sparse.get(k, 0.0) * v for k, v in sparse_vec.items())

            # Combinación híbrida ponderada: semántica + coincidencia exacta científica
            hybrid_score = 0.4 * dense_score + 0.6 * min(1.0, sparse_score * 5.0)
            if hybrid_score < effective_threshold:
                continue
            scored.append((hybrid_score, rec))

        scored.sort(key=lambda item: item[0], reverse=True)
        return [
            {
                "id": rec.id,
                "score": round(score, 4),
                "estado": rec.estado,
                "tenant_id": rec.tenant_id,
                "owner_id": rec.owner_id,
                "asignatura_id": rec.asignatura_id,
                "rama_cientifica": rec.rama_cientifica,
                "asignatura": rec.asignatura,
                "documento_origen": rec.documento_origen,
                "documento_id": rec.documento_id,
                "tarjeta_id": rec.tarjeta_id,
                "unidad": rec.unidad,
                "s3_key": rec.s3_key,
                "content_hash": rec.content_hash,
                "version": rec.version,
                "pagina_inicio": rec.pagina_inicio,
                "contenido_markdown": rec.contenido_markdown,
            }
            for score, rec in scored[:top_k]
        ]


_RETRYABLE_STATUS_CODES = frozenset({502, 503, 504})


class QdrantVectorRepository:
    """Cliente REST fail-closed para Qdrant v2 (1024d Cosine + sparse_terms + payload indexes)."""

    def __init__(
        self,
        url: str = QDRANT_URL,
        api_key: str = QDRANT_API_KEY,
        collection: str = QDRANT_COLLECTION,
        vector_size: int = EMBEDDING_DIMENSION,
        embedding_client: Optional[EmbeddingClient] = None,
        http_client: Optional[httpx.Client] = None,
        timeout_s: float = 10.0,
        max_retries: int = 2,
        retry_backoff_s: float = 0.2,
    ) -> None:
        cleaned_url = (url or "").strip().rstrip("/")
        if not cleaned_url:
            raise EmbeddingUnavailableError(
                "QDRANT_URL no está configurado. Prohibido usar fallback local 127.0.0.1:6333 en producción."
            )
        self.url = cleaned_url
        self.api_key = api_key
        self.collection = collection
        self.vector_size = int(vector_size)
        self._owns_embedding_client = embedding_client is None
        self.embedding_client: EmbeddingClient = embedding_client or HttpEmbeddingClient(
            dimension=self.vector_size
        )
        self._http_client = http_client
        self._owned_client: Optional[httpx.Client] = None
        self.timeout_s = float(timeout_s)
        self.max_retries = max(0, int(max_retries))
        self.retry_backoff_s = max(0.0, float(retry_backoff_s))

    def _get_client(self) -> httpx.Client:
        if self._http_client is not None:
            return self._http_client
        if self._owned_client is None or self._owned_client.is_closed:
            self._owned_client = httpx.Client(timeout=self.timeout_s)
        return self._owned_client

    def close(self) -> None:
        if self._owned_client is not None and not self._owned_client.is_closed:
            self._owned_client.close()
        self._owned_client = None
        if self._owns_embedding_client and hasattr(self.embedding_client, "close"):
            self.embedding_client.close()

    def __enter__(self) -> "QdrantVectorRepository":
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def _headers(self) -> Dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["api-key"] = self.api_key
        return headers

    def _request(
        self,
        method: str,
        path: str,
        *,
        idempotent: bool = False,
        **kwargs: Any,
    ) -> httpx.Response:
        url = f"{self.url}{path}"
        client = self._get_client()
        retries = self.max_retries if idempotent else 0
        for attempt in range(retries + 1):
            try:
                res = client.request(method, url, headers=self._headers(), **kwargs)
                if res.status_code in _RETRYABLE_STATUS_CODES and attempt < retries:
                    if self.retry_backoff_s > 0:
                        time.sleep(self.retry_backoff_s * (2 ** attempt))
                    continue
                return res
            except (httpx.ConnectError, httpx.TimeoutException):
                if attempt < retries:
                    if self.retry_backoff_s > 0:
                        time.sleep(self.retry_backoff_s * (2 ** attempt))
                    continue
                raise
        raise RuntimeError("Reintentos HTTP agotados inesperadamente.")

    def _ensure_payload_indexes(self) -> None:
        for field_name in COLLECTION_SCHEMA_V2_INDEXES:
            res = self._request(
                "PUT",
                f"/collections/{self.collection}/index",
                idempotent=True,
                json={"field_name": field_name, "field_schema": "keyword"},
            )
            res.raise_for_status()

    def ensure_collection(self) -> None:
        res = self._request("GET", f"/collections/{self.collection}", idempotent=True)
        if res.status_code == 404:
            create_res = self._request(
                "PUT",
                f"/collections/{self.collection}",
                idempotent=True,
                json={
                    "vectors": {"size": self.vector_size, "distance": "Cosine"},
                },
            )
            create_res.raise_for_status()
            self._ensure_payload_indexes()
            return

        res.raise_for_status()
        existing_size = _extract_collection_vector_size(res.json())
        if existing_size != self.vector_size:
            raise QdrantSchemaMismatchError(
                f"La colección Qdrant '{self.collection}' tiene dimensión {existing_size}, "
                f"pero se requiere {self.vector_size}. Abortando (fail-closed) sin modificarla."
            )
        self._ensure_payload_indexes()

    def get_existing_hashes(self, chunk_ids: List[str]) -> Dict[str, Tuple[str, str]]:
        if not chunk_ids:
            return {}
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points",
            idempotent=True,
            json={"ids": chunk_ids, "with_payload": ["content_hash", "embed_hash"]},
        )
        if res.status_code != 200:
            return {}
        out: Dict[str, Tuple[str, str]] = {}
        for pt in res.json().get("result", []):
            payload = pt.get("payload", {})
            if "content_hash" in payload and "embed_hash" in payload:
                out[str(pt["id"])] = (payload["content_hash"], payload["embed_hash"])
        return out

    def get_existing_versions(self, chunk_ids: List[str]) -> Dict[str, int]:
        if not chunk_ids:
            return {}
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points",
            idempotent=True,
            json={"ids": chunk_ids, "with_payload": ["version"]},
        )
        if res.status_code != 200:
            return {}
        out: Dict[str, int] = {}
        for pt in res.json().get("result", []):
            payload = pt.get("payload") or {}
            if "version" in payload and isinstance(payload["version"], int):
                out[str(pt["id"])] = payload["version"]
        return out

    def upsert_chunk(
        self,
        record: HybridVectorRecord,
        *,
        expected_version: Optional[int] = None,
    ) -> bool:
        _require_non_empty(record.tenant_id, "tenant_id")
        _require_non_empty(record.owner_id, "owner_id")
        _require_non_empty(record.asignatura_id, "asignatura_id")
        if expected_version is not None or record.version > 1:
            existing_versions = self.get_existing_versions([record.id])
            current_ver = existing_versions.get(record.id)
            if expected_version is not None:
                if current_ver is None and expected_version != 0:
                    raise VectorVersionConflictError(
                        f"Conflicto CAS en {record.id}: esperada v{expected_version}, el punto no existe."
                    )
                if current_ver is not None and current_ver != expected_version:
                    raise VectorVersionConflictError(
                        f"Conflicto CAS en {record.id}: esperada v{expected_version}, actual v{current_ver}."
                    )
            if current_ver is not None and current_ver > record.version:
                raise VectorVersionConflictError(
                    f"Escritura obsoleta descartada en {record.id}: entrante v{record.version} < actual v{current_ver}."
                )
        raw_vec = (
            record.embedding
            if record.embedding is not None
            else self.embedding_client.embed_query(record.contenido_markdown)
        )
        dense_vec = validate_embedding_vector(raw_vec, expected_dim=self.vector_size)
        sparse = record.sparse_terms or compute_sparse_terms(record.contenido_markdown)
        res = self._request(
            "PUT",
            f"/collections/{self.collection}/points",
            idempotent=True,
            json={
                "points": [
                    {
                        "id": record.id,
                        "vector": dense_vec,
                        "payload": {
                            "parent_id": record.parent_id,
                            "tenant_id": record.tenant_id,
                            "owner_id": record.owner_id,
                            "asignatura_id": record.asignatura_id,
                            "rama_cientifica": record.rama_cientifica,
                            "asignatura": record.asignatura,
                            "documento_origen": record.documento_origen,
                            "documento_id": record.documento_id,
                            "tarjeta_id": record.tarjeta_id,
                            "estado": record.estado,
                            "s3_key": record.s3_key,
                            "unidad": record.unidad,
                            "pagina_inicio": record.pagina_inicio,
                            "pagina_fin": record.pagina_fin,
                            "contenido_markdown": record.contenido_markdown,
                            "content_hash": record.content_hash,
                            "embed_hash": record.embed_hash,
                            "version": record.version,
                            "sparse_terms": sparse,
                        },
                    }
                ]
            },
        )
        res.raise_for_status()
        return True

    def backfill_embedding(
        self, chunk_id: str, new_embed_hash: str, embedding: List[float]
    ) -> bool:
        dense_vec = validate_embedding_vector(embedding, expected_dim=self.vector_size)
        vec_res = self._request(
            "PUT",
            f"/collections/{self.collection}/points/vectors",
            idempotent=True,
            json={"points": [{"id": chunk_id, "vector": dense_vec}]},
        )
        vec_res.raise_for_status()
        payload_res = self._request(
            "POST",
            f"/collections/{self.collection}/points/payload",
            idempotent=True,
            params={"wait": "true"},
            json={"payload": {"embed_hash": new_embed_hash}, "points": [chunk_id]},
        )
        payload_res.raise_for_status()
        return True

    def count_points(self, exact: bool = True) -> int:
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/count",
            idempotent=True,
            json={"exact": exact},
        )
        res.raise_for_status()
        return int(res.json().get("result", {}).get("count", 0))

    def scroll_sample(self, limit: int = 3) -> List[Dict[str, Any]]:
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/scroll",
            idempotent=True,
            json={"limit": limit, "with_payload": True, "with_vector": False},
        )
        res.raise_for_status()
        return list(res.json().get("result", {}).get("points", []))

    def scroll_page(
        self,
        limit: int = 100,
        offset: Any = None,
        with_payload: bool | List[str] = True,
    ) -> Tuple[List[Dict[str, Any]], Any]:
        body: Dict[str, Any] = {
            "limit": limit,
            "with_payload": with_payload,
            "with_vector": False,
        }
        if offset is not None:
            body["offset"] = offset
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/scroll",
            idempotent=True,
            json=body,
        )
        res.raise_for_status()
        result = res.json().get("result", {})
        return list(result.get("points", [])), result.get("next_page_offset")

    def batch_set_payload(self, updates: List[Tuple[str, Dict[str, Any]]]) -> int:
        """Actualiza solo campos de payload en lote sin tocar vectores densos ni hashes."""
        if not updates:
            return 0
        operations = [
            {"set_payload": {"payload": payload, "points": [point_id]}}
            for point_id, payload in updates
        ]
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/batch",
            json={"operations": operations},
        )
        res.raise_for_status()
        return len(updates)

    def delete_by_documento_id(
        self,
        documento_id: str,
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> bool:
        """Elimina puntos asociados a un documento_id acotado a tenant_id (y owner_id opcional)."""
        doc_id = _require_non_empty(documento_id, "documento_id")
        tid = _require_non_empty(tenant_id, "tenant_id")
        must: List[Dict[str, Any]] = [
            {"key": "tenant_id", "match": {"value": tid}},
            {"key": "documento_id", "match": {"value": doc_id}},
        ]
        if owner_id and owner_id.strip():
            must.append({"key": "owner_id", "match": {"value": owner_id.strip()}})
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/delete",
            idempotent=True,
            params={"wait": "true"},
            json={"filter": {"must": must}},
        )
        res.raise_for_status()
        return True

    def delete_by_tarjeta_ids(
        self,
        tarjeta_ids: List[str],
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> bool:
        """Elimina puntos asociados a tarjeta_ids acotado a tenant_id (y owner_id opcional)."""
        tid = _require_non_empty(tenant_id, "tenant_id")
        clean_ids = list(dict.fromkeys(str(cid).strip() for cid in tarjeta_ids if str(cid).strip()))
        if not clean_ids:
            return False
        must: List[Dict[str, Any]] = [
            {"key": "tenant_id", "match": {"value": tid}},
            {"key": "tarjeta_id", "match": {"any": clean_ids}},
        ]
        if owner_id and owner_id.strip():
            must.append({"key": "owner_id", "match": {"value": owner_id.strip()}})
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/delete",
            idempotent=True,
            params={"wait": "true"},
            json={"filter": {"must": must}},
        )
        res.raise_for_status()
        return True

    def delete_by_asignatura(
        self,
        asignatura: str = "",
        *,
        tenant_id: str,
        asignatura_id: Optional[str] = None,
        owner_id: Optional[str] = None,
    ) -> bool:
        """Elimina puntos asociados a una asignatura acotado a tenant_id (+ asignatura_id / owner_id)."""
        tid = _require_non_empty(tenant_id, "tenant_id")
        aid = (asignatura_id or "").strip() or None
        subject = (asignatura or "").strip() or None
        if not aid and not subject:
            raise ValueError("asignatura_id o asignatura es requerida")
        must: List[Dict[str, Any]] = [{"key": "tenant_id", "match": {"value": tid}}]
        if aid:
            must.append({"key": "asignatura_id", "match": {"value": aid}})
        elif subject:
            must.append({"key": "asignatura", "match": {"value": subject}})
        if owner_id and owner_id.strip():
            must.append({"key": "owner_id", "match": {"value": owner_id.strip()}})
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/delete",
            idempotent=True,
            params={"wait": "true"},
            json={"filter": {"must": must}},
        )
        res.raise_for_status()
        return True

    def set_estado_by_documento_id(
        self,
        documento_id: str,
        estado: str,
        *,
        tenant_id: str,
        owner_id: Optional[str] = None,
    ) -> bool:
        """Actualiza 'estado' ('borrador' | 'publicado') por documento_id acotado a tenant_id."""
        doc_id = _require_non_empty(documento_id, "documento_id")
        tid = _require_non_empty(tenant_id, "tenant_id")
        normalized_estado = estado.strip().lower()
        if normalized_estado not in ("borrador", "publicado"):
            raise ValueError("estado debe ser 'borrador' o 'publicado'")
        must: List[Dict[str, Any]] = [
            {"key": "tenant_id", "match": {"value": tid}},
            {"key": "documento_id", "match": {"value": doc_id}},
        ]
        if owner_id and owner_id.strip():
            must.append({"key": "owner_id", "match": {"value": owner_id.strip()}})
        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/payload",
            idempotent=True,
            params={"wait": "true"},
            json={
                "payload": {"estado": normalized_estado},
                "filter": {"must": must},
            },
        )
        res.raise_for_status()
        return True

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
        effective_threshold = QDRANT_SCORE_THRESHOLD if score_threshold is None else float(score_threshold)
        q_dense = validate_embedding_vector(
            self.embedding_client.embed_query(query_text),
            expected_dim=self.vector_size,
        )
        q_sparse = compute_sparse_terms(query_text)
        effective_filters = _enforce_published_filter(
            filters,
            include_drafts=include_drafts,
            tenant_id=tenant_id,
            asignatura_id=asignatura_id,
        )

        qdrant_filter = {
            "must": [
                {"key": k, "match": {"value": v}}
                for k, v in effective_filters.items()
                if v
            ]
        }

        res = self._request(
            "POST",
            f"/collections/{self.collection}/points/search",
            idempotent=True,
            json={
                "vector": q_dense,
                "filter": qdrant_filter,
                "limit": max(top_k * 2, 10),
                "with_payload": True,
            },
        )
        res.raise_for_status()
        candidates = res.json().get("result", [])

        reranked: List[Tuple[float, Dict[str, Any]]] = []
        for item in candidates:
            payload = item.get("payload") or {}
            # Descarte defensivo: nunca devolver borradores o puntos sin estado='publicado'
            if not include_drafts and payload.get("estado") != "publicado":
                continue

            dense_score = float(item.get("score", 0.0))
            sparse_vec = payload.get("sparse_terms") or {}
            sparse_score = sum(q_sparse.get(k, 0.0) * float(v) for k, v in sparse_vec.items())
            hybrid_score = 0.4 * dense_score + 0.6 * min(1.0, sparse_score * 5.0)
            if hybrid_score < effective_threshold:
                continue
            reranked.append(
                (
                    hybrid_score,
                    {
                        "id": str(item.get("id")),
                        "score": round(hybrid_score, 4),
                        "estado": payload.get("estado"),
                        "tenant_id": payload.get("tenant_id"),
                        "owner_id": payload.get("owner_id"),
                        "asignatura_id": payload.get("asignatura_id"),
                        "rama_cientifica": payload.get("rama_cientifica"),
                        "asignatura": payload.get("asignatura"),
                        "documento_origen": payload.get("documento_origen"),
                        "documento_id": payload.get("documento_id"),
                        "tarjeta_id": payload.get("tarjeta_id"),
                        "unidad": payload.get("unidad"),
                        "s3_key": payload.get("s3_key"),
                        "content_hash": payload.get("content_hash"),
                        "pagina_inicio": payload.get("pagina_inicio"),
                        "contenido_markdown": payload.get("contenido_markdown", ""),
                    },
                )
            )
        reranked.sort(key=lambda x: x[0], reverse=True)
        return [entry for _, entry in reranked[:top_k]]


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
