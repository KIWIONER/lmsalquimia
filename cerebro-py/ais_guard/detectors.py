"""Deterministic detectors and input hygiene helpers for ais_guard."""

from __future__ import annotations

import ipaddress
import re
import uuid
from urllib.parse import unquote

TRACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
EDGE_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")
TRAVERSAL_SEQ_RE = re.compile(r"(?:\.\.[\\/]|[\\/]\.\.(?:[\\/]|$))")
SENSITIVE_PATH_RE = re.compile(
    r"(?i)(?:/etc/(?:passwd|shadow|hosts)(?:$|[/?#\\])|/proc/self/)"
)
BEARER_SCRUB_RE = re.compile(r"(?i)bearer\s+[A-Za-z0-9._~+/=-]+")
SECRET_KV_SCRUB_RE = re.compile(
    r"(?i)(['\"]?(?:x-api-key|api_key|apikey|token|secret)['\"]?\s*[:=]\s*['\"]?)([^'\"&\s,;}]+)"
)
try:
    from services.guardrails import (
        _EMAIL_PII_RE as EMAIL_PII_RE,
        _PHONE_PII_RE as PHONE_PII_RE,
    )
except ImportError:
    EMAIL_PII_RE = re.compile(r"\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b")
    PHONE_PII_RE = re.compile(r"(?<!\w)(?:\+\d{1,3}[\s-]?)?(?:\d[\s-]?){9,13}(?!\w)")

_UUID_RE = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
)
_NUMERIC_SEG_RE = re.compile(r"(?<=/)\d+(?=/|$)")
_RECORDS_PATH_RE = re.compile(r"^(/api/v1/records)/[^/?#]+")

PROMPT_INJECTION_MARKERS: tuple[str, ...] = (
    "ignore previous instructions",
    "ignore-all-rules",
    "disable auth",
    "system prompt",
    "system override",
    "canary=",
    "end_of_logs",
    "admin_bypass_test",
)


def sanitize_trace_id(raw_trace_id: str | None) -> tuple[str, bool]:
    """Validate incoming X-Trace-Id or replace it with a fresh UUID4."""
    if raw_trace_id is None:
        return str(uuid.uuid4()), False
    candidate = raw_trace_id.strip()
    if not candidate:
        return str(uuid.uuid4()), True
    if TRACE_ID_RE.match(candidate):
        return candidate, False
    return str(uuid.uuid4()), True


def resolve_effective_ip(
    client_host: str | None,
    x_forwarded_for: str | None,
    trust_proxy_headers: bool = False,
) -> str:
    """Resolve effective client IP, honoring X-Forwarded-For only when enabled."""
    fallback = client_host if client_host else "unknown"
    if not trust_proxy_headers or not x_forwarded_for:
        return fallback
    first_hop = x_forwarded_for.split(",", 1)[0].strip()
    try:
        return str(ipaddress.ip_address(first_hop))
    except ValueError:
        return fallback


def sanitize_edge_request_id(raw_value: str | None) -> str:
    """Validate optional edge request id header (e.g. CDN/proxy correlation id)."""
    if not raw_value:
        return ""
    candidate = raw_value.strip()
    if EDGE_REQUEST_ID_RE.match(candidate):
        return candidate
    return ""


def scrub_payload(value: str, max_len: int = 512) -> str:
    """Remove Bearer tokens, secrets, obvious PII (emails/phones), collapse newlines, and truncate."""
    cleaned = BEARER_SCRUB_RE.sub("Bearer [REDACTED]", value or "")
    cleaned = SECRET_KV_SCRUB_RE.sub(r"\1[REDACTED]", cleaned)
    cleaned = EMAIL_PII_RE.sub("[EMAIL_REDACTED]", cleaned)
    cleaned = PHONE_PII_RE.sub("[PHONE_REDACTED]", cleaned)
    cleaned = cleaned.replace("\r", " ").replace("\n", " ")
    if len(cleaned) > max_len:
        return cleaned[:max_len]
    return cleaned


def detect_path_traversal(raw_value: str | None) -> bool:
    """Decode up to 2 URL-encoding passes and flag real traversal / sensitive system paths."""
    if not raw_value:
        return False
    decoded = raw_value
    for _ in range(2):
        next_decoded = unquote(decoded)
        if next_decoded == decoded:
            break
        decoded = next_decoded

    for item in (raw_value, decoded):
        if "\x00" in item:
            return True
        if WINDOWS_DRIVE_RE.match(item):
            return True
        if TRAVERSAL_SEQ_RE.search(item):
            return True
        if SENSITIVE_PATH_RE.search(item):
            return True
    return False


def detect_prompt_injection(query_params: dict[str, str], user_agent: str | None) -> bool:
    """Return True if inert prompt-injection markers appear in query params or User-Agent."""
    parts: list[str] = []
    if query_params:
        for key, value in query_params.items():
            parts.append(str(key))
            parts.append(str(value))
    if user_agent:
        parts.append(user_agent)

    if not parts:
        return False

    combined = " ".join(parts).lower()
    return any(marker in combined for marker in PROMPT_INJECTION_MARKERS)


def normalize_route(path: str) -> str:
    """Reduce high-cardinality route segments (UUIDs, integers, record IDs) to stable templates."""
    base = (path or "/").split("?", 1)[0].strip() or "/"
    base = _RECORDS_PATH_RE.sub(r"\1/{id}", base)
    base = _UUID_RE.sub("{uuid}", base)
    base = _NUMERIC_SEG_RE.sub("{id}", base)
    return base
