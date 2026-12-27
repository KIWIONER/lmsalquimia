"""Environment-driven configuration for the decoupled ais_guard package."""

from __future__ import annotations

import os
import socket
from dataclasses import dataclass, field

VALID_MODES: tuple[str, ...] = ("off", "shadow", "enforce")
DEFAULT_EXCLUDED_PATHS: tuple[str, ...] = (
    "/health",
    "/docs",
    "/openapi.json",
    "/redoc",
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


def _parse_int(raw: str | None, default: int, *, min_value: int | None = None) -> int:
    try:
        value = int((raw or "").strip()) if raw is not None and raw.strip() else default
    except ValueError:
        value = default
    if min_value is not None and value < min_value:
        return min_value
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

    # Behavioral & WAF-lite thresholds
    rl_window_s: int = 1
    rl_limit: int = 20
    bulkhead_ttl_s: int = 15
    enum_window_s: int = 60
    enum_404_threshold: int = 3
    trust_proxy_headers: bool = False
    waf_query_params: tuple[str, ...] = ("name", "path", "file", "filepath")
    session_cookie_names: tuple[str, ...] = ("session", "session_id", "sid")

    # Redis Stream telemetry settings
    events_stream_key: str = "ais:events"
    events_maxlen: int = 1000

    # Multi-app worker settings
    sample_per_group: int = 2
    consumer_group: str = "ais_guard_workers"
    consumer_name: str = field(default_factory=lambda: f"ais-guard-{socket.gethostname()}")
    batch_max: int = 500

    def __post_init__(self) -> None:
        object.__setattr__(self, "app_id", (self.app_id or "default_app").strip() or "default_app")
        object.__setattr__(self, "mode", _parse_mode(self.mode, "shadow"))
        object.__setattr__(self, "redis_timeout_ms", max(1, int(self.redis_timeout_ms)))
        object.__setattr__(self, "rl_window_s", max(1, int(self.rl_window_s)))
        object.__setattr__(self, "rl_limit", max(1, int(self.rl_limit)))
        object.__setattr__(self, "bulkhead_ttl_s", max(1, int(self.bulkhead_ttl_s)))
        object.__setattr__(self, "enum_window_s", max(1, int(self.enum_window_s)))
        object.__setattr__(self, "enum_404_threshold", max(1, int(self.enum_404_threshold)))
        object.__setattr__(self, "events_maxlen", max(1, int(self.events_maxlen)))
        object.__setattr__(self, "sample_per_group", validate_sample_per_group(int(self.sample_per_group)))
        object.__setattr__(self, "batch_max", max(1, int(self.batch_max)))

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
            rl_window_s=_parse_int(os.getenv("AIS_RL_WINDOW_S"), 1, min_value=1),
            rl_limit=_parse_int(os.getenv("AIS_RL_LIMIT"), 20, min_value=1),
            bulkhead_ttl_s=_parse_int(os.getenv("AIS_BULKHEAD_TTL_S"), 15, min_value=1),
            enum_window_s=_parse_int(os.getenv("AIS_ENUM_WINDOW_S"), 60, min_value=1),
            enum_404_threshold=_parse_int(os.getenv("AIS_ENUM_404_THRESHOLD"), 3, min_value=1),
            trust_proxy_headers=_parse_bool(os.getenv("AIS_TRUST_PROXY_HEADERS"), False),
            events_stream_key=os.getenv("AIS_EVENTS_STREAM_KEY", "ais:events"),
            events_maxlen=_parse_int(os.getenv("AIS_EVENTS_MAXLEN"), 1000, min_value=1),
            sample_per_group=validate_sample_per_group(
                _parse_int(os.getenv("AIS_SAMPLE_PER_GROUP"), 2, min_value=1)
            ),
            consumer_group=os.getenv("AIS_CONSUMER_GROUP", "ais_guard_workers"),
            consumer_name=os.getenv("AIS_CONSUMER_NAME", f"ais-guard-{socket.gethostname()}"),
            batch_max=_parse_int(os.getenv("AIS_BATCH_MAX"), 500, min_value=1),
        )


def load_config() -> AISGuardConfig:
    """Convenience helper that reads configuration from the current environment."""
    return AISGuardConfig.from_env()
