"""
Utilidades de validación y lectura unificada desde S3 + IDs deterministas para Qdrant v2.
"""
import os
import uuid
from typing import Optional, Tuple
from urllib.parse import unquote

from config import ALLOWED_S3_PREFIXES

ALQUIMIA_QDRANT_NAMESPACE = uuid.UUID("a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d")


def validate_s3_key(
    s3_key: str,
    allowed_prefixes: Tuple[str, ...] = ALLOWED_S3_PREFIXES,
    expected_bucket: Optional[str] = None,
) -> str:
    """
    Normaliza y valida una clave S3 (acepta 's3://bucket/key' o 'prefix/file').
    Rechaza path traversal ('..', '%2e%2e'), barras invertidas, bytes nulos
    y cualquier prefijo fuera de allowed_prefixes.
    """
    raw = (s3_key or "").strip()
    if not raw or "\x00" in raw:
        raise ValueError("s3_key vacío o contiene caracteres inválidos.")

    key = raw
    if raw.lower().startswith("s3://"):
        without_scheme = raw[5:]
        if "/" not in without_scheme:
            raise ValueError("URI s3:// incompleta: falta la clave del objeto.")
        bucket_part, key = without_scheme.split("/", 1)
        bucket_check = (
            expected_bucket if expected_bucket is not None else os.getenv("AWS_S3_BUCKET", "").strip()
        )
        if bucket_check and bucket_part != bucket_check:
            raise ValueError(f"Bucket S3 no permitido: '{bucket_part}'.")

    decoded = unquote(key)
    if "\\" in key or "\\" in decoded:
        raise ValueError("s3_key no puede contener barras invertidas.")

    clean_key = key.lstrip("/")
    if not clean_key:
        raise ValueError("s3_key vacío tras normalización.")

    segments = [seg for seg in decoded.lstrip("/").split("/")]
    if any(seg in ("", ".", "..") for seg in segments):
        raise ValueError("s3_key contiene segmentos de path traversal no permitidos.")

    normalized_prefixes = tuple(p.strip().lstrip("/") for p in allowed_prefixes if p.strip())
    if not any(clean_key.startswith(prefix) for prefix in normalized_prefixes):
        raise ValueError(
            f"s3_key fuera de los prefijos permitidos ({', '.join(normalized_prefixes)})."
        )

    return clean_key


def read_s3_bytes(
    s3_key: str,
    bucket: Optional[str] = None,
    region: Optional[str] = None,
    allowed_prefixes: Tuple[str, ...] = ALLOWED_S3_PREFIXES,
) -> bytes:
    """Descarga bytes desde S3 tras validar estrictamente s3_key y bucket."""
    resolved_bucket = (bucket or os.getenv("AWS_S3_BUCKET", "")).strip()
    if not resolved_bucket:
        raise RuntimeError("AWS_S3_BUCKET no está configurado en el entorno.")
    clean_key = validate_s3_key(
        s3_key,
        allowed_prefixes=allowed_prefixes,
        expected_bucket=resolved_bucket,
    )
    resolved_region = (region or os.getenv("AWS_REGION", "eu-west-1")).strip()

    import boto3

    s3 = boto3.client("s3", region_name=resolved_region)
    obj = s3.get_object(Bucket=resolved_bucket, Key=clean_key)
    return obj["Body"].read()


def compute_deterministic_point_id(entity_type: str, entity_id: str, chunk_index: int) -> str:
    """Genera un UUIDv5 determinista para un chunk a partir de su identidad lógica."""
    name = f"{entity_type.strip().lower()}:{str(entity_id).strip()}:{int(chunk_index)}"
    return str(uuid.uuid5(ALQUIMIA_QDRANT_NAMESPACE, name))
