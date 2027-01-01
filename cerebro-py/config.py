import os
import re
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
env_local_path = ROOT_DIR / ".env.local"

if env_local_path.exists():
    load_dotenv(env_local_path)
else:
    load_dotenv()

SUPABASE_URL = (
    os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or ""
).strip()
SUPABASE_ANON_KEY = (
    os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY")
    or os.getenv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
    or ""
)
SUPABASE_SERVICE_ROLE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_SECRET_KEY")
    or ""
).strip()

# Esquema PostgreSQL canónico (consolidado en PR-TD-4)
DB_SCHEMA = os.getenv("DB_SCHEMA", "lmsalquimia").strip() or "lmsalquimia"


def require_supabase_service_role_key() -> str:
    """Devuelve SUPABASE_SERVICE_ROLE_KEY (o SUPABASE_SECRET_KEY) o falla cerrado."""
    key = (
        os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SUPABASE_SECRET_KEY")
        or SUPABASE_SERVICE_ROLE_KEY
        or ""
    ).strip()
    if not key:
        raise RuntimeError(
            "SUPABASE_SERVICE_ROLE_KEY (o SUPABASE_SECRET_KEY) es obligatorio para operaciones privilegiadas de servidor."
        )
    return key

# Entorno de ejecución (fail-closed en producción/Vercel para URLs locales)
ENVIRONMENT = os.getenv("ENVIRONMENT", "").strip().lower()
_IS_PROD_RUNTIME = ENVIRONMENT in ("prod", "production") or bool(
    os.getenv("VERCEL", "").strip()
)
_DEFAULT_QDRANT_URL = (
    ""
    if (_IS_PROD_RUNTIME and not os.getenv("PYTEST_CURRENT_TEST"))
    else "http://127.0.0.1:6333"
)

# Qdrant Vector DB (Fase 3: alquimia_ciencia_v2 + BAAI/bge-m3 1024d)
QDRANT_URL = os.getenv("QDRANT_URL", _DEFAULT_QDRANT_URL).strip()
QDRANT_API_KEY = os.getenv("QDRANT_API_KEY", "")
QDRANT_COLLECTION = os.getenv("QDRANT_COLLECTION", "alquimia_ciencia_v2")
QDRANT_COLLECTION_ROLLBACK = os.getenv("QDRANT_COLLECTION_ROLLBACK", "alquimia_ciencia")
QDRANT_SCORE_THRESHOLD = float(os.getenv("QDRANT_SCORE_THRESHOLD", "0.15"))

# Embeddings (Fail-closed: sin fallback a vectores cero, aleatorios o mock)
EMBEDDING_PROVIDER = os.getenv("EMBEDDING_PROVIDER", "openai_compat").strip().lower()
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "BAAI/bge-m3").strip()
EMBEDDING_HASH_MODEL_ID: Optional[str] = (
    os.getenv("EMBEDDING_HASH_MODEL_ID", "").strip() or None
)
EMBEDDING_DIMENSION = int(os.getenv("EMBEDDING_DIMENSION", "1024"))
EMBEDDINGS_BASE_URL = os.getenv("EMBEDDINGS_BASE_URL", "").strip()
EMBEDDINGS_API_KEY = os.getenv("EMBEDDINGS_API_KEY", "").strip()
EMBEDDINGS_TIMEOUT_S = float(os.getenv("EMBEDDINGS_TIMEOUT_S", "15.0"))

# Prefijos S3 permitidos para lectura unificada de catálogo y datasets
ALLOWED_S3_PREFIXES = tuple(
    p.strip().lstrip("/")
    for p in os.getenv("ALLOWED_S3_PREFIXES", "uploads/pdfs/,datasets/,catalog/").split(",")
    if p.strip()
)

def _extract_cloudflare_account_id(base_url: str) -> str:
    """Extrae account_id de EMBEDDINGS_BASE_URL si apunta a Cloudflare Workers AI."""
    match = re.match(
        r"^https://api\.cloudflare\.com/client/v4/accounts/([^/]+)/ai/v1/?$",
        (base_url or "").strip(),
    )
    return match.group(1).strip() if match else ""


# LLM Router (Fase 2 + Cloudflare Workers AI + Modalidad Dev GPU Local)
LLM_MODE = os.getenv("LLM_MODE", "prod_api")
LLM_PROVIDER_ORDER = [
    p.strip().lower()
    for p in os.getenv("LLM_PROVIDER_ORDER", "gemini,cloudflare,openai").split(",")
    if p.strip()
]
LLM_REQUEST_TIMEOUT_S = float(os.getenv("LLM_REQUEST_TIMEOUT_S", "5.2"))
CLOUDFLARE_LLM_TIMEOUT_S = float(
    os.getenv("CLOUDFLARE_LLM_TIMEOUT_S", os.getenv("LLM_REQUEST_TIMEOUT_S", "5.2"))
)

_DERIVED_CF_ACCOUNT_ID = _extract_cloudflare_account_id(EMBEDDINGS_BASE_URL)
CLOUDFLARE_ACCOUNT_ID = (
    os.getenv("CLOUDFLARE_ACCOUNT_ID", "").strip() or _DERIVED_CF_ACCOUNT_ID
)
CLOUDFLARE_API_TOKEN = os.getenv("CLOUDFLARE_API_TOKEN", "").strip() or (
    EMBEDDINGS_API_KEY if _DERIVED_CF_ACCOUNT_ID else ""
)
CLOUDFLARE_LLM_MODEL = os.getenv(
    "CLOUDFLARE_LLM_MODEL", "@cf/google/gemma-4-26b-a4b-it"
).strip()

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
OPENAI_FALLBACK_MODEL = os.getenv("OPENAI_FALLBACK_MODEL", "gpt-4o-mini")
LOCAL_LLM_URL = os.getenv("LOCAL_LLM_URL", "http://127.0.0.1:11434/v1")
LOCAL_LLM_MODEL = os.getenv("LOCAL_LLM_MODEL", "hermes3:8b")
LOCAL_LLM_API_KEY = os.getenv("LOCAL_LLM_API_KEY", "ollama")
LOCAL_LLM_TIMEOUT_S = float(os.getenv("LOCAL_LLM_TIMEOUT_S", "45.0"))
LOCAL_LLM_NUM_CTX = int(os.getenv("LOCAL_LLM_NUM_CTX", "4096"))

# LLM Budget & Graceful Degradation (Fase 2 AIS)
LLM_USER_DAILY_TOKEN_LIMIT = int(os.getenv("LLM_USER_DAILY_TOKEN_LIMIT", "0"))
LLM_GLOBAL_DAILY_TOKEN_LIMIT = int(os.getenv("LLM_GLOBAL_DAILY_TOKEN_LIMIT", "0"))
LLM_GLOBAL_SOFT_PCT = max(1, min(100, int(os.getenv("LLM_GLOBAL_SOFT_PCT", "80"))))
LLM_SOFT_BLOCK_ANONYMOUS = os.getenv("LLM_SOFT_BLOCK_ANONYMOUS", "false").strip().lower() in {
    "1",
    "true",
    "yes",
    "on",
}
LLM_BUDGET_REDIS_URL = (
    os.getenv("LLM_BUDGET_REDIS_URL") or os.getenv("AIS_REDIS_URL") or ""
).strip()
LLM_BUDGET_REDIS_TIMEOUT_MS = max(1, int(os.getenv("LLM_BUDGET_REDIS_TIMEOUT_MS", "500")))
LLM_BUDGET_FAIL_OPEN = os.getenv("LLM_BUDGET_FAIL_OPEN", "true").strip().lower() not in {
    "0",
    "false",
    "no",
    "off",
}

# Langfuse Observability (Fase 2)
LANGFUSE_PUBLIC_KEY = os.getenv("LANGFUSE_PUBLIC_KEY", "")
LANGFUSE_SECRET_KEY = os.getenv("LANGFUSE_SECRET_KEY", "")
LANGFUSE_HOST = os.getenv("LANGFUSE_HOST", "https://cloud.langfuse.com")

PORT = int(os.getenv("CEREBRO_PY_PORT", "8155"))
HOST = os.getenv("CEREBRO_PY_HOST", "127.0.0.1")

# Seguridad M2M, CORS y límites de ingesta PDF
ALQUIMIA_BACKEND_API_KEY = os.getenv("ALQUIMIA_BACKEND_API_KEY", "").strip()
ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:3100,http://127.0.0.1:3100",
    ).split(",")
    if origin.strip()
]
ALLOWED_PDF_DOMAINS = [
    domain.strip().lower()
    for domain in os.getenv("ALLOWED_PDF_DOMAINS", "").split(",")
    if domain.strip()
]
MAX_PDF_BYTES = int(os.getenv("MAX_PDF_BYTES", str(25 * 1024 * 1024)))
