"""
Flow Orquestador Principal de Ingesta, Transformación y Carga Idempotente.
LMS Alquimia - Carga e Indexación Idempotente en Qdrant.
"""
import logging
from typing import Any, Dict, List, Optional

from schemas.dataset import DatasetRecord
from services.chunker import create_hierarchical_chunks
from services.embedding_client import EmbeddingClient, HttpEmbeddingClient
from services.hash_manager import (
    DEFAULT_EMBEDDING_MODEL_ID,
    classify_hash_action,
    compute_content_hash,
    compute_embed_hash,
)
from services.qa_generator import generate_instruction_pairs
from services.translator import normalize_records_to_spanish
from services.vector_repository import (
    HybridVectorRecord,
    QdrantVectorRepository,
    VectorRepository,
)

logger = logging.getLogger("etl_ingest_flow")

try:
    from prefect import flow, task
except ImportError:
    def task(fn=None, **kwargs):
        if fn is None:
            return lambda f: f
        return fn
    def flow(fn=None, **kwargs):
        if fn is None:
            return lambda f: f
        return fn

@task(name="Normalización Lingüística")
def task_normalize_to_spanish(records: List[DatasetRecord]) -> List[DatasetRecord]:
    """Traduce y normaliza registros del gallego original al castellano."""
    return normalize_records_to_spanish(records)
@task(name="Chunking Semántico Jerárquico")
def task_hierarchical_chunking(
    records: List[DatasetRecord]
) -> tuple[List[DatasetRecord], List[DatasetRecord]]:
    """Genera la estructura de macro-chunks padres y micro-chunks hijos."""
    return create_hierarchical_chunks(records)
@task(name="Generación de Pares QA ChatML")
def task_generate_qa_pairs(children: List[DatasetRecord]) -> List[Dict[str, Any]]:
    """Genera ejemplos supervisados en formato ChatML validados por guardrails."""
    return generate_instruction_pairs(children)

@task(name="Carga Idempotente con Doble Hash")
def task_idempotent_load(
    children: List[DatasetRecord],
    repo: VectorRepository,
    model_id: str = DEFAULT_EMBEDDING_MODEL_ID,
    embedding_client: Optional[EmbeddingClient] = None,
    estado: str = "borrador",
    s3_key: Optional[str] = None,
    tenant_id: str = "default",
    owner_id: str = "etl",
    asignatura_id: Optional[str] = None,
) -> Dict[str, int]:
    """
    Evalúa cada micro-chunk hijo contra la base de datos aplicando la máquina de estados:
    - SKIP: Fragmento idéntico en contenido y vector (cero cómputo).
    - UPSERT_TEXT_AND_VECTOR: Nuevo chunk o texto modificado en el libro.
    - BACKFILL_VECTOR_ONLY: Texto intacto, pero se actualiza el vector.
    """
    chunk_ids = [c.id for c in children]
    existing_hashes = repo.get_existing_hashes(chunk_ids)
    embedder = embedding_client

    stats = {
        "skipped": 0,
        "upserted": 0,
        "backfilled": 0,
        "total_evaluated": len(children)
    }

    for child in children:
        c_hash = compute_content_hash(child.contenido_markdown)
        e_hash = compute_embed_hash(c_hash, model_id=model_id)

        exist_c_hash, exist_e_hash = existing_hashes.get(child.id, (None, None))
        action = classify_hash_action(exist_c_hash, exist_e_hash, c_hash, e_hash)

        if action == "SKIP":
            stats["skipped"] += 1
            continue

        elif action == "BACKFILL_VECTOR_ONLY":
            active_embedder = embedder or HttpEmbeddingClient(model=model_id)
            dense_vec = active_embedder.embed_query(child.contenido_markdown)
            repo.backfill_embedding(child.id, e_hash, dense_vec)
            stats["backfilled"] += 1

        elif action == "UPSERT_TEXT_AND_VECTOR":
            dense_vec: Optional[List[float]] = None
            if embedder is not None:
                dense_vec = embedder.embed_query(child.contenido_markdown)
            vec_rec = HybridVectorRecord(
                id=child.id,
                parent_id=child.parent_id,
                tenant_id=tenant_id,
                owner_id=owner_id,
                asignatura_id=asignatura_id or child.asignatura or "general",
                asignatura=child.asignatura,
                documento_origen=child.documento_origen,
                estado=estado,
                s3_key=s3_key,
                unidad=child.seccion,
                pagina_inicio=child.pagina_inicio,
                pagina_fin=child.pagina_fin,
                contenido_markdown=child.contenido_markdown,
                content_hash=c_hash,
                embed_hash=e_hash,
                metadata={
                    "seccion": child.seccion,
                    "nutrientes": child.metadata.nutrientes,
                    "poblacion": child.metadata.poblacion,
                    "contiene_tablas": child.metadata.contiene_tablas
                },
                embedding=dense_vec,
            )
            repo.upsert_chunk(vec_rec)
            stats["upserted"] += 1

    return stats


@flow(name="LMS Alquimia - ETL Pipeline Ingesta")
def run_etl_pipeline(
    records: List[DatasetRecord],
    repo: Optional[VectorRepository] = None,
    model_id: str = DEFAULT_EMBEDDING_MODEL_ID,
    embedding_client: Optional[EmbeddingClient] = None,
    estado: str = "borrador",
    s3_key: Optional[str] = None,
    tenant_id: str = "default",
    owner_id: str = "etl",
    asignatura_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Punto de entrada orquestado que ejecuta el pipeline ETL completo con idempotencia.

    :param records: Registros extraídos en gallego.
    :param repo: Repositorio vectorial Qdrant (se crea uno por defecto si no se pasa).
    :param model_id: Modelo de embeddings utilizado.
    :param embedding_client: Cliente de embeddings fail-closed (opcional en tests en memoria).
    :param estado: Estado de publicación ('borrador' por defecto, fail-closed).
    :param s3_key: Clave S3 de origen (opcional).
    :return: Diccionario con métricas de ejecución y artefactos generados.
    """
    if repo is None:
        repo = QdrantVectorRepository(embedding_client=embedding_client)

    # 1. Normalizar a castellano
    es_records = task_normalize_to_spanish(records)

    # 2. Chunking Jerárquico Padre/Hijo
    parents, children = task_hierarchical_chunking(es_records)

    # 3. Pares de Instrucción ChatML
    chatml_pairs = task_generate_qa_pairs(children)

    # 4. Carga Idempotente con Doble Hash
    load_stats = task_idempotent_load(
        children,
        repo,
        model_id=model_id,
        embedding_client=embedding_client,
        estado=estado,
        s3_key=s3_key,
        tenant_id=tenant_id,
        owner_id=owner_id,
        asignatura_id=asignatura_id,
    )

    return {
        "status": "SUCCESS",
        "parents_count": len(parents),
        "children_count": len(children),
        "chatml_pairs_count": len(chatml_pairs),
        "load_stats": load_stats
    }
