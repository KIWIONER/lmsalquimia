"""Environment-driven configuration for the decoupled ais_guard package."""

from __future__ import annotations

import os
import socket
from dataclasses import dataclass, field

VALID_MODES: tuple[str, ...] = ("off", "shadow", "enforce")
VALID_WORKER_PROVIDERS: tuple[str, ...] = ("deterministic", "openai_compat")
DEFAULT_EXCLUDED_PATHS: tuple[str, ...] = (
    "/health",
    "/health/ais",
    "/docs",
    "/openapi.json",
    "/redoc",
)
DEFAULT_EXPENSIVE_ROUTE_PREFIXES: tuple[str, ...] = (
    "/api/chat",
    "/api/quiz",
    "/api/pdf",
    "/api/cards/refine",
    "/api/vector/index",
)
DEFAULT_WORKER_PROTECTED_ROUTES: tuple[str, ...] = (
    "/api/chat",
    "/api/chat/stream",
)


def _parse_bool(raw: str | None, default: bool) -> bool:
    if raw is None or not raw.strip():
        return default
    value = raw.strip().lower()
    if value in {"1", "true", "yes", "on"}:
        return True
    if value in {"0", "false", "no", "off"}:
        return False
    return default


def _parse_mode(raw: str | None, default: str = "shadow") -> str:
    value = (raw or default).strip().lower()
    if value in VALID_MODES:
        return value
    return default


def _parse_worker_provider(raw: str | None, default: str = "deterministic") -> str:
    value = (raw or default).strip().lower()
    if value in VALID_WORKER_PROVIDERS:
        return value
    return default


def _parse_int(raw: str | None, default: int, *, min_value: int | None = None, max_value: int | None = None) -> int:
    try:
        value = int((raw or "").strip()) if raw is not None and raw.strip() else default
    except ValueError:
        value = default
    if min_value is not None and value < min_value:
        value = min_value
    if max_value is not None and value > max_value:
        value = max_value
    return value


def _parse_float(raw: str | None, default: float, *, min_value: float | None = None, max_value: float | None = None) -> float:
    try:
        value = float((raw or "").strip()) if raw is not None and raw.strip() else default
    except ValueError:
        value = default
    if min_value is not None and value < min_value:
        value = min_value
    if max_value is not None and value > max_value:
        value = max_value
    return value


def _parse_csv(raw: str | None, default: tuple[str, ...]) -> tuple[str, ...]:
    if raw is None:
        return default
    items = [part.strip() for part in raw.split(",") if part.strip()]
    return tuple(items)


def validate_sample_per_group(value: int) -> int:
    """Keep frugal sampling strictly within 1..3 samples per (app_id, vector) group."""
    if not 1 <= value <= 3:
        raise ValueError(f"sample_per_group must be between 1 and 3, got {value}.")
    return value


@dataclass(frozen=True)
class AISGuardConfig:
    """Configuration for AISGuardMiddleware and the multi-app AISGuardWorker."""

    app_id: str = "default_app"
    mode: str = "shadow"
    redis_url: str = "redis://localhost:6379/0"
    redis_timeout_ms: int = 50
    fail_open: bool = True
    excluded_paths: tuple[str, ...] = DEFAULT_EXCLUDED_PATHS
    bulkhead_enabled: bool = True
    lua_atomic_enabled: bool = True

    # Kill switch (TTL flag in Redis)
    killswitch_enabled: bool = True
    killswitch_methods: tuple[str, ...] = ("POST", "PUT", "PATCH", "DELETE")
    killswitch_exempt_paths: tuple[str, ...] = ()

    # Secondary per-IP rate limit (evaluated before creating unauthenticated subject keys)
    ip_rl_limit: int = 0
    ip_rl_window_s: int = 60
    ip_rl_ban_ttl_s: int = 30

    # Behavioral & WAF-lite thresholds
    rl_window_s: int = 1
    rl_limit: int = 20
    bulkhead_ttl_s: int = 15
    daily_req_limit: int = 0
    daily_window_s: int = 86400
    slow_enabled: bool = False
    slow_window_s: int = 600
    slow_threshold: int = 100
    slow_cooldown_s: int = 300
    enum_window_s: int = 60
    enum_404_threshold: int = 3
    trust_proxy_headers: bool = False
    waf_query_params: tuple[str, ...] = ("name", "path", "file", "filepath")
    session_cookie_names: tuple[str, ...] = ("session", "session_id", "sid")

    # Telemetry / correlation metadata (100% agnostic, env-driven)
    deploy_sha: str = ""
    edge_request_id_header: str = ""
    hash_ip_in_events: bool = True
    hash_secret: str = ""

    # Lightweight in-memory fallback when Redis is down or unconfigured
    local_fallback_enabled: bool = True
    local_fallback_rl_limit: int = 10
    local_fallback_rl_window_s: int = 10
    expensive_route_prefixes: tuple[str, ...] = DEFAULT_EXPENSIVE_ROUTE_PREFIXES
    local_fallback_fail_closed_expensive: bool = False

    # Redis Stream telemetry settings
    events_stream_key: str = "ais:events"
    events_maxlen: int = 1000

    # Multi-app worker settings (legacy AIS_* retained for compatibility)
    sample_per_group: int = 2
    consumer_group: str = "ais_guard_workers"
    consumer_name: str = field(default_factory=lambda: f"ais-guard-{socket.gethostname()}")
    batch_max: int = 500

    # Phase 4 cold-path worker settings (AIS_WORKER_*)
    worker_provider: str = "deterministic"
    worker_llm_base_url: str = ""
    worker_llm_model: str = ""
    worker_llm_api_key: str = ""
    worker_llm_timeout_s: float = 15.0
    worker_llm_max_tokens: int = 384
    worker_sample_size: int = 2
    worker_batch_max: int = 50
    worker_min_evidence_for_action: int = 5
    worker_min_subjects_for_global_action: int = 5
    worker_max_deliveries: int = 3
    worker_claim_idle_ms: int = 60000
    worker_consumer_group: str = ""
    worker_proposals_stream: str = ""
    worker_proposals_maxlen: int = 1000
    worker_proposals_jsonl: str = ""
    worker_dlq_stream: str = ""
    worker_dlq_maxlen: int = 1000
    worker_strict_schema: bool = False
    worker_protected_routes: tuple[str, ...] = DEFAULT_WORKER_PROTECTED_ROUTES

    def __post_init__(self) -> None:
        resolved_app_id = (self.app_id or "default_app").strip() or "default_app"
        object.__setattr__(self, "app_id", resolved_app_id)
        object.__setattr__(self, "mode", _parse_mode(self.mode, "shadow"))
        object.__setattr__(self, "redis_timeout_ms", max(1, int(self.redis_timeout_ms)))
        object.__setattr__(
            self,
            "killswitch_methods",
            tuple(m.strip().upper() for m in self.killswitch_methods if m.strip()),
        )
        object.__setattr__(self, "ip_rl_limit", max(0, int(self.ip_rl_limit)))
        object.__setattr__(self, "ip_rl_window_s", max(1, int(self.ip_rl_window_s)))
        object.__setattr__(self, "ip_rl_ban_ttl_s", max(1, int(self.ip_rl_ban_ttl_s)))
        object.__setattr__(self, "rl_window_s", max(1, int(self.rl_window_s)))
        object.__setattr__(self, "rl_limit", max(1, int(self.rl_limit)))
        object.__setattr__(self, "bulkhead_ttl_s", max(1, int(self.bulkhead_ttl_s)))
        object.__setattr__(self, "daily_req_limit", max(0, int(self.daily_req_limit)))
        object.__setattr__(self, "daily_window_s", max(1, int(self.daily_window_s)))
        object.__setattr__(self, "slow_window_s", max(1, int(self.slow_window_s)))
        object.__setattr__(self, "slow_threshold", max(1, int(self.slow_threshold)))
        object.__setattr__(self, "slow_cooldown_s", max(1, int(self.slow_cooldown_s)))
        object.__setattr__(self, "enum_window_s", max(1, int(self.enum_window_s)))
        object.__setattr__(self, "enum_404_threshold", max(1, int(self.enum_404_threshold)))
        object.__setattr__(self, "deploy_sha", (self.deploy_sha or "").strip()[:64])
        object.__setattr__(
            self,
            "edge_request_id_header",
            (self.edge_request_id_header or "").strip().lower(),
        )
        object.__setattr__(self, "events_maxlen", max(1, int(self.events_maxlen)))
        object.__setattr__(self, "local_fallback_rl_limit", max(1, int(self.local_fallback_rl_limit)))
        object.__setattr__(self, "local_fallback_rl_window_s", max(1, int(self.local_fallback_rl_window_s)))
        object.__setattr__(
            self,
            "expensive_route_prefixes",
            tuple(p.strip() for p in self.expensive_route_prefixes if p.strip()),
        )
        object.__setattr__(self, "sample_per_group", validate_sample_per_group(int(self.sample_per_group)))
        object.__setattr__(self, "batch_max", max(1, int(self.batch_max)))

        # Phase 4 worker normalization
        object.__setattr__(self, "worker_provider", _parse_worker_provider(self.worker_provider))
        object.__setattr__(self, "worker_llm_base_url", (self.worker_llm_base_url or "").strip())
        object.__setattr__(self, "worker_llm_model", (self.worker_llm_model or "").strip())
        object.__setattr__(self, "worker_llm_api_key", (self.worker_llm_api_key or "").strip())
        object.__setattr__(self, "worker_llm_timeout_s", max(1.0, min(120.0, float(self.worker_llm_timeout_s))))
        object.__setattr__(self, "worker_llm_max_tokens", max(32, min(1024, int(self.worker_llm_max_tokens))))
        object.__setattr__(self, "worker_sample_size", validate_sample_per_group(int(self.worker_sample_size)))
        object.__setattr__(self, "worker_batch_max", max(10, min(200, int(self.worker_batch_max))))
        object.__setattr__(
            self,
            "worker_min_evidence_for_action",
            max(1, int(self.worker_min_evidence_for_action)),
        )
        object.__setattr__(
            self,
            "worker_min_subjects_for_global_action",
            max(1, int(self.worker_min_subjects_for_global_action)),
        )
        object.__setattr__(self, "worker_max_deliveries", max(1, int(self.worker_max_deliveries)))
        object.__setattr__(self, "worker_claim_idle_ms", max(0, int(self.worker_claim_idle_ms)))
        object.__setattr__(
            self,
            "worker_consumer_group",
            (self.worker_consumer_group or "").strip() or f"ais_worker:{resolved_app_id}",
        )
        object.__setattr__(
            self,
            "worker_proposals_stream",
            (self.worker_proposals_stream or "").strip() or f"ais:proposals:{resolved_app_id}",
        )
        object.__setattr__(self, "worker_proposals_maxlen", max(1, int(self.worker_proposals_maxlen)))
        object.__setattr__(self, "worker_proposals_jsonl", (self.worker_proposals_jsonl or "").strip())
        object.__setattr__(
            self,
            "worker_dlq_stream",
            (self.worker_dlq_stream or "").strip() or f"ais:events:dlq:{resolved_app_id}",
        )
        object.__setattr__(self, "worker_dlq_maxlen", max(1, int(self.worker_dlq_maxlen)))
        object.__setattr__(
            self,
            "worker_protected_routes",
            tuple(r.strip() for r in self.worker_protected_routes if r.strip()),
        )

    @property
    def redis_timeout_s(self) -> float:
        return self.redis_timeout_ms / 1000.0

    @classmethod
    def from_env(cls) -> "AISGuardConfig":
        """Build an AISGuardConfig instance from environment variables."""
        env_name = os.getenv("ENVIRONMENT", "").strip().lower()
        is_prod_runtime = env_name in ("prod", "production") or bool(
            os.getenv("VERCEL", "").strip()
        )
        in_pytest = bool(os.getenv("PYTEST_CURRENT_TEST"))
        default_redis_url = (
            "" if (is_prod_runtime and not in_pytest) else "redis://localhost:6379/0"
        )
        raw_redis_url = os.getenv("AIS_REDIS_URL")
        resolved_redis_url = (
            raw_redis_url.strip() if raw_redis_url is not None else default_redis_url
        )
        return cls(
            app_id=os.getenv("AIS_APP_ID", "default_app"),
            mode=_parse_mode(os.getenv("AIS_MODE"), "shadow"),
            redis_url=resolved_redis_url,
            redis_timeout_ms=_parse_int(os.getenv("AIS_REDIS_TIMEOUT_MS"), 50, min_value=1),
            fail_open=_parse_bool(os.getenv("AIS_FAIL_OPEN"), True),
            excluded_paths=_parse_csv(os.getenv("AIS_EXCLUDED_PATHS"), DEFAULT_EXCLUDED_PATHS),
            bulkhead_enabled=_parse_bool(os.getenv("AIS_BULKHEAD_ENABLED"), True),
            lua_atomic_enabled=_parse_bool(os.getenv("AIS_LUA_ATOMIC_ENABLED"), True),
            killswitch_enabled=_parse_bool(os.getenv("AIS_KILLSWITCH_ENABLED"), True),
            killswitch_methods=_parse_csv(
                os.getenv("AIS_KILLSWITCH_METHODS"),
                ("POST", "PUT", "PATCH", "DELETE"),
            ),
            killswitch_exempt_paths=_parse_csv(os.getenv("AIS_KILLSWITCH_EXEMPT_PATHS"), ()),
            ip_rl_limit=_parse_int(os.getenv("AIS_IP_RL_LIMIT"), 0, min_value=0),
            ip_rl_window_s=_parse_int(os.getenv("AIS_IP_RL_WINDOW_S"), 60, min_value=1),
            ip_rl_ban_ttl_s=_parse_int(os.getenv("AIS_IP_RL_BAN_TTL_S"), 30, min_value=1),
            rl_window_s=_parse_int(os.getenv("AIS_RL_WINDOW_S"), 1, min_value=1),
            rl_limit=_parse_int(os.getenv("AIS_RL_LIMIT"), 20, min_value=1),
            bulkhead_ttl_s=_parse_int(os.getenv("AIS_BULKHEAD_TTL_S"), 15, min_value=1),
            daily_req_limit=_parse_int(os.getenv("AIS_DAILY_REQ_LIMIT"), 0, min_value=0),
            daily_window_s=_parse_int(os.getenv("AIS_DAILY_WINDOW_S"), 86400, min_value=1),
            slow_enabled=_parse_bool(os.getenv("AIS_SLOW_ENABLED"), False),
            slow_window_s=_parse_int(os.getenv("AIS_SLOW_WINDOW_S"), 600, min_value=1),
            slow_threshold=_parse_int(os.getenv("AIS_SLOW_THRESHOLD"), 100, min_value=1),
            slow_cooldown_s=_parse_int(os.getenv("AIS_SLOW_COOLDOWN_S"), 300, min_value=1),
            enum_window_s=_parse_int(os.getenv("AIS_ENUM_WINDOW_S"), 60, min_value=1),
            enum_404_threshold=_parse_int(os.getenv("AIS_ENUM_404_THRESHOLD"), 3, min_value=1),
            trust_proxy_headers=_parse_bool(os.getenv("AIS_TRUST_PROXY_HEADERS"), False),
            deploy_sha=os.getenv("AIS_DEPLOY_SHA", "").strip() or os.getenv("VERCEL_GIT_COMMIT_SHA", "").strip(),
            edge_request_id_header=os.getenv("AIS_EDGE_REQUEST_ID_HEADER", ""),
            hash_ip_in_events=_parse_bool(os.getenv("AIS_HASH_IP_IN_EVENTS"), True),
            hash_secret=os.getenv("AIS_HASH_SECRET", "").strip(),
            local_fallback_enabled=_parse_bool(os.getenv("AIS_LOCAL_FALLBACK_ENABLED"), True),
            local_fallback_rl_limit=_parse_int(os.getenv("AIS_LOCAL_FALLBACK_RL_LIMIT"), 10, min_value=1),
            local_fallback_rl_window_s=_parse_int(os.getenv("AIS_LOCAL_FALLBACK_RL_WINDOW_S"), 10, min_value=1),
            expensive_route_prefixes=_parse_csv(
                os.getenv("AIS_EXPENSIVE_ROUTE_PREFIXES"),
                DEFAULT_EXPENSIVE_ROUTE_PREFIXES,
            ),
            local_fallback_fail_closed_expensive=_parse_bool(
                os.getenv("AIS_LOCAL_FALLBACK_FAIL_CLOSED_EXPENSIVE"),
                False,
            ),
            events_stream_key=os.getenv("AIS_EVENTS_STREAM_KEY", "ais:events"),
            events_maxlen=_parse_int(os.getenv("AIS_EVENTS_MAXLEN"), 1000, min_value=1),
            sample_per_group=validate_sample_per_group(
                _parse_int(os.getenv("AIS_SAMPLE_PER_GROUP"), 2, min_value=1)
            ),
            consumer_group=os.getenv("AIS_CONSUMER_GROUP", "ais_guard_workers"),
            consumer_name=os.getenv("AIS_CONSUMER_NAME", f"ais-guard-{socket.gethostname()}"),
            batch_max=_parse_int(os.getenv("AIS_BATCH_MAX"), 500, min_value=1),
            worker_provider=_parse_worker_provider(os.getenv("AIS_WORKER_PROVIDER"), "deterministic"),
            worker_llm_base_url=os.getenv("AIS_WORKER_LLM_BASE_URL", ""),
            worker_llm_model=os.getenv("AIS_WORKER_LLM_MODEL", ""),
            worker_llm_api_key=os.getenv("AIS_WORKER_LLM_API_KEY", ""),
            worker_llm_timeout_s=_parse_float(
                os.getenv("AIS_WORKER_LLM_TIMEOUT_S"), 15.0, min_value=1.0, max_value=120.0
            ),
            worker_llm_max_tokens=_parse_int(
                os.getenv("AIS_WORKER_LLM_MAX_TOKENS"), 384, min_value=32, max_value=1024
            ),
            worker_sample_size=validate_sample_per_group(
                _parse_int(os.getenv("AIS_WORKER_SAMPLE_SIZE"), 2, min_value=1, max_value=3)
            ),
            worker_batch_max=_parse_int(
                os.getenv("AIS_WORKER_BATCH_MAX"), 50, min_value=10, max_value=200
            ),
            worker_min_evidence_for_action=_parse_int(
                os.getenv("AIS_WORKER_MIN_EVIDENCE_FOR_ACTION"), 5, min_value=1
            ),
            worker_min_subjects_for_global_action=_parse_int(
                os.getenv("AIS_WORKER_MIN_SUBJECTS_FOR_GLOBAL_ACTION"), 5, min_value=1
            ),
            worker_max_deliveries=_parse_int(
                os.getenv("AIS_WORKER_MAX_DELIVERIES"), 3, min_value=1
            ),
            worker_claim_idle_ms=_parse_int(
                os.getenv("AIS_WORKER_CLAIM_IDLE_MS"), 60000, min_value=0
            ),
            worker_consumer_group=os.getenv("AIS_WORKER_CONSUMER_GROUP", ""),
            worker_proposals_stream=os.getenv("AIS_WORKER_PROPOSALS_STREAM", ""),
            worker_proposals_maxlen=_parse_int(
                os.getenv("AIS_WORKER_PROPOSALS_MAXLEN"), 1000, min_value=1
            ),
            worker_proposals_jsonl=os.getenv("AIS_WORKER_PROPOSALS_JSONL", ""),
            worker_dlq_stream=os.getenv("AIS_WORKER_DLQ_STREAM", ""),
            worker_dlq_maxlen=_parse_int(
                os.getenv("AIS_WORKER_DLQ_MAXLEN"), 1000, min_value=1
            ),
            worker_strict_schema=_parse_bool(os.getenv("AIS_WORKER_STRICT_SCHEMA"), False),
            worker_protected_routes=_parse_csv(
                os.getenv("AIS_WORKER_PROTECTED_ROUTES"),
                DEFAULT_WORKER_PROTECTED_ROUTES,
            ),
        )


def load_config() -> AISGuardConfig:
    """Convenience helper that reads configuration from the current environment."""
    return AISGuardConfig.from_env()
