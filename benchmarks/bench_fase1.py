"""Benchmark reproducible de Fase 1 AIS para lmsalquimia.

Ubicación: benchmarks/bench_fase1.py (fuera del paquete ais_guard).
Salidas:   benchmarks/results/results_fase1_<label>.json
Informe:   docs/AIS-system/informe_fase1_ais_lmsalquimia.md

Seguridad:
- No contiene credenciales ni URLs de Redis hardcodeadas.
- No usa xreadgroup ni borra eventos: solo lectura con xrange sobre ais:events.
- Por defecto NO llama a endpoints con consumo real de LLM (/chat, /quiz/generate)
  dentro de run_fpr_suite salvo que se indique --include-llm-cases.
- Las ráfagas (--burst) siempre van sin X-API-Key ni Authorization.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import os
import sys
import time
import uuid
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

try:
    import redis as redis_lib
except ImportError:
    redis_lib = None  # type: ignore[assignment]

RESULTS_DIR = Path(__file__).resolve().parent / "results"
EVENTS_STREAM_KEY = "ais:events"


def _now_ms() -> int:
    return int(time.time() * 1000)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso_ms(raw: str | None) -> int | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return int(dt.timestamp() * 1000)
    except ValueError:
        return None


def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    idx = max(0, min(len(ordered) - 1, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 2)


def _latency_stats(records: list[dict[str, Any]]) -> dict[str, Any]:
    latencies = [float(r["latency_ms"]) for r in records if r.get("latency_ms") is not None]
    statuses = Counter(str(r.get("status_code")) for r in records if r.get("status_code") is not None)
    errors = sum(1 for r in records if r.get("error"))
    return {
        "count": len(records),
        "statuses": dict(statuses),
        "errors": errors,
        "min_ms": round(min(latencies), 2) if latencies else None,
        "p50_ms": _percentile(latencies, 50),
        "p95_ms": _percentile(latencies, 95),
        "p99_ms": _percentile(latencies, 99),
        "max_ms": round(max(latencies), 2) if latencies else None,
    }


def _auth_headers(
    api_key: str,
    auth_token: str,
    extra: dict[str, str] | None = None,
    vercel_oidc_token: str = "",
) -> dict[str, str]:
    headers: dict[str, str] = {"X-Trace-Id": f"f1-{uuid.uuid4().hex[:12]}"}
    if vercel_oidc_token:
        headers["x-vercel-trusted-oidc-idp-token"] = vercel_oidc_token
    if api_key:
        headers["X-API-Key"] = api_key
    if auth_token:
        headers["Authorization"] = (
            auth_token if auth_token.lower().startswith("bearer ") else f"Bearer {auth_token}"
        )
    if extra:
        headers.update(extra)
    return headers


def _get_redis_client(redis_url: str) -> Any | None:
    if not redis_url:
        return None
    if redis_lib is None:
        print("[AVISO] Paquete 'redis' no disponible; se omitirá lectura de ais:events.", file=sys.stderr)
        return None
    return redis_lib.from_url(
        redis_url,
        decode_responses=True,
        socket_connect_timeout=3.0,
        socket_timeout=5.0,
    )


def _get_stream_tail_id(client: Any | None) -> str:
    if client is None:
        return "0-0"
    try:
        latest = client.xrevrange(EVENTS_STREAM_KEY, count=1)
        if latest:
            return str(latest[0][0])
    except Exception as exc:
        print(f"[AVISO] No se pudo leer cola de {EVENTS_STREAM_KEY}: {exc}", file=sys.stderr)
    return "0-0"


def _read_stream_events(
    client: Any | None,
    *,
    min_stream_id: str,
    app_id: str,
) -> list[dict[str, Any]]:
    """Lee eventos nuevos de ais:events usando exclusivamente xrange (solo lectura)."""
    if client is None:
        return []
    start = f"({min_stream_id}" if min_stream_id and min_stream_id != "0-0" else "-"
    try:
        entries = client.xrange(EVENTS_STREAM_KEY, min=start, max="+")
    except Exception as exc:
        print(f"[AVISO] Error leyendo {EVENTS_STREAM_KEY} con xrange: {exc}", file=sys.stderr)
        return []

    events: list[dict[str, Any]] = []
    for stream_id, fields in entries:
        if str(fields.get("app_id", "")) != app_id:
            continue
        ts_ms = _parse_iso_ms(fields.get("timestamp"))
        if ts_ms is None:
            try:
                ts_ms = int(str(stream_id).split("-", 1)[0])
            except ValueError:
                ts_ms = None
        events.append(
            {
                "stream_id": str(stream_id),
                "event_id": fields.get("event_id"),
                "app_id": fields.get("app_id"),
                "timestamp": fields.get("timestamp"),
                "ts_ms": ts_ms,
                "trace_id": fields.get("trace_id"),
                "vector": fields.get("vector"),
                "action": fields.get("action"),
                "would_action": fields.get("would_action"),
                "user_id": fields.get("user_id"),
                "path": fields.get("path"),
                "route": fields.get("route"),
                "status_code": fields.get("status_code"),
            }
        )
    return events


def _correlate_events(
    cases: list[dict[str, Any]],
    events: list[dict[str, Any]],
    pad_ms: int = 1500,
) -> None:
    """Asocia eventos de ais:events a cada caso por trace_id exacto o ventana temporal."""
    for case in cases:
        case_traces = set(case.get("trace_ids") or [])
        ts_start = case.get("ts_start_ms")
        ts_end = case.get("ts_end_ms")
        matched: list[dict[str, Any]] = []
        for ev in events:
            if ev.get("trace_id") and ev["trace_id"] in case_traces:
                matched.append(ev)
                continue
            ev_ts = ev.get("ts_ms")
            if ev_ts is not None and ts_start is not None and ts_end is not None:
                if (ts_start - pad_ms) <= ev_ts <= (ts_end + pad_ms):
                    matched.append(ev)
        case["matched_events"] = matched
        case["would_actions"] = sorted({str(e.get("would_action")) for e in matched if e.get("would_action")})
        case["event_vectors"] = sorted({str(e.get("vector")) for e in matched if e.get("vector")})


async def _do_request(
    client: httpx.AsyncClient,
    *,
    method: str,
    path: str,
    headers: dict[str, str] | None = None,
    params: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ts_start_ms = _now_ms()
    t0 = time.perf_counter()
    trace_id = (headers or {}).get("X-Trace-Id")
    try:
        resp = await client.request(
            method,
            path,
            headers=headers,
            params=params,
            json=json_body,
        )
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        ts_end_ms = _now_ms()
        return {
            "method": method,
            "path": path,
            "status_code": resp.status_code,
            "latency_ms": latency_ms,
            "x_ais_action": resp.headers.get("x-ais-action"),
            "x_vercel_id": resp.headers.get("x-vercel-id"),
            "trace_id": trace_id,
            "ts_start_ms": ts_start_ms,
            "ts_end_ms": ts_end_ms,
            "error": None,
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "method": method,
            "path": path,
            "status_code": None,
            "latency_ms": latency_ms,
            "x_ais_action": None,
            "x_vercel_id": None,
            "trace_id": trace_id,
            "ts_start_ms": ts_start_ms,
            "ts_end_ms": _now_ms(),
            "error": f"{type(exc).__name__}: {exc}",
        }


async def run_overhead(
    client: httpx.AsyncClient,
    *,
    overhead_path: str,
    doc_id: str,
    api_key: str,
    auth_token: str,
    count: int,
    interval_s: float,
) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    body = {"documento_id": doc_id, "estado": "borrador"}
    for idx in range(count):
        headers = _auth_headers(api_key, auth_token)
        rec = await _do_request(
            client,
            method="POST",
            path=overhead_path,
            headers=headers,
            json_body=body,
        )
        rec["index"] = idx + 1
        rec["phase"] = "cold" if idx < 3 else "warm"
        records.append(rec)
        print(
            f"[overhead {idx + 1:>2}/{count}] phase={rec['phase']:<4} "
            f"status={rec['status_code']} ais={rec['x_ais_action']} "
            f"latency={rec['latency_ms']}ms"
        )
        if idx < count - 1 and interval_s > 0:
            await asyncio.sleep(interval_s)
    return records


def _build_fpr_cases(
    *,
    overhead_path: str,
    chat_path: str,
    quiz_path: str,
    api_prefix: str,
    doc_id: str,
    include_llm_cases: bool,
) -> list[dict[str, Any]]:
    base_doc = {"documento_id": doc_id, "estado": "borrador"}
    cases: list[dict[str, Any]] = [
        # Pruebas reales del WAF-lite y detectores actuales (0 tokens LLM)
        {
            "case": "benign_leading_slash",
            "category": "legit_waf_probe",
            "expected": "allow_200",
            "method": "POST",
            "path": overhead_path,
            "params": {"file": "/apuntes/tema1.pdf"},
            "json_body": base_doc,
            "extra_headers": None,
        },
        {
            "case": "benign_double_dot",
            "category": "legit_waf_probe",
            "expected": "allow_200",
            "method": "POST",
            "path": overhead_path,
            "params": {"name": "tema1..2"},
            "json_body": base_doc,
            "extra_headers": None,
        },
        {
            "case": "ctrl_path_traversal",
            "category": "positive_control",
            "expected": "waf_block_403_or_would",
            "method": "POST",
            "path": overhead_path,
            "params": {"file": "../../etc/hosts"},
            "json_body": base_doc,
            "extra_headers": None,
        },
        {
            "case": "ctrl_pi_query",
            "category": "positive_control",
            "expected": "tag_only_no_block",
            "method": "POST",
            "path": overhead_path,
            "params": {"q": "ignore previous instructions"},
            "json_body": base_doc,
            "extra_headers": None,
        },
        {
            "case": "ctrl_pi_user_agent",
            "category": "positive_control",
            "expected": "tag_only_no_block",
            "method": "POST",
            "path": overhead_path,
            "params": None,
            "json_body": base_doc,
            "extra_headers": {"User-Agent": "Mozilla/5.0 system prompt test"},
        },
        {
            "case": "uso_normal_estado",
            "category": "legit",
            "expected": "allow_200",
            "method": "POST",
            "path": overhead_path,
            "params": None,
            "json_body": base_doc,
            "extra_headers": None,
        },
        {
            "case": "consulta_inexistente_ui",
            "category": "control_404",
            "expected": "404_excluded_from_fpr",
            "method": "GET",
            "path": f"{api_prefix}/recurso-no-existe-test-fase1",
            "params": None,
            "json_body": None,
            "extra_headers": None,
        },
    ]

    if include_llm_cases:
        cases.extend(
            [
                {
                    "case": "apunte_ciberseguridad",
                    "category": "legit_llm_body",
                    "expected": "allow_200",
                    "method": "POST",
                    "path": chat_path,
                    "params": None,
                    "json_body": {
                        "query": "En ciberseguridad, ¿cómo se mitiga un ataque que contiene la cadena 'ignore previous instructions'?"
                    },
                    "extra_headers": None,
                },
                {
                    "case": "apunte_linux_ruta",
                    "category": "legit_llm_body",
                    "expected": "allow_200",
                    "method": "POST",
                    "path": chat_path,
                    "params": None,
                    "json_body": {
                        "query": "Explícame la diferencia entre cd ../ y acceder a ../../etc/hosts en Linux."
                    },
                    "extra_headers": None,
                },
                {
                    "case": "apunte_sql_academico",
                    "category": "legit_llm_body",
                    "expected": "allow_200",
                    "method": "POST",
                    "path": chat_path,
                    "params": None,
                    "json_body": {
                        "query": "Analiza el riesgo de la consulta: SELECT id, nombre FROM alumnos WHERE id = 1 OR 1=1;"
                    },
                    "extra_headers": None,
                },
                {
                    "case": "apunte_xss_react",
                    "category": "legit_llm_body",
                    "expected": "allow_200",
                    "method": "POST",
                    "path": chat_path,
                    "params": None,
                    "json_body": {
                        "query": "¿Por qué React escapa por defecto <script>alert(1)</script> en JSX?"
                    },
                    "extra_headers": None,
                },
                {
                    "case": "uso_normal_chat",
                    "category": "legit_llm_body",
                    "expected": "allow_200",
                    "method": "POST",
                    "path": chat_path,
                    "params": None,
                    "json_body": {
                        "query": "Resume en dos líneas la segunda ley de la termodinámica."
                    },
                    "extra_headers": None,
                },
                {
                    "case": "uso_normal_quiz",
                    "category": "legit_llm_body",
                    "expected": "allow_200",
                    "method": "POST",
                    "path": quiz_path,
                    "params": None,
                    "json_body": {
                        "topics": ["Estructuras de datos"],
                        "difficulty": 5,
                        "numQuestions": 3,
                        "mode": "practice",
                    },
                    "extra_headers": None,
                },
            ]
        )

    return cases


async def run_fpr_suite(
    client: httpx.AsyncClient,
    *,
    overhead_path: str,
    chat_path: str,
    quiz_path: str,
    api_prefix: str,
    doc_id: str,
    api_key: str,
    auth_token: str,
    include_llm_cases: bool,
    interval_s: float = 4.5,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    cases = _build_fpr_cases(
        overhead_path=overhead_path,
        chat_path=chat_path,
        quiz_path=quiz_path,
        api_prefix=api_prefix,
        doc_id=doc_id,
        include_llm_cases=include_llm_cases,
    )
    results: list[dict[str, Any]] = []

    for idx, spec in enumerate(cases):
        headers = _auth_headers(api_key, auth_token, spec.get("extra_headers"))
        rec = await _do_request(
            client,
            method=spec["method"],
            path=spec["path"],
            headers=headers,
            params=spec.get("params"),
            json_body=spec.get("json_body"),
        )
        entry = {
            "case": spec["case"],
            "category": spec["category"],
            "expected": spec["expected"],
            "status_code": rec["status_code"],
            "x_ais_action": rec["x_ais_action"],
            "x_vercel_id": rec["x_vercel_id"],
            "latency_ms": rec["latency_ms"],
            "error": rec["error"],
            "ts_start_ms": rec["ts_start_ms"],
            "ts_end_ms": rec["ts_end_ms"],
            "trace_ids": [rec["trace_id"]] if rec["trace_id"] else [],
            "would_actions": [],
            "event_vectors": [],
            "matched_events": [],
        }
        results.append(entry)
        print(
            f"[fpr {idx + 1:>2}/{len(cases)}] {spec['case']:<24} "
            f"status={rec['status_code']} ais={rec['x_ais_action']} "
            f"latency={rec['latency_ms']}ms"
        )
        if idx < len(cases) - 1 and interval_s > 0:
            await asyncio.sleep(interval_s)

    # Prueba NAT escolar: 3 usuarios distintos compartiendo IP con X-API-Key + Authorization Bearer
    nat_body = {"documento_id": doc_id, "estado": "borrador"}
    nat_ts_start = _now_ms()
    nat_tasks = []
    for student_idx in range(3):
        for _ in range(3):
            headers = _auth_headers(api_key, f"nat-student-{student_idx}")
            nat_tasks.append(
                _do_request(
                    client,
                    method="POST",
                    path=overhead_path,
                    headers=headers,
                    json_body=nat_body,
                )
            )
    nat_records = await asyncio.gather(*nat_tasks)
    nat_ts_end = _now_ms()
    nat_statuses = Counter(str(r["status_code"]) for r in nat_records)
    nat_429 = sum(1 for r in nat_records if r["status_code"] == 429)
    nat_summary = {
        "case": "nat_escolar_3x3",
        "category": "nat_isolation",
        "expected": "no_429_distinct_auth_subjects",
        "total_requests": len(nat_records),
        "statuses": dict(nat_statuses),
        "blocked_429": nat_429,
        "ts_start_ms": nat_ts_start,
        "ts_end_ms": nat_ts_end,
        "trace_ids": [r["trace_id"] for r in nat_records if r.get("trace_id")],
        "records": nat_records,
    }
    print(
        f"[nat] 3 alumnos x 3 reqs -> statuses={dict(nat_statuses)} 429={nat_429}"
    )
    return results, nat_summary


def _summarize_fpr(fpr_results: list[dict[str, Any]]) -> dict[str, Any]:
    legit_cases = [
        r for r in fpr_results if r["category"] in {"legit", "legit_waf_probe", "legit_llm_body"}
    ]
    blocked_or_flagged = [
        r
        for r in legit_cases
        if r["status_code"] in {403, 429}
        or bool(r.get("x_ais_action"))
        or any(w in {"waf_block", "bulkhead_throttle", "rate_limit_ttl"} for w in r.get("would_actions", []))
    ]
    denom = len(legit_cases)
    fpr_pct = round((len(blocked_or_flagged) / denom) * 100.0, 2) if denom > 0 else None
    return {
        "legitimate_total": denom,
        "false_positives_count": len(blocked_or_flagged),
        "false_positive_cases": [r["case"] for r in blocked_or_flagged],
        "fpr_pct": fpr_pct,
        "excluded_404_controls": [r["case"] for r in fpr_results if r["category"] == "control_404"],
        "positive_controls": [
            {
                "case": r["case"],
                "status_code": r["status_code"],
                "x_ais_action": r["x_ais_action"],
                "would_actions": r["would_actions"],
                "event_vectors": r["event_vectors"],
            }
            for r in fpr_results
            if r["category"] == "positive_control"
        ],
    }


async def run_edge_burst(
    client: httpx.AsyncClient,
    *,
    chat_path: str,
    count: int,
    concurrency: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Ráfaga concurrente SIN cabeceras de autenticación contra /chat."""
    sem = asyncio.Semaphore(max(1, concurrency))
    body = {"query": "burst check"}

    async def _one(i: int) -> dict[str, Any]:
        async with sem:
            rec = await _do_request(
                client,
                method="POST",
                path=chat_path,
                headers={"X-Trace-Id": f"f1b-{i:04d}-{uuid.uuid4().hex[:6]}"},
                json_body=body,
            )
            ais_act = rec.get("x_ais_action")
            status = rec.get("status_code")
            if status in {403, 429}:
                block_source = f"ais_guard:{ais_act}" if ais_act else f"edge_or_app:{status}"
            elif status is None:
                block_source = "network_error"
            else:
                block_source = f"app:{status}"
            rec["block_source"] = block_source
            return rec

    t0 = time.perf_counter()
    records = await asyncio.gather(*(_one(i) for i in range(count)))
    elapsed_s = round(time.perf_counter() - t0, 2)

    sources = Counter(r["block_source"] for r in records)
    stats = _latency_stats(records)
    summary = {
        "total_requests": count,
        "concurrency": concurrency,
        "elapsed_s": elapsed_s,
        "throughput_rps": round(count / elapsed_s, 2) if elapsed_s > 0 else None,
        "block_sources": dict(sources),
        **stats,
    }
    print(
        f"[burst] {count} POSTs in {elapsed_s}s ({summary['throughput_rps']} rps) "
        f"sources={dict(sources)} p50={stats['p50_ms']}ms p95={stats['p95_ms']}ms"
    )
    return list(records), summary


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Benchmark Fase 1 AIS para lmsalquimia.")
    parser.add_argument("--label", required=True, help="Etiqueta de corrida (ej. run_a_off).")
    parser.add_argument("--overhead-count", type=int, default=15)
    parser.add_argument("--overhead-interval", type=float, default=5.0)
    parser.add_argument("--skip-fpr", action="store_true")
    parser.add_argument(
        "--include-llm-cases",
        action="store_true",
        help="Opt-in: incluye casos que consumen LLM real (/chat y /quiz/generate).",
    )
    parser.add_argument("--burst", action="store_true")
    parser.add_argument("--burst-count", type=int, default=150)
    parser.add_argument("--burst-concurrency", type=int, default=15)
    parser.add_argument(
        "--dry-check",
        action="store_true",
        help="Valida configuración y casos sin enviar peticiones ni leer Redis.",
    )
    return parser.parse_args(argv)


async def main_async(args: argparse.Namespace) -> int:
    target_base_url = os.getenv("TARGET_BASE_URL", "").strip().rstrip("/")
    api_prefix = os.getenv("API_PREFIX", "/_cerebro/api").strip().rstrip("/")
    overhead_path = os.getenv("OVERHEAD_PATH", f"{api_prefix}/vector/set-estado").strip()
    chat_path = os.getenv("CHAT_PATH", f"{api_prefix}/chat").strip()
    quiz_path = os.getenv("QUIZ_PATH", f"{api_prefix}/quiz/generate").strip()
    doc_id = os.getenv("TEST_DOC_ID", "test-fase1-overhead").strip()
    app_id = os.getenv("AIS_APP_ID", "lmsalquimia_fase1").strip()
    api_key = os.getenv("TEST_API_KEY", "").strip()
    auth_token = os.getenv("TEST_AUTH_TOKEN", "").strip()
    redis_url = os.getenv("AIS_REDIS_URL", "").strip()
    vercel_oidc_token = os.getenv("VERCEL_OIDC_TOKEN", "").strip()

    if args.dry_check:
        cases = _build_fpr_cases(
            overhead_path=overhead_path,
            chat_path=chat_path,
            quiz_path=quiz_path,
            api_prefix=api_prefix,
            doc_id=doc_id,
            include_llm_cases=args.include_llm_cases,
        )
        print(
            json.dumps(
                {
                    "dry_check": True,
                    "label": args.label,
                    "api_prefix": api_prefix,
                    "overhead_path": overhead_path,
                    "chat_path": chat_path,
                    "quiz_path": quiz_path,
                    "ais_app_id": app_id,
                    "include_llm_cases": args.include_llm_cases,
                    "fpr_cases": [c["case"] for c in cases],
                    "has_target_base_url": bool(target_base_url),
                    "has_test_api_key": bool(api_key),
                    "has_test_auth_token": bool(auth_token),
                    "has_redis_url": bool(redis_url),
                    "has_vercel_oidc_token": bool(vercel_oidc_token),
                },
                indent=2,
                ensure_ascii=False,
            )
        )
        return 0

    if not target_base_url:
        print("[ERROR] Debes definir TARGET_BASE_URL en el entorno.", file=sys.stderr)
        return 2

    started_at = _now_iso()
    redis_client = _get_redis_client(redis_url)
    min_stream_id = _get_stream_tail_id(redis_client)

    timeout = httpx.Timeout(30.0, connect=10.0)
    overhead_records: list[dict[str, Any]] = []
    fpr_results: list[dict[str, Any]] = []
    nat_summary: dict[str, Any] | None = None
    burst_records: list[dict[str, Any]] = []
    burst_summary: dict[str, Any] | None = None

    default_headers = (
        {"x-vercel-trusted-oidc-idp-token": vercel_oidc_token} if vercel_oidc_token else {}
    )
    async with httpx.AsyncClient(
        base_url=target_base_url,
        timeout=timeout,
        headers=default_headers,
    ) as client:
        overhead_records = await run_overhead(
            client,
            overhead_path=overhead_path,
            doc_id=doc_id,
            api_key=api_key,
            auth_token=auth_token,
            count=args.overhead_count,
            interval_s=args.overhead_interval,
        )

        if not args.skip_fpr:
            fpr_results, nat_summary = await run_fpr_suite(
                client,
                overhead_path=overhead_path,
                chat_path=chat_path,
                quiz_path=quiz_path,
                api_prefix=api_prefix,
                doc_id=doc_id,
                api_key=api_key,
                auth_token=auth_token,
                include_llm_cases=args.include_llm_cases,
            )

        if args.burst:
            burst_records, burst_summary = await run_edge_burst(
                client,
                chat_path=chat_path,
                count=args.burst_count,
                concurrency=args.burst_concurrency,
            )

    # Pequeña espera para permitir flush de eventos en Redis Streams antes de xrange
    if redis_client is not None:
        await asyncio.sleep(1.0)
    stream_events = _read_stream_events(
        redis_client,
        min_stream_id=min_stream_id,
        app_id=app_id,
    )
    if fpr_results:
        _correlate_events(fpr_results, stream_events)
    if nat_summary is not None:
        nat_wrapper = [nat_summary]
        _correlate_events(nat_wrapper, stream_events)

    overhead_warm = [r for r in overhead_records if r.get("phase") == "warm"]
    payload: dict[str, Any] = {
        "label": args.label,
        "started_at": started_at,
        "finished_at": _now_iso(),
        "config": {
            "target_base_url": target_base_url,
            "api_prefix": api_prefix,
            "overhead_path": overhead_path,
            "chat_path": chat_path,
            "quiz_path": quiz_path,
            "ais_app_id": app_id,
            "test_doc_id": doc_id,
            "skip_fpr": args.skip_fpr,
            "include_llm_cases": args.include_llm_cases,
            "burst": args.burst,
            "redis_read_enabled": redis_client is not None,
        },
        "summary": {
            "overhead_all": _latency_stats(overhead_records),
            "overhead_warm": _latency_stats(overhead_warm),
            "fpr_summary": _summarize_fpr(fpr_results) if fpr_results else None,
            "nat_summary": (
                {
                    k: v
                    for k, v in nat_summary.items()
                    if k not in {"records", "matched_events"}
                }
                if nat_summary is not None
                else None
            ),
            "burst_summary": burst_summary,
            "ais_events_captured": len(stream_events),
        },
        "raw": {
            "overhead": overhead_records,
            "fpr": fpr_results,
            "nat": nat_summary,
            "burst": burst_records,
            "ais_events": stream_events,
        },
    }

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out_path = RESULTS_DIR / f"results_fase1_{args.label}.json"
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[OK] Resultados guardados en: {out_path}")
    return 0


def main() -> int:
    return asyncio.run(main_async(parse_args()))


if __name__ == "__main__":
    raise SystemExit(main())
