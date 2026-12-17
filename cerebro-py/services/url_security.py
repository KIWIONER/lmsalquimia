"""
Validación anti-SSRF y descarga segura de PDFs (S3 o URL HTTPS en lista blanca).
"""
import ipaddress
import os
import socket
from typing import List, Optional
from urllib.parse import urlparse, urlunparse

import httpx

from config import ALLOWED_PDF_DOMAINS, MAX_PDF_BYTES, SUPABASE_URL


def _get_allowed_pdf_domains() -> List[str]:
    domains = list(ALLOWED_PDF_DOMAINS)
    if SUPABASE_URL:
        parsed = urlparse(SUPABASE_URL)
        if parsed.hostname:
            domains.append(parsed.hostname.lower())

    aws_bucket = os.getenv("AWS_S3_BUCKET", "").strip()
    aws_region = os.getenv("AWS_REGION", "eu-west-1").strip()
    if aws_bucket:
        domains.extend([
            f"{aws_bucket.lower()}.s3.{aws_region.lower()}.amazonaws.com",
            f"{aws_bucket.lower()}.s3.amazonaws.com",
            f"s3.{aws_region.lower()}.amazonaws.com",
            "s3.amazonaws.com",
        ])
    return sorted(set(domains))


def _is_disallowed_ip(ip_str: str) -> bool:
    ip = ipaddress.ip_address(ip_str)
    return (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_safe_pdf_url(pdf_url: str) -> str:
    """
    Valida que la URL use HTTPS, pertenezca a la lista blanca de dominios permitidos
    y no resuelva a direcciones IP privadas, loopback o link-local.
    """
    parsed = urlparse((pdf_url or "").strip())
    if parsed.scheme.lower() != "https" or not parsed.hostname:
        raise ValueError("pdf_url debe usar esquema https:// y un host válido.")

    hostname = parsed.hostname.lower()
    allowed_domains = _get_allowed_pdf_domains()
    matched_domain = next((d for d in allowed_domains if d == hostname), None)
    if not matched_domain:
        raise ValueError("Dominio de pdf_url no está en la lista blanca permitida.")

    try:
        addr_info = socket.getaddrinfo(matched_domain, None)
    except socket.gaierror as exc:
        raise ValueError(f"No se pudo resolver el dominio de pdf_url: {matched_domain}") from exc

    if not addr_info:
        raise ValueError(f"Sin direcciones IP resueltas para {matched_domain}")

    for entry in addr_info:
        ip_str = entry[4][0]
        if _is_disallowed_ip(ip_str):
            raise ValueError("pdf_url apunta a una dirección IP privada o reservada no permitida.")

    return urlunparse(("https", matched_domain, parsed.path or "/", "", parsed.query, ""))


async def fetch_safe_pdf_bytes(
    pdf_url: Optional[str] = None,
    s3_key: Optional[str] = None,
    max_bytes: int = MAX_PDF_BYTES,
) -> bytes:
    """
    Descarga un PDF de forma segura desde S3 (prioritario) o desde una URL HTTPS validada
    sin redirecciones automáticas y con límite estricto de tamaño.
    """
    if s3_key:
        clean_key = s3_key.strip().lstrip("/")
        if not clean_key.startswith("uploads/pdfs/") or ".." in clean_key or "\\" in clean_key:
            raise ValueError("s3_key fuera del prefijo permitido.")
        if not clean_key.lower().endswith(".pdf"):
            raise ValueError("s3_key debe apuntar a un archivo .pdf.")

        bucket = os.getenv("AWS_S3_BUCKET", "").strip()
        if not bucket:
            raise ValueError("AWS_S3_BUCKET no configurado para descarga directa S3.")

        import boto3

        s3_client = boto3.client("s3")
        obj = s3_client.get_object(Bucket=bucket, Key=clean_key)
        pdf_bytes = obj["Body"].read(max_bytes + 1)
        if len(pdf_bytes) > max_bytes:
            raise ValueError(f"El PDF supera el límite máximo permitido ({max_bytes} bytes).")
        return pdf_bytes

    if not pdf_url:
        raise ValueError("Se requiere s3_key o pdf_url.")

    safe_url = validate_safe_pdf_url(pdf_url)
    async with httpx.AsyncClient(timeout=60.0, follow_redirects=False) as client:
        async with client.stream("GET", safe_url) as res:
            if res.status_code in (301, 302, 303, 307, 308):
                raise ValueError("Redirecciones automáticas deshabilitadas por seguridad SSRF.")
            if res.status_code != 200:
                raise ValueError(f"No se pudo descargar el PDF: HTTP {res.status_code}")

            content_length = res.headers.get("content-length")
            if content_length and content_length.isdigit() and int(content_length) > max_bytes:
                raise ValueError(f"El PDF supera el límite máximo permitido ({max_bytes} bytes).")

            chunks: List[bytes] = []
            total = 0
            async for chunk in res.aiter_bytes(chunk_size=65536):
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"El PDF supera el límite máximo permitido ({max_bytes} bytes).")
                chunks.append(chunk)
            return b"".join(chunks)
