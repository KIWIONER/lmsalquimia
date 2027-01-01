"""
Migración / Reindexado idempotente hacia Qdrant `alquimia_ciencia_v2` (BAAI/bge-m3, 1024d).

Características de seguridad:
- --dry-run es el modo POR DEFECTO: no escribe en Qdrant ni invoca el modelo de embeddings.
- --apply es obligatorio para crear la colección v2 (si no existe) e indexar puntos.
- Valida `s3_key` (anti path traversal / prefijos permitidos), `content_hash` y `estado`.
- IDs deterministas UUIDv5 derivados de (entity_type, entity_id, chunk_index).
- Omite chunks cuyo (content_hash, embed_hash) no haya cambiado en Qdrant (SKIP).
- NUNCA borra ni modifica la colección antigua (`alquimia_ciencia`).
- Desacoplado por asignatura (no asume que todo el catálogo sea nutrición).

Uso:
  python cerebro-py/scripts/migrate_qdrant_v2.py --dry-run
  python cerebro-py/scripts/migrate_qdrant_v2.py --dry-run --source s3-jsonl --s3-key datasets/mi-asignatura/consolidated/rag_embeddings_full.jsonl
  python cerebro-py/scripts/migrate_qdrant_v2.py --apply --collection alquimia_ciencia_v2
"""
import argparse
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

CEREBRO_DIR = Path(__file__).resolve().parents[1]
if str(CEREBRO_DIR) not in sys.path:
    sys.path.insert(0, str(CEREBRO_DIR))

from config import (  # noqa: E402
    DB_SCHEMA,
    EMBEDDING_DIMENSION,
    EMBEDDING_HASH_MODEL_ID,
    EMBEDDING_MODEL,
    QDRANT_API_KEY,
    QDRANT_COLLECTION,
    QDRANT_URL,
    SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL,
)
from services.embedding_client import EmbeddingClient, HttpEmbeddingClient  # noqa: E402
from services.hash_manager import (  # noqa: E402
    classify_hash_action,
    compute_content_hash,
    compute_embed_hash,
)
from services.s3_catalog import (  # noqa: E402
    compute_deterministic_point_id,
    read_s3_bytes,
    validate_s3_key,
)
from services.vector_repository import (  # noqa: E402
    HybridVectorRecord,
    QdrantVectorRepository,
    VectorRepository,
    compute_sparse_terms,
)


@dataclass
class MigrationCandidate:
    point_id: str
    entity_type: str
    entity_id: str
    chunk_index: int
    documento_id: Optional[str]
    tarjeta_id: Optional[str]
    documento_origen: str
    asignatura: str
    rama_cientifica: str
    estado: str
    s3_key: Optional[str]
    unidad: str
    pagina_inicio: int
    pagina_fin: int
    contenido_markdown: str
    content_hash: str
    embed_hash: str


@dataclass
class MigrationReport:
    mode: str
    collection: str
    source: str
    eligible: int = 0
    invalid_s3_key: int = 0
    skipped_drafts: int = 0
    skipped_unchanged: int = 0
    upserted: int = 0
    backfilled: int = 0
    errors: List[str] = field(default_factory=list)
    final_point_count: Optional[int] = None
    sample_payloads: List[Dict[str, Any]] = field(default_factory=list)


def build_candidates_from_records(
    rows: List[Dict[str, Any]],
    *,
    only_published: bool = True,
    asignatura_filter: Optional[str] = None,
    model_id: Optional[str] = None,
) -> tuple[List[MigrationCandidate], int, int, List[str]]:
    """
    Valida y transforma registros de catálogo/JSONL en candidatos deterministas para Qdrant v2.
    Retorna: (candidates, skipped_drafts, invalid_s3_count, errors)
    """
    effective_hash_model_id = model_id or EMBEDDING_HASH_MODEL_ID or EMBEDDING_MODEL
    candidates: List[MigrationCandidate] = []
    skipped_drafts = 0
    invalid_s3_count = 0
    errors: List[str] = []

    for idx, row in enumerate(rows):
        asignatura = str(row.get("asignatura") or row.get("carpeta") or "general").strip()
        if asignatura_filter and asignatura != asignatura_filter:
            continue

        estado = str(row.get("estado") or "borrador").strip().lower()
        if only_published and estado != "publicado":
            skipped_drafts += 1
            continue

        raw_s3_key = row.get("s3_key")
        validated_s3_key: Optional[str] = None
        if raw_s3_key:
            try:
                validated_s3_key = validate_s3_key(str(raw_s3_key))
            except ValueError as exc:
                invalid_s3_count += 1
                errors.append(f"row[{idx}] s3_key inválido ({raw_s3_key}): {exc}")
                continue

        markdown = str(
            row.get("contenido_markdown")
            or row.get("text_for_embedding")
            or row.get("contenido")
            or ""
        ).strip()
        if not markdown:
            continue

        tarjeta_id = str(row.get("tarjeta_id") or "").strip() or None
        documento_id = str(row.get("documento_id") or row.get("parent_id") or "").strip() or None
        entity_type = "tarjeta" if tarjeta_id else "documento"
        entity_id = tarjeta_id or documento_id or str(row.get("id") or f"row-{idx}")
        chunk_index = int(row.get("chunk_index") or 0)
        point_id = compute_deterministic_point_id(entity_type, entity_id, chunk_index)

        content_hash = str(row.get("content_hash") or compute_content_hash(markdown)).strip()
        embed_hash = compute_embed_hash(content_hash, model_id=effective_hash_model_id)

        candidates.append(
            MigrationCandidate(
                point_id=point_id,
                entity_type=entity_type,
                entity_id=entity_id,
                chunk_index=chunk_index,
                documento_id=documento_id,
                tarjeta_id=tarjeta_id,
                documento_origen=str(row.get("documento_origen") or entity_id),
                asignatura=asignatura,
                rama_cientifica=str(row.get("rama_cientifica") or "general").strip(),
                estado=estado if estado in ("borrador", "publicado") else "borrador",
                s3_key=validated_s3_key,
                unidad=str(row.get("unidad") or row.get("seccion") or row.get("titulo") or ""),
                pagina_inicio=int(row.get("pagina_inicio") or row.get("pagina") or 1),
                pagina_fin=int(row.get("pagina_fin") or row.get("pagina") or 1),
                contenido_markdown=markdown,
                content_hash=content_hash,
                embed_hash=embed_hash,
            )
        )

    return candidates, skipped_drafts, invalid_s3_count, errors


def fetch_supabase_catalog_rows(
    supabase_url: str = SUPABASE_URL,
    service_key: str = SUPABASE_SERVICE_ROLE_KEY,
    only_published: bool = True,
) -> List[Dict[str, Any]]:
    """Lee documentos y tarjetas desde Supabase (esquema nutricionista) para migración."""
    if not supabase_url or not service_key:
        raise RuntimeError("SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY son requeridos para --source supabase.")

    headers = {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Accept-Profile": DB_SCHEMA,
    }
    doc_params: Dict[str, str] = {
        "select": "id,nombre,carpeta,estado,s3_key,content_hash",
    }
    if only_published:
        doc_params["estado"] = "eq.publicado"

    rows: List[Dict[str, Any]] = []
    with httpx.Client(timeout=30.0) as client:
        doc_res = client.get(f"{supabase_url.rstrip('/')}/rest/v1/documentos", headers=headers, params=doc_params)
        doc_res.raise_for_status()
        docs = doc_res.json()

        for doc in docs:
            card_res = client.get(
                f"{supabase_url.rstrip('/')}/rest/v1/tarjetas",
                headers=headers,
                params={
                    "documento_id": f"eq.{doc['id']}",
                    "select": "id,titulo,contenido,orden,s3_key,content_hash",
                    "order": "orden.asc",
                },
            )
            card_res.raise_for_status()
            for idx, card in enumerate(card_res.json()):
                title = str(card.get("titulo") or f"Tema #{idx + 1}")
                body = str(card.get("contenido") or "")
                rows.append(
                    {
                        "documento_id": doc["id"],
                        "tarjeta_id": card["id"],
                        "chunk_index": 0,
                        "documento_origen": doc.get("nombre") or doc["id"],
                        "asignatura": doc.get("carpeta") or "general",
                        "rama_cientifica": "general",
                        "estado": doc.get("estado") or "borrador",
                        "s3_key": card.get("s3_key") or doc.get("s3_key"),
                        "unidad": title,
                        "pagina_inicio": int(card.get("pagina") or 1),
                        "pagina_fin": int(card.get("pagina") or 1),
                        "contenido_markdown": f"## {title}\n{body}".strip(),
                        "content_hash": card.get("content_hash"),
                    }
                )
    return rows


def fetch_s3_jsonl_rows(s3_key: str, default_estado: str = "borrador") -> List[Dict[str, Any]]:
    """Lee un archivo JSONL desde s3:// validando la clave S3 antes de descargar."""
    validated_key = validate_s3_key(s3_key)
    raw = read_s3_bytes(validated_key).decode("utf-8")
    rows: List[Dict[str, Any]] = []
    for line in raw.splitlines():
        line = line.strip()
        if not line:
            continue
        item = json.loads(line)
        item.setdefault("s3_key", validated_key)
        item.setdefault("estado", default_estado)
        rows.append(item)
    return rows


def execute_migration(
    rows: List[Dict[str, Any]],
    *,
    collection: str = QDRANT_COLLECTION,
    source: str = "supabase",
    apply: bool = False,
    only_published: bool = True,
    asignatura_filter: Optional[str] = None,
    model_id: str = EMBEDDING_MODEL,
    hash_model_id: Optional[str] = None,
    repo: Optional[VectorRepository] = None,
    embedding_client: Optional[EmbeddingClient] = None,
    existing_hashes_override: Optional[Dict[str, tuple[str, str]]] = None,
) -> MigrationReport:
    """Ejecuta la migración en modo dry-run (por defecto) o apply (explícito)."""
    effective_hash_model_id = hash_model_id or EMBEDDING_HASH_MODEL_ID or model_id
    report = MigrationReport(
        mode="apply" if apply else "dry-run",
        collection=collection,
        source=source,
    )
    candidates, skipped_drafts, invalid_s3, errors = build_candidates_from_records(
        rows,
        only_published=only_published,
        asignatura_filter=asignatura_filter,
        model_id=effective_hash_model_id,
    )
    report.eligible = len(candidates)
    report.skipped_drafts = skipped_drafts
    report.invalid_s3_key = invalid_s3
    report.errors.extend(errors)

    if not apply:
        # En dry-run NO escribimos en Qdrant ni invocamos embeddings.
        if existing_hashes_override is not None:
            for c in candidates:
                ex_c, ex_e = existing_hashes_override.get(c.point_id, (None, None))
                if classify_hash_action(ex_c, ex_e, c.content_hash, c.embed_hash) == "SKIP":
                    report.skipped_unchanged += 1
        return report

    active_embedder = embedding_client or HttpEmbeddingClient(
        model=model_id,
        dimension=EMBEDDING_DIMENSION,
    )
    active_repo = repo or QdrantVectorRepository(
        url=QDRANT_URL,
        api_key=QDRANT_API_KEY,
        collection=collection,
        vector_size=EMBEDDING_DIMENSION,
        embedding_client=active_embedder,
    )
    if isinstance(active_repo, QdrantVectorRepository):
        active_repo.ensure_collection()

    existing_hashes = (
        existing_hashes_override
        if existing_hashes_override is not None
        else active_repo.get_existing_hashes([c.point_id for c in candidates])
    )

    for c in candidates:
        ex_c, ex_e = existing_hashes.get(c.point_id, (None, None))
        action = classify_hash_action(ex_c, ex_e, c.content_hash, c.embed_hash)
        if action == "SKIP":
            report.skipped_unchanged += 1
            continue
        if action == "BACKFILL_VECTOR_ONLY":
            vec = active_embedder.embed_query(c.contenido_markdown)
            if active_repo.backfill_embedding(c.point_id, c.embed_hash, vec):
                report.backfilled += 1
            continue

        vec = active_embedder.embed_query(c.contenido_markdown)
        record = HybridVectorRecord(
            id=c.point_id,
            parent_id=c.documento_id,
            tenant_id=getattr(c, "tenant_id", None) or "default",
            owner_id=getattr(c, "owner_id", None) or "migration",
            asignatura_id=getattr(c, "asignatura_id", None) or c.asignatura or "general",
            rama_cientifica=c.rama_cientifica,
            asignatura=c.asignatura,
            documento_origen=c.documento_origen,
            documento_id=c.documento_id,
            tarjeta_id=c.tarjeta_id,
            estado=c.estado,
            s3_key=c.s3_key,
            unidad=c.unidad,
            pagina_inicio=c.pagina_inicio,
            pagina_fin=c.pagina_fin,
            contenido_markdown=c.contenido_markdown,
            content_hash=c.content_hash,
            embed_hash=c.embed_hash,
            embedding=vec,
        )
        if active_repo.upsert_chunk(record):
            report.upserted += 1

    if isinstance(active_repo, QdrantVectorRepository):
        report.final_point_count = active_repo.count_points(exact=True)
        report.sample_payloads = [
            {"id": pt.get("id"), "payload": pt.get("payload")}
            for pt in active_repo.scroll_sample(limit=2)
        ]

    return report


def refresh_sparse_only(
    collection: str = QDRANT_COLLECTION,
    batch_size: int = 100,
    repo: Optional[QdrantVectorRepository] = None,
) -> Dict[str, Any]:
    """
    Recorre los puntos existentes en Qdrant con scroll y actualiza ÚNICAMENTE `sparse_terms`
    mediante set_payload por lotes. No toca vectores densos (1024d), content_hash, embed_hash
    ni invoca ningún servicio de embeddings.
    """
    active_repo = repo or QdrantVectorRepository(
        url=QDRANT_URL,
        api_key=QDRANT_API_KEY,
        collection=collection,
        vector_size=EMBEDDING_DIMENSION,
    )
    offset: Any = None
    updated = 0
    skipped_empty = 0

    while True:
        points, next_offset = active_repo.scroll_page(
            limit=batch_size,
            offset=offset,
            with_payload=["contenido_markdown", "unidad"],
        )
        if not points:
            break

        batch_updates: List[tuple[str, Dict[str, Any]]] = []
        for pt in points:
            pid = str(pt["id"])
            payload = pt.get("payload") or {}
            text = str(payload.get("contenido_markdown") or "").strip()
            if not text:
                skipped_empty += 1
                continue
            batch_updates.append((pid, {"sparse_terms": compute_sparse_terms(text)}))

        updated += active_repo.batch_set_payload(batch_updates)
        if next_offset is None:
            break
        offset = next_offset

    final_count = active_repo.count_points(exact=True)
    return {
        "mode": "refresh-sparse-only",
        "collection": collection,
        "updated_points": updated,
        "skipped_empty": skipped_empty,
        "final_point_count": final_count,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Migración idempotente hacia Qdrant alquimia_ciencia_v2 (BAAI/bge-m3 1024d)."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Simulación sin escribir en Qdrant ni invocar el modelo (por defecto si no se pasa --apply).",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Crea la colección v2 (si no existe) y realiza el reindexado real.",
    )
    parser.add_argument(
        "--refresh-sparse-only",
        action="store_true",
        help="Actualiza únicamente sparse_terms en Qdrant mediante scroll + set_payload (sin re-embeber).",
    )
    parser.add_argument(
        "--source",
        choices=("supabase", "s3-jsonl"),
        default="supabase",
        help="Origen de los registros a migrar.",
    )
    parser.add_argument(
        "--s3-key",
        default="",
        help="Clave S3 del JSONL cuando --source=s3-jsonl.",
    )
    parser.add_argument(
        "--default-estado",
        choices=("borrador", "publicado"),
        default="borrador",
        help="Estado por defecto si un registro JSONL no incluye campo 'estado'.",
    )
    parser.add_argument(
        "--collection",
        default=QDRANT_COLLECTION,
        help="Colección destino en Qdrant (nunca borra la colección antigua).",
    )
    parser.add_argument(
        "--asignatura",
        default=None,
        help="Filtra opcionalmente por asignatura.",
    )
    parser.add_argument(
        "--include-drafts",
        action="store_true",
        help="Incluye borradores en la migración (por defecto solo estado='publicado').",
    )
    args = parser.parse_args()

    if args.refresh_sparse_only:
        summary = refresh_sparse_only(collection=args.collection)
        print(json.dumps(summary, indent=2, ensure_ascii=False))
        return 0

    do_apply = bool(args.apply and not args.dry_run)
    if args.source == "s3-jsonl":
        if not args.s3_key:
            parser.error("--s3-key es obligatorio cuando --source=s3-jsonl")
        rows = fetch_s3_jsonl_rows(args.s3_key, default_estado=args.default_estado)
    else:
        rows = fetch_supabase_catalog_rows(only_published=not args.include_drafts)

    report = execute_migration(
        rows,
        collection=args.collection,
        source=args.source,
        apply=do_apply,
        only_published=not args.include_drafts,
        asignatura_filter=args.asignatura,
    )
    print(json.dumps(report.__dict__, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
