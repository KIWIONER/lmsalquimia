"""
Fachada del Repositorio Vectorial Desacoplado (reexporta scoring, InMemory y Qdrant).
LMS Alquimia - Fase 3: RAG Científico en Qdrant (alquimia_ciencia_v2, BAAI/bge-m3 1024d).
"""

from services.in_memory_vector_repository import InMemoryVectorRepository
from services.qdrant_vector_repository import (
    QdrantVectorRepository,
    _RETRYABLE_STATUS_CODES,
)
from services.vector_scoring import (
    COLLECTION_SCHEMA_V2_INDEXES,
    HybridVectorRecord,
    QdrantSchemaMismatchError,
    VectorRepository,
    VectorVersionConflictError,
    _enforce_published_filter,
    _extract_collection_vector_size,
    _fold_accents_preserve_enie,
    _matches_filters,
    _require_non_empty,
    compute_deterministic_dense_vector,
    compute_sparse_terms,
    ensure_vector_dim_match,
    tokenize_scientific_terms,
)

__all__ = [
    "COLLECTION_SCHEMA_V2_INDEXES",
    "HybridVectorRecord",
    "InMemoryVectorRepository",
    "QdrantSchemaMismatchError",
    "QdrantVectorRepository",
    "VectorRepository",
    "VectorVersionConflictError",
    "_RETRYABLE_STATUS_CODES",
    "_enforce_published_filter",
    "_extract_collection_vector_size",
    "_fold_accents_preserve_enie",
    "_matches_filters",
    "_require_non_empty",
    "compute_deterministic_dense_vector",
    "compute_sparse_terms",
    "ensure_vector_dim_match",
    "tokenize_scientific_terms",
]
