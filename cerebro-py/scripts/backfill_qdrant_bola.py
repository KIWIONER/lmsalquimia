"""Backfill idempotente de metadatos BOLA (tenant_id, owner_id, asignatura_id) en Qdrant.

No re-embebe vectores ni toca content_hash / embed_hash: solo lee el mapa
`documento_id -> {tenant_id, owner_id, asignatura_id}` desde `nutricionista.documentos`
en Supabase y aplica `set_payload` por lotes cuando faltan o difieren los campos.

Uso:
    python scripts/backfill_qdrant_bola.py --dry-run
    python scripts/backfill_qdrant_bola.py --apply
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from config import (
    DB_SCHEMA,
    QDRANT_API_KEY,
    QDRANT_COLLECTION,
    QDRANT_URL,
    SUPABASE_URL,
    require_supabase_service_role_key,
)
from services.vector_repository import QdrantVectorRepository

BOLA_INDEX_FIELDS: Tuple[str, ...] = ("tenant_id", "owner_id", "asignatura_id")


@dataclass
class BackfillSummary:
    mode: str
    collection: str
    documents_loaded: int = 0
    reviewed: int = 0
    updated: int = 0
    up_to_date: int = 0
    orphans: int = 0
    incomplete_docs: int = 0
    indexes_ensured: bool = False


def fetch_document_ownership_map(
    supabase_url: str,
    service_role_key: str,
    *,
    page_size: int = 1000,
    timeout_s: float = 15.0,
) -> Dict[str, Dict[str, Optional[str]]]:
    """Lee de Supabase `nutricionista.documentos` el mapa documento_id -> metadatos BOLA."""
    base_url = supabase_url.strip().rstrip("/")
    if not base_url:
        raise ValueError("SUPABASE_URL es obligatorio para ejecutar el backfill BOLA.")

    headers = {
        "apikey": service_role_key,
        "Authorization": f"Bearer {service_role_key}",
        "Accept-Profile": DB_SCHEMA,
    }

    doc_map: Dict[str, Dict[str, Optional[str]]] = {}
    offset = 0
    with httpx.Client(timeout=timeout_s) as client:
        while True:
            params = {
                "select": "id,tenant_id,owner_id,asignatura_id",
                "order": "id.asc",
                "limit": str(page_size),
                "offset": str(offset),
            }
            res = client.get(f"{base_url}/rest/v1/documentos", headers=headers, params=params)
            res.raise_for_status()
            rows = res.json()
            if not isinstance(rows, list) or not rows:
                break
            for row in rows:
                doc_id = str(row.get("id") or "").strip()
                if not doc_id:
                    continue
                doc_map[doc_id] = {
                    "tenant_id": str(row["tenant_id"]).strip() if row.get("tenant_id") else None,
                    "owner_id": str(row["owner_id"]).strip() if row.get("owner_id") else None,
                    "asignatura_id": (
                        str(row["asignatura_id"]).strip() if row.get("asignatura_id") else None
                    ),
                }
            if len(rows) < page_size:
                break
            offset += page_size

    return doc_map


def ensure_bola_indexes(repo: QdrantVectorRepository) -> None:
    """Crea índices keyword para tenant_id, owner_id y asignatura_id si no existen."""
    for field_name in BOLA_INDEX_FIELDS:
        res = repo._request(
            "PUT",
            f"/collections/{repo.collection}/index",
            idempotent=True,
            json={"field_name": field_name, "field_schema": "keyword"},
        )
        res.raise_for_status()


def run_backfill(
    repo: QdrantVectorRepository,
    doc_map: Dict[str, Dict[str, Optional[str]]],
    *,
    apply_changes: bool = False,
    batch_size: int = 100,
) -> BackfillSummary:
    """Recorre Qdrant con scroll_page y actualiza payload solo cuando faltan/difieren campos."""
    summary = BackfillSummary(
        mode="apply" if apply_changes else "dry-run",
        collection=repo.collection,
        documents_loaded=len(doc_map),
    )

    if apply_changes:
        ensure_bola_indexes(repo)
        summary.indexes_ensured = True

    offset: Any = None
    with_payload = ["documento_id", *BOLA_INDEX_FIELDS]

    while True:
        points, next_offset = repo.scroll_page(
            limit=batch_size,
            offset=offset,
            with_payload=with_payload,
        )
        if not points:
            break

        batch_updates: List[Tuple[str, Dict[str, Any]]] = []
        for pt in points:
            summary.reviewed += 1
            point_id = str(pt.get("id") or "")
            payload = pt.get("payload") or {}
            doc_id = str(payload.get("documento_id") or "").strip()

            if not doc_id or doc_id not in doc_map:
                summary.orphans += 1
                continue

            expected = doc_map[doc_id]
            if not expected["tenant_id"] or not expected["owner_id"] or not expected["asignatura_id"]:
                summary.incomplete_docs += 1
                continue

            if all(payload.get(field) == expected[field] for field in BOLA_INDEX_FIELDS):
                summary.up_to_date += 1
                continue

            batch_updates.append(
                (
                    point_id,
                    {
                        "tenant_id": expected["tenant_id"],
                        "owner_id": expected["owner_id"],
                        "asignatura_id": expected["asignatura_id"],
                    },
                )
            )

        if batch_updates:
            if apply_changes:
                summary.updated += repo.batch_set_payload(batch_updates)
            else:
                summary.updated += len(batch_updates)

        if next_offset is None:
            break
        offset = next_offset

    return summary


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Backfill idempotente de tenant_id, owner_id y asignatura_id en Qdrant."
    )
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--dry-run",
        action="store_true",
        help="Simula cambios sin escribir en Qdrant (modo por defecto).",
    )
    mode_group.add_argument(
        "--apply",
        action="store_true",
        help="Crea índices keyword y aplica batch_set_payload en Qdrant.",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=100,
        help="Tamaño de lote para scroll_page / batch_set_payload (por defecto: 100).",
    )
    args = parser.parse_args(argv)

    apply_changes = bool(args.apply)
    if not QDRANT_URL or not QDRANT_COLLECTION:
        print("Error: QDRANT_URL y QDRANT_COLLECTION son obligatorios.", file=sys.stderr)
        return 1

    service_role_key = require_supabase_service_role_key()
    doc_map = fetch_document_ownership_map(SUPABASE_URL, service_role_key)

    with QdrantVectorRepository(
        url=QDRANT_URL,
        api_key=QDRANT_API_KEY,
        collection=QDRANT_COLLECTION,
    ) as repo:
        summary = run_backfill(
            repo,
            doc_map,
            apply_changes=apply_changes,
            batch_size=max(1, args.batch_size),
        )

    print(json.dumps(asdict(summary), indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
