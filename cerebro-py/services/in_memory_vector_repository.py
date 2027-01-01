"""Implementación en memoria del repositorio vectorial híbrido para tests herméticos."""

from typing import Any, Dict, List, Optional, Tuple

from config import QDRANT_SCORE_THRESHOLD
from services.vector_scoring import (
    HybridVectorRecord,
    VectorVersionConflictError,
    _enforce_published_filter,
    _matches_filters,
    _require_non_empty,
    compute_deterministic_dense_vector,
    compute_sparse_terms,
)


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
