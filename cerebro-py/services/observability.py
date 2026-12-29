import base64
import hashlib
import logging
import os
import re
import time
import uuid
from typing import Any, Dict, List, Optional

import httpx

logger = logging.getLogger("alquimia_observability")

_HEX32_RE = re.compile(r"^[0-9a-f]{32}$")
_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
)


def hash_telemetry_id(value: Optional[str], default: str = "anonymous") -> str:
    raw = (value or default).strip() or default
    return hashlib.sha256(raw.encode("utf-8", errors="ignore")).hexdigest()[:16]


def normalize_langfuse_trace_id(raw_trace_id: Optional[str]) -> tuple[str, str]:
    """Return (langfuse_trace_id, ais_trace_id) keeping 1:1 correlation without exposing invalid IDs."""
    ais_trace_id = (raw_trace_id or "").strip() or str(uuid.uuid4())
    lowered = ais_trace_id.lower()
    if _HEX32_RE.match(lowered) or _UUID_RE.match(lowered):
        return lowered, ais_trace_id
    derived = hashlib.sha256(ais_trace_id.encode("utf-8", errors="ignore")).hexdigest()[:32]
    return derived, ais_trace_id

# Tarifas aproximadas USD por 1M tokens para estimación FinOps
MODEL_RATES_PER_1M: Dict[str, tuple[float, float]] = {
    # Verificar tarifa vigente en Google AI Studio / Cloudflare si cambia el precio del modelo
    "@cf/google/gemma-4-26b-a4b-it": (0.10, 0.30),
    "gemini-3.5-flash-lite": (0.30, 2.50),
    "gpt-4o-mini": (0.15, 0.60),
    "local-fallback": (0.0, 0.0),
}


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    in_rate, out_rate = MODEL_RATES_PER_1M.get(model, (0.20, 0.80))
    return round((input_tokens * in_rate + output_tokens * out_rate) / 1_000_000, 6)


class LangfuseObserver:
    """
    Registrador de trazas LLM compatible con Langfuse Ingestion API.
    Si no hay claves configuradas, almacena trazas en un buffer en memoria para auditoría y tests.
    """

    def __init__(
        self,
        public_key: Optional[str] = None,
        secret_key: Optional[str] = None,
        host: Optional[str] = None,
    ) -> None:
        self.public_key = public_key or os.getenv("LANGFUSE_PUBLIC_KEY", "")
        self.secret_key = secret_key or os.getenv("LANGFUSE_SECRET_KEY", "")
        self.host = (host or os.getenv("LANGFUSE_HOST", "https://cloud.langfuse.com")).rstrip("/")
        self.traces: List[Dict[str, Any]] = []

    def is_remote_enabled(self) -> bool:
        return bool(self.public_key and self.secret_key)

    def record_trace(self, trace: Dict[str, Any]) -> str:
        langfuse_trace_id, ais_trace_id = normalize_langfuse_trace_id(trace.get("trace_id"))
        raw_user_id = trace.get("user_id", "anonymous")
        raw_session_id = trace.get("session_id", "default")
        user_hash = hash_telemetry_id(raw_user_id, default="anonymous")
        # Salt session hash with user_id so two users sharing session_id="default" never collide.
        session_hash = hash_telemetry_id(f"{raw_user_id}:{raw_session_id}", default="default")
        enriched = {
            **trace,
            "trace_id": langfuse_trace_id,
            "ais_trace_id": ais_trace_id,
            "user_id": user_hash,
            "session_id": session_hash,
            "timestamp": time.time(),
        }
        self.traces.append(enriched)
        if len(self.traces) > 500:
            self.traces = self.traces[-500:]

        if self.is_remote_enabled():
            self._send_to_langfuse(enriched)
        return langfuse_trace_id

    def _send_to_langfuse(self, trace: Dict[str, Any]) -> None:
        token = base64.b64encode(f"{self.public_key}:{self.secret_key}".encode()).decode()
        batch_payload = {
            "batch": [
                {
                    "id": str(uuid.uuid4()),
                    "type": "trace-create",
                    "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "body": {
                        "id": trace["trace_id"],
                        "name": trace.get("feature", "tutor_chat"),
                        "userId": trace.get("user_id", "anonymous"),
                        "sessionId": trace.get("session_id", "default"),
                        "metadata": {
                            "ais_trace_id": trace.get("ais_trace_id"),
                            "prompt_version": trace.get("prompt_version"),
                            "provider": trace.get("provider"),
                            "model": trace.get("model"),
                            "fallback_used": trace.get("fallback_used"),
                            "cache_hit": trace.get("cache_hit"),
                            "latency_ms": trace.get("latency_ms"),
                            "input_tokens": trace.get("input_tokens"),
                            "output_tokens": trace.get("output_tokens"),
                            "cost_usd": trace.get("cost_usd"),
                            "schema_valid": trace.get("schema_valid"),
                            "guardrail_passed": trace.get("guardrail_passed"),
                            "retrieval_recall": trace.get("retrieval_recall"),
                        },
                    },
                }
            ]
        }
        try:
            with httpx.Client(timeout=3.0) as client:
                client.post(
                    f"{self.host}/api/public/ingestion",
                    headers={
                        "Authorization": f"Basic {token}",
                        "Content-Type": "application/json",
                    },
                    json=batch_payload,
                )
        except Exception as exc:
            logger.warning("No se pudo enviar traza a Langfuse: %s", exc)


default_observer = LangfuseObserver()
