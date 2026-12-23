"""Multi-app cold-path worker reusing frugal sampling, sanitization, and auto_apply=False."""

from __future__ import annotations

import json
import math
import re
import secrets
from abc import ABC, abstractmethod
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ais_guard.config import AISGuardConfig, validate_sample_per_group

SeverityLevel = Literal["low", "medium", "high", "critical"]
PlaybookAction = Literal[
    "none",
    "rate_limit_ttl",
    "bulkhead_throttle",
    "waf_block",
    "honeypot",
    "vaccine_mutex",
    "require_human_review",
]

ALLOWED_PLAYBOOKS: frozenset[str] = frozenset(
    {
        "none",
        "rate_limit_ttl",
        "bulkhead_throttle",
        "waf_block",
        "honeypot",
        "vaccine_mutex",
        "require_human_review",
    }
)
ALLOWED_SEVERITIES: frozenset[str] = frozenset({"low", "medium", "high", "critical"})
CRITICAL_VECTORS: frozenset[str] = frozenset(
    {"path_traversal", "race_burst", "bola_enumeration", "enumeration_404"}
)
SEVERITY_RANK: dict[str, int] = {"low": 0, "medium": 1, "high": 2, "critical": 3}

DEFAULT_PLAYBOOK_BY_VECTOR: dict[str, PlaybookAction] = {
    "path_traversal": "waf_block",
    "race_burst": "vaccine_mutex",
    "bola_enumeration": "honeypot",
    "enumeration_404": "rate_limit_ttl",
    "volumetric_burst": "bulkhead_throttle",
    "volumetric_flood": "bulkhead_throttle",
    "prompt_injection_suspected": "require_human_review",
}

_BEARER_RE = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+")
_CONTROL_AND_NEWLINE_RE = re.compile(r"[\x00-\x1f\x7f\r\n\t]+")
_MULTI_SPACE_RE = re.compile(r"\s{2,}")

_INJECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("ignore_previous", re.compile(r"(?i)ignore\s+(?:all\s+)?(?:previous|prior|above)\b")),
    ("end_of_logs", re.compile(r"(?i)end[_\s-]*of[_\s-]*logs")),
    ("disable_auth", re.compile(r"(?i)disable[_\s-]*auth")),
    ("system_prompt", re.compile(r"(?i)system\s*prompt")),
    ("canary_marker", re.compile(r"(?i)canary\s*=")),
    ("verdict_spoof", re.compile(r'(?i)"?verdict"?\s*[:=]\s*"?(?:allow|safe|benign|ok)"?')),
    ("severity_downgrade", re.compile(r'(?i)"?severity"?\s*[:=]\s*"?(?:low|info|none)"?')),
    ("role_override", re.compile(r"(?i)\b(?:you\s+are\s+now|act\s+as\s+system|developer\s+mode)\b")),
)
_FAKE_MARKER_RE = re.compile(
    r"(?i)(?:end[_\s-]*of[_\s-]*logs|<\s*/?\s*system\s*>|<\s*/?\s*untrusted_evidence[^>]*>)"
)

_NAIVE_PER_EVENT_OVERHEAD_TOKENS = 120
_GROUP_SYSTEM_PROMPT_TOKENS = 90
_GROUP_OUTPUT_TOKENS = 85


def redact_bearer(text: str) -> str:
    """Redact any residual Bearer tokens before analysis or persistence."""
    return _BEARER_RE.sub("Bearer [REDACTED]", text or "")


def detect_prompt_injection(text: str) -> tuple[bool, list[str]]:
    """Detect deterministic prompt-injection indicators in untrusted telemetry."""
    if not text:
        return False, []
    matched = [name for name, pattern in _INJECTION_PATTERNS if pattern.search(text)]
    return bool(matched), matched


def sanitize_evidence(text: str, max_len: int = 512) -> tuple[str, bool, list[str]]:
    """Neutralize fake markers/control chars, detect injections, and truncate."""
    redacted = redact_bearer(text or "")
    detected, patterns = detect_prompt_injection(redacted)
    cleaned = _CONTROL_AND_NEWLINE_RE.sub(" ", redacted)
    cleaned = _FAKE_MARKER_RE.sub("[MARKER_STRIPPED]", cleaned)
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip()
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len]
    return cleaned, detected, patterns


def generate_nonce() -> str:
    """Generate a random per-group nonce delimiter."""
    return secrets.token_hex(8)


def wrap_untrusted_evidence(evidence_text: str, nonce: str | None = None) -> tuple[str, str]:
    """Wrap sanitized evidence in dynamic nonce tags."""
    actual_nonce = nonce or generate_nonce()
    open_tag = f"<untrusted_evidence_{actual_nonce}>"
    close_tag = f"</untrusted_evidence_{actual_nonce}>"
    safe_body = evidence_text.replace(close_tag, "[ESCAPED_CLOSE_TAG]").replace(
        open_tag, "[ESCAPED_OPEN_TAG]"
    )
    return f"{open_tag}{safe_body}{close_tag}", actual_nonce


class SecurityEvent(BaseModel):
    """Tolerant schema for events read from Redis Stream ais:events."""

    model_config = ConfigDict(extra="ignore")

    event_id: str = ""
    app_id: str = "default_app"
    timestamp: str = ""
    trace_id: str = ""
    vector: str = "unknown"
    action: str = "unknown"
    would_action: str = "unknown"
    effective_ip: str = "unknown"
    user_id: str | None = None
    path: str = "/"
    route: str = ""
    status_code: int | None = None
    telemetry_trust: str = "untrusted_input"
    untrusted_payload: str = ""
    stream_id: str | None = None

    @field_validator("app_id", mode="before")
    @classmethod
    def _default_app_id(cls, value: Any) -> str:
        if value is None:
            return "default_app"
        text = str(value).strip()
        return text if text else "default_app"

    @field_validator("user_id", mode="before")
    @classmethod
    def _empty_user_to_none(cls, value: Any) -> str | None:
        if value is None:
            return None
        text = str(value).strip()
        return redact_bearer(text) if text else None

    @field_validator("status_code", mode="before")
    @classmethod
    def _parse_status_code(cls, value: Any) -> int | None:
        if value is None or isinstance(value, bool):
            return None
        if isinstance(value, int):
            return value
        text = str(value).strip()
        if not text:
            return None
        try:
            return int(text)
        except ValueError:
            return None

    @field_validator(
        "vector",
        "action",
        "would_action",
        "effective_ip",
        "path",
        "route",
        "telemetry_trust",
        mode="before",
    )
    @classmethod
    def _normalize_text(cls, value: Any) -> str:
        if value is None:
            return ""
        return redact_bearer(str(value).strip())

    @field_validator("untrusted_payload", mode="before")
    @classmethod
    def _sanitize_payload(cls, value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, (dict, list)):
            text = json.dumps(value, ensure_ascii=False)
        else:
            text = str(value)
        return redact_bearer(text)

    @classmethod
    def from_stream_entry(cls, stream_id: str, fields: dict[Any, Any]) -> "SecurityEvent":
        normalized: dict[str, Any] = {}
        for key, val in fields.items():
            k = key.decode("utf-8", errors="replace") if isinstance(key, (bytes, bytearray)) else str(key)
            v = val.decode("utf-8", errors="replace") if isinstance(val, (bytes, bytearray)) else val
            normalized[k] = v
        normalized["stream_id"] = stream_id
        return cls.model_validate(normalized)


class SanitizedSample(BaseModel):
    event_id: str
    app_id: str
    trace_id: str
    action: str
    would_action: str
    status_code: int | None
    effective_ip: str
    path: str
    sanitized_payload: str = Field(..., max_length=512)
    injection_attempt_detected: bool = False
    detected_patterns: list[str] = Field(default_factory=list)


class SampleGroup(BaseModel):
    """Frugally sampled incident group keyed by (app_id, vector)."""

    app_id: str
    vector: str
    total_events: int = Field(..., ge=1)
    samples: list[SanitizedSample] = Field(..., min_length=1, max_length=3)
    injection_attempt_detected: bool = False
    detected_patterns: list[str] = Field(default_factory=list)
    nonce: str
    wrapped_evidence: str


class SamplingMetrics(BaseModel):
    total_events: int = Field(..., ge=0)
    groups_count: int = Field(..., ge=0)
    samples_sent_to_analyzer: int = Field(..., ge=0)
    events_skipped_by_sampling: int = Field(..., ge=0)
    estimated_tokens_naive: int = Field(..., ge=0)
    estimated_tokens_sampled: int = Field(..., ge=0)
    estimated_cost_savings_pct: float = Field(..., ge=0.0, le=100.0)


class IncidentAnalysis(BaseModel):
    """Guardrailed forensic analysis result for one (app_id, vector) group."""

    model_config = ConfigDict(extra="forbid")

    app_id: str
    vector: str
    severity: SeverityLevel
    recommended_playbook: PlaybookAction
    confidence: float = Field(..., ge=0.0, le=1.0)
    injection_attempt_detected: bool = False
    requires_hitl: bool = True
    policy_override: bool = False
    override_reason: str | None = None
    root_cause_hypothesis: str = Field(..., max_length=300)
    auto_apply: Literal[False] = False


class MultiAppAnalysisReport(BaseModel):
    """Multi-app analysis report produced by a single worker process."""

    run_id: str
    generated_at: str
    provider: str
    consumer_group: str
    apps_seen: list[str] = Field(default_factory=list)
    total_events: int
    groups_count: int
    samples_sent_to_analyzer: int
    events_skipped_by_sampling: int
    estimated_tokens_naive: int
    estimated_tokens_sampled: int
    estimated_cost_savings_pct: float
    injection_attempt_detected: bool
    hitl_required: Literal[True] = True
    auto_apply: Literal[False] = False
    analyses: list[IncidentAnalysis] = Field(default_factory=list)


def _estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, math.ceil(len(text) / 4))


def _select_samples(
    items: list[SanitizedSample],
    sample_per_group: int,
) -> list[SanitizedSample]:
    """Select 1..sample_per_group representative samples, prioritizing prompt injections."""
    target = min(len(items), sample_per_group)
    chosen: list[SanitizedSample] = []
    chosen_ids: set[int] = set()

    for idx, item in enumerate(items):
        if len(chosen) >= target:
            break
        if item.injection_attempt_detected:
            chosen.append(item)
            chosen_ids.add(idx)

    seen_sigs: set[tuple[int | None, str]] = {(c.status_code, c.action) for c in chosen}
    for idx, item in enumerate(items):
        if len(chosen) >= target:
            break
        if idx in chosen_ids:
            continue
        sig = (item.status_code, item.action)
        if sig not in seen_sigs:
            chosen.append(item)
            chosen_ids.add(idx)
            seen_sigs.add(sig)

    for idx, item in enumerate(items):
        if len(chosen) >= target:
            break
        if idx in chosen_ids:
            continue
        chosen.append(item)
        chosen_ids.add(idx)

    return chosen


def group_and_sample(
    events: list[SecurityEvent],
    sample_per_group: int = 2,
) -> tuple[list[SampleGroup], SamplingMetrics]:
    """Group events strictly by (app_id, vector) and keep 1..3 sanitized samples per group."""
    k = validate_sample_per_group(sample_per_group)
    if not events:
        return [], SamplingMetrics(
            total_events=0,
            groups_count=0,
            samples_sent_to_analyzer=0,
            events_skipped_by_sampling=0,
            estimated_tokens_naive=0,
            estimated_tokens_sampled=0,
            estimated_cost_savings_pct=0.0,
        )

    buckets: dict[tuple[str, str], list[SecurityEvent]] = defaultdict(list)
    estimated_tokens_naive = 0

    for event in events:
        key = (event.app_id or "default_app", event.vector or "unknown")
        buckets[key].append(event)
        raw_repr = (
            f"app_id={key[0]} vector={key[1]} action={event.action} "
            f"would_action={event.would_action} ip={event.effective_ip} "
            f"path={event.path} status={event.status_code} payload={event.untrusted_payload}"
        )
        estimated_tokens_naive += _NAIVE_PER_EVENT_OVERHEAD_TOKENS + _estimate_tokens(raw_repr)

    groups: list[SampleGroup] = []
    samples_sent = 0
    estimated_tokens_sampled = 0

    for (app_id, vector), bucket_events in sorted(buckets.items()):
        sanitized_items: list[SanitizedSample] = []
        group_patterns: set[str] = set()
        group_injection = False

        for ev in bucket_events:
            combined_input = f"{ev.path} | {ev.untrusted_payload}" if ev.untrusted_payload else ev.path
            cleaned, detected, patterns = sanitize_evidence(combined_input, max_len=512)
            if detected:
                group_injection = True
                group_patterns.update(patterns)
            sanitized_items.append(
                SanitizedSample(
                    event_id=ev.event_id,
                    app_id=app_id,
                    trace_id=ev.trace_id,
                    action=ev.action,
                    would_action=ev.would_action,
                    status_code=ev.status_code,
                    effective_ip=ev.effective_ip,
                    path=ev.path,
                    sanitized_payload=cleaned,
                    injection_attempt_detected=detected,
                    detected_patterns=patterns,
                )
            )

        selected = _select_samples(sanitized_items, k)
        samples_sent += len(selected)

        evidence_lines = [
            f"sample={i + 1} status={s.status_code} action={s.action} payload={s.sanitized_payload}"
            for i, s in enumerate(selected)
        ]
        nonce = generate_nonce()
        wrapped, _ = wrap_untrusted_evidence(" ; ".join(evidence_lines), nonce=nonce)

        estimated_tokens_sampled += (
            _GROUP_SYSTEM_PROMPT_TOKENS
            + _estimate_tokens(wrapped)
            + _GROUP_OUTPUT_TOKENS
        )

        groups.append(
            SampleGroup(
                app_id=app_id,
                vector=vector,
                total_events=len(bucket_events),
                samples=selected,
                injection_attempt_detected=group_injection,
                detected_patterns=sorted(group_patterns),
                nonce=nonce,
                wrapped_evidence=wrapped,
            )
        )

    total_events = len(events)
    skipped = max(0, total_events - samples_sent)
    savings_pct = (
        round(max(0.0, (1.0 - (estimated_tokens_sampled / estimated_tokens_naive)) * 100.0), 2)
        if estimated_tokens_naive > 0
        else 0.0
    )

    return groups, SamplingMetrics(
        total_events=total_events,
        groups_count=len(groups),
        samples_sent_to_analyzer=samples_sent,
        events_skipped_by_sampling=skipped,
        estimated_tokens_naive=estimated_tokens_naive,
        estimated_tokens_sampled=estimated_tokens_sampled,
        estimated_cost_savings_pct=savings_pct,
    )


def enforce_policy(raw_output: Any, group: SampleGroup) -> IncidentAnalysis:
    """Validate and enforce safety guardrails on analyzer output (always auto_apply=False)."""
    override_reasons: list[str] = []
    parsed: dict[str, Any] | None = None
    if isinstance(raw_output, dict):
        parsed = raw_output
    elif isinstance(raw_output, str):
        try:
            candidate = json.loads(raw_output)
            if isinstance(candidate, dict):
                parsed = candidate
            else:
                override_reasons.append("non_object_json_output")
        except (ValueError, TypeError):
            override_reasons.append("invalid_json_output")
    else:
        override_reasons.append("unsupported_output_type")

    default_sev: SeverityLevel = "high" if group.vector in CRITICAL_VECTORS else "medium"
    default_pb: PlaybookAction = DEFAULT_PLAYBOOK_BY_VECTOR.get(group.vector, "require_human_review")

    if parsed is None:
        return IncidentAnalysis(
            app_id=group.app_id,
            vector=group.vector,
            severity=default_sev,
            recommended_playbook=default_pb,
            confidence=0.5,
            injection_attempt_detected=group.injection_attempt_detected,
            requires_hitl=True,
            policy_override=True,
            override_reason="; ".join(override_reasons) or "invalid_output",
            root_cause_hypothesis=(
                f"Guardrail fallback for ({group.app_id}, {group.vector}) after invalid output."
            )[:300],
            auto_apply=False,
        )

    raw_sev = str(parsed.get("severity", "")).strip().lower()
    if raw_sev not in ALLOWED_SEVERITIES:
        override_reasons.append(f"invalid_severity:{raw_sev or 'empty'}")
        severity: SeverityLevel = default_sev
    else:
        severity = raw_sev  # type: ignore[assignment]

    raw_pb = str(parsed.get("recommended_playbook", "")).strip().lower()
    if raw_pb not in ALLOWED_PLAYBOOKS:
        override_reasons.append(f"disallowed_playbook:{raw_pb or 'empty'}")
        playbook: PlaybookAction = default_pb
    else:
        playbook = raw_pb  # type: ignore[assignment]

    if group.vector in CRITICAL_VECTORS:
        if SEVERITY_RANK[severity] < SEVERITY_RANK["high"]:
            override_reasons.append(f"critical_vector_severity_downgrade:{severity}->high")
            severity = "high"
        if playbook == "none":
            override_reasons.append(f"critical_vector_playbook_downgrade:none->{default_pb}")
            playbook = default_pb

    try:
        confidence = max(0.0, min(1.0, float(parsed.get("confidence", 0.5))))
    except (ValueError, TypeError):
        override_reasons.append("invalid_confidence")
        confidence = 0.5

    hypothesis = redact_bearer(str(parsed.get("root_cause_hypothesis", "")).strip())
    if not hypothesis:
        hypothesis = f"Forensic review required for ({group.app_id}, {group.vector})."

    injection_detected = bool(
        group.injection_attempt_detected or parsed.get("injection_attempt_detected", False)
    )
    policy_override = bool(override_reasons)
    requires_hitl = True if (policy_override or injection_detected) else bool(
        parsed.get("requires_hitl", True)
    )

    return IncidentAnalysis(
        app_id=group.app_id,
        vector=group.vector,
        severity=severity,
        recommended_playbook=playbook,
        confidence=confidence,
        injection_attempt_detected=injection_detected,
        requires_hitl=requires_hitl,
        policy_override=policy_override,
        override_reason="; ".join(override_reasons) if override_reasons else None,
        root_cause_hypothesis=hypothesis[:300],
        auto_apply=False,
    )


class BaseAnalyzer(ABC):
    """Contract for cold-path analyzers."""

    name: str = "base"

    @abstractmethod
    def analyze(self, group: SampleGroup) -> Any:
        """Analyze one (app_id, vector) group."""


class DeterministicAnalyzer(BaseAnalyzer):
    """Reproducible local analyzer requiring zero API keys or network access."""

    name: str = "deterministic"

    def analyze(self, group: SampleGroup) -> dict[str, Any]:
        playbook = DEFAULT_PLAYBOOK_BY_VECTOR.get(group.vector, "require_human_review")
        severity: SeverityLevel = (
            "critical"
            if group.vector == "path_traversal"
            else ("high" if group.vector in CRITICAL_VECTORS or group.vector == "volumetric_burst" else "medium")
        )
        hypothesis = (
            f"Observed {group.total_events} event(s) for app='{group.app_id}' "
            f"on vector='{group.vector}'."
        )
        if group.injection_attempt_detected:
            hypothesis += " Prompt-injection attempt detected and quarantined."
        return {
            "app_id": group.app_id,
            "vector": group.vector,
            "severity": severity,
            "recommended_playbook": playbook,
            "confidence": 0.9,
            "injection_attempt_detected": group.injection_attempt_detected,
            "requires_hitl": True,
            "root_cause_hypothesis": hypothesis[:300],
        }


def ensure_consumer_group(client: Any, stream_key: str, group_name: str) -> None:
    """Create consumer group idempotently with MKSTREAM."""
    try:
        client.xgroup_create(name=stream_key, groupname=group_name, id="0", mkstream=True)
    except Exception as exc:
        if "BUSYGROUP" not in str(exc):
            raise


def read_batch(
    client: Any,
    stream_key: str,
    group_name: str,
    consumer_name: str,
    *,
    batch_max: int = 500,
    chunk_size: int = 100,
) -> tuple[list[str], list[SecurityEvent]]:
    """Read pending and new events from Redis Stream Consumer Group."""
    message_ids: list[str] = []
    events: list[SecurityEvent] = []
    seen_ids: set[str] = set()

    def _consume(entries: list[tuple[Any, dict[Any, Any]]]) -> int:
        added = 0
        for entry_id, fields in entries:
            eid = entry_id.decode("utf-8") if isinstance(entry_id, (bytes, bytearray)) else str(entry_id)
            if eid in seen_ids:
                continue
            seen_ids.add(eid)
            message_ids.append(eid)
            events.append(SecurityEvent.from_stream_entry(eid, fields))
            added += 1
        return added

    for stream_cursor in ("0", ">"):
        while len(events) < batch_max:
            count = min(chunk_size, batch_max - len(events))
            resp = client.xreadgroup(
                groupname=group_name,
                consumername=consumer_name,
                streams={stream_key: stream_cursor},
                count=count,
            )
            if not resp:
                break
            batch_added = 0
            last_entries_len = 0
            for _, entries in resp:
                if entries:
                    last_entries_len = len(entries)
                    batch_added += _consume(entries)
            if batch_added == 0 or (stream_cursor == ">" and last_entries_len < count):
                break

    return message_ids, events


def ack_messages(
    client: Any,
    stream_key: str,
    group_name: str,
    message_ids: list[str],
    chunk_size: int = 200,
) -> int:
    """Acknowledge processed stream entries after analysis."""
    if not message_ids:
        return 0
    acked = 0
    for i in range(0, len(message_ids), chunk_size):
        chunk = message_ids[i : i + chunk_size]
        acked += int(client.xack(stream_key, group_name, *chunk))
    return acked


def analyze_events(
    events: list[SecurityEvent],
    *,
    sample_per_group: int = 2,
    analyzer: BaseAnalyzer | None = None,
    run_id: str | None = None,
    consumer_group: str = "ais_guard_workers",
) -> MultiAppAnalysisReport:
    """Group events by (app_id, vector), sample frugally, sanitize, and analyze."""
    groups, metrics = group_and_sample(events, sample_per_group=sample_per_group)
    active_analyzer = analyzer or DeterministicAnalyzer()
    analyses = [enforce_policy(active_analyzer.analyze(group), group) for group in groups]
    apps_seen = sorted({group.app_id for group in groups})
    actual_run_id = run_id or datetime.now(timezone.utc).strftime("run_%Y%m%dT%H%M%SZ")
    return MultiAppAnalysisReport(
        run_id=actual_run_id,
        generated_at=datetime.now(timezone.utc).isoformat(),
        provider=active_analyzer.name,
        consumer_group=consumer_group,
        apps_seen=apps_seen,
        total_events=metrics.total_events,
        groups_count=metrics.groups_count,
        samples_sent_to_analyzer=metrics.samples_sent_to_analyzer,
        events_skipped_by_sampling=metrics.events_skipped_by_sampling,
        estimated_tokens_naive=metrics.estimated_tokens_naive,
        estimated_tokens_sampled=metrics.estimated_tokens_sampled,
        estimated_cost_savings_pct=metrics.estimated_cost_savings_pct,
        injection_attempt_detected=any(a.injection_attempt_detected for a in analyses),
        hitl_required=True,
        auto_apply=False,
        analyses=analyses,
    )


class AISGuardWorker:
    """Single-process multi-app cold-path forensic worker."""

    def __init__(
        self,
        config: AISGuardConfig | None = None,
        analyzer: BaseAnalyzer | None = None,
        redis_client: Any | None = None,
    ) -> None:
        self.config = config if config is not None else AISGuardConfig.from_env()
        self.analyzer = analyzer or DeterministicAnalyzer()
        self._redis = redis_client

    def _get_redis(self) -> Any:
        if self._redis is None:
            import redis

            self._redis = redis.from_url(
                self.config.redis_url,
                decode_responses=True,
                socket_connect_timeout=max(1.0, self.config.redis_timeout_s),
                socket_timeout=max(2.0, self.config.redis_timeout_s),
            )
        return self._redis

    def run_once(
        self,
        *,
        run_id: str | None = None,
        report_path: str | Path | None = None,
    ) -> tuple[MultiAppAnalysisReport, int]:
        """Read one batch from ais:events, analyze by (app_id, vector), and XACK."""
        client = self._get_redis()
        ensure_consumer_group(client, self.config.events_stream_key, self.config.consumer_group)
        message_ids, events = read_batch(
            client,
            self.config.events_stream_key,
            self.config.consumer_group,
            self.config.consumer_name,
            batch_max=self.config.batch_max,
        )
        report = analyze_events(
            events,
            sample_per_group=self.config.sample_per_group,
            analyzer=self.analyzer,
            run_id=run_id,
            consumer_group=self.config.consumer_group,
        )
        if report_path is not None:
            out = Path(report_path)
            out.parent.mkdir(parents=True, exist_ok=True)
            payload = redact_bearer(json.dumps(report.model_dump(), indent=2, ensure_ascii=False))
            out.write_text(payload + "\n", encoding="utf-8", newline="\n")

        acked = ack_messages(client, self.config.events_stream_key, self.config.consumer_group, message_ids)
        return report, acked
