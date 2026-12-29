"""Benchmark reproducible de Fase 3 AIS para lmsalquimia.

Ubicación: benchmarks/bench_fase3.py (fuera de ais_guard y cerebro-py).
Salidas:   benchmarks/results/results_fase3_<label>.json

Seguridad:
- No contiene credenciales, X-API-Key ni URLs de Redis hardcodeadas.
- Nunca persiste secretos, tokens ni AIS_REDIS_URL en los JSON de resultados.
- Solo lee ais:events con xrange filtrando por app_id == AIS_APP_ID.
- 0 tokens LLM: las pruebas autenticadas usan /vector/set-estado y /recurso-no-existe-test-fase3.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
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
TRACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
ALL_SUITES = (
    "trace_correlation",
    "bff_negative",
    "kill_switch_trace",
    "concurrent_enum_and_burst",
)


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


def _headers(
    *,
    api_key: str = "",
    auth_token: str = "",
    extra: dict[str, str] | None = None,
) -> dict[str, str]:
    headers: dict[str, str] = {"Content-Type": "application/json"}
    if api_key:
        headers["X-API-Key"] = api_key
    if auth_token:
        headers["Authorization"] = f"Bearer {auth_token}"
    if extra:
        headers.update(extra)
    return headers


def _build_redis_client(redis_url: str) -> Any:
    if not redis_url:
        return None
    if redis_lib is None:
        raise RuntimeError("El paquete 'redis' no está instalado en este Python.")
    return redis_lib.from_url(redis_url, decode_responses=True, socket_timeout=5.0)


def _fetch_events(
    rclient: Any,
    *,
    app_id: str,
    since_ms: int,
    until_ms: int | None = None,
    count: int = 1000,
) -> list[dict[str, Any]]:
    if rclient is None:
        return []
    start_id = f"{max(0, since_ms - 5000)}-0"
    end_id = f"{until_ms + 5000}-9999" if until_ms is not None else "+"
    raw_entries = rclient.xrange(EVENTS_STREAM_KEY, min=start_id, max=end_id, count=count)
    matched: list[dict[str, Any]] = []
    for entry_id, fields in raw_entries:
        if fields.get("app_id") != app_id:
            continue
        ts_ms = _parse_iso_ms(fields.get("timestamp"))
        if ts_ms is not None and ts_ms < since_ms - 2000:
            continue
        if until_ms is not None and ts_ms is not None and ts_ms > until_ms + 5000:
            continue
        matched.append({"stream_id": entry_id, **fields})
    return matched


async def _send_req(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    t0 = time.perf_counter()
    try:
        res = await client.request(method, url, headers=headers, json=json_body)
        return {
            "status_code": res.status_code,
            "latency_ms": round((time.perf_counter() - t0) * 1000, 2),
            "x_trace_id": res.headers.get("x-trace-id"),
            "x_ais_action": res.headers.get("x-ais-action"),
            "x_vercel_id": res.headers.get("x-vercel-id"),
            "retry_after": res.headers.get("retry-after"),
            "error": None,
        }
    except Exception as exc:
        return {
            "status_code": None,
            "latency_ms": round((time.perf_counter() - t0) * 1000, 2),
            "x_trace_id": None,
            "x_ais_action": None,
            "x_vercel_id": None,
            "retry_after": None,
            "error": type(exc).__name__,
        }


async def run_trace_correlation(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    api_prefix: str,
    api_key: str,
    doc_id: str,
    rclient: Any,
    app_id: str,
    expected_deploy_sha: str,
) -> dict[str, Any]:
    url = f"{base_url}{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    started_ms = _now_ms()
    cases: list[dict[str, Any]] = []

    # 1. Valid custom X-Trace-Id
    t_custom = f"f3_trace_{uuid.uuid4().hex[:12]}"
    r1 = await _send_req(
        client,
        "POST",
        url,
        headers=_headers(api_key=api_key, auth_token="f3-trace", extra={"X-Trace-Id": t_custom}),
        json_body=body,
    )
    cases.append(
        {
            "case": "valid_custom_x_trace_id",
            "sent_trace_id": t_custom,
            "exact_match": r1["x_trace_id"] == t_custom,
            **r1,
        }
    )
    await asyncio.sleep(4.5)

    # 2. Fallback to X-Correlation-Id
    t_corr = f"f3_corr_{uuid.uuid4().hex[:12]}"
    r2 = await _send_req(
        client,
        "POST",
        url,
        headers=_headers(api_key=api_key, auth_token="f3-trace", extra={"X-Correlation-Id": t_corr}),
        json_body=body,
    )
    cases.append(
        {
            "case": "fallback_x_correlation_id",
            "sent_correlation_id": t_corr,
            "exact_match": r2["x_trace_id"] == t_corr,
            **r2,
        }
    )
    await asyncio.sleep(4.5)

    # 3. Malicious >64 chars X-Trace-Id
    t_long = "f3_" + ("x" * 70)
    r3 = await _send_req(
        client,
        "POST",
        url,
        headers=_headers(api_key=api_key, auth_token="f3-trace", extra={"X-Trace-Id": t_long}),
        json_body=body,
    )
    cases.append(
        {
            "case": "oversized_x_trace_id_regenerated",
            "sent_len": len(t_long),
            "regenerated_valid": bool(
                r3["x_trace_id"] and r3["x_trace_id"] != t_long and TRACE_ID_RE.match(r3["x_trace_id"])
            ),
            **r3,
        }
    )
    await asyncio.sleep(4.5)

    # 4. Invalid characters in X-Trace-Id (space / semicolon)
    t_bad = "f3 bad;drop"
    r4 = await _send_req(
        client,
        "POST",
        url,
        headers=_headers(api_key=api_key, auth_token="f3-trace", extra={"X-Trace-Id": t_bad}),
        json_body=body,
    )
    cases.append(
        {
            "case": "invalid_chars_x_trace_id_regenerated",
            "sent_trace_id": t_bad,
            "regenerated_valid": bool(
                r4["x_trace_id"] and r4["x_trace_id"] != t_bad and TRACE_ID_RE.match(r4["x_trace_id"])
            ),
            **r4,
        }
    )
    await asyncio.sleep(4.5)

    # 5. WAF 403 via ?file= + secret redaction check in untrusted_payload
    t_waf = f"f3_waf_{uuid.uuid4().hex[:12]}"
    waf_url = f"{url}?file=../../etc/hosts&api_key=demo_api_key_f3&token=demo_token_f3"
    r5 = await _send_req(
        client,
        "POST",
        waf_url,
        headers=_headers(api_key=api_key, auth_token="f3-trace", extra={"X-Trace-Id": t_waf}),
        json_body=body,
    )
    await asyncio.sleep(1.5)
    ended_ms = _now_ms()

    events = _fetch_events(rclient, app_id=app_id, since_ms=started_ms, until_ms=ended_ms)
    waf_events = [e for e in events if e.get("trace_id") == t_waf and e.get("vector") == "path_traversal"]
    waf_event = waf_events[-1] if waf_events else None

    event_checks: dict[str, Any] = {"event_found": waf_event is not None}
    if waf_event:
        payload_text = str(waf_event.get("untrusted_payload") or "")
        edge_id = str(waf_event.get("edge_request_id") or "")
        eff_ip = str(waf_event.get("effective_ip") or "")
        dep_sha = str(waf_event.get("deploy_sha") or "")
        event_checks.update(
            {
                "trace_id_exact": waf_event.get("trace_id") == t_waf,
                "edge_request_id_present": bool(edge_id),
                "edge_request_id_sample": edge_id[:64],
                "deploy_sha_observed": dep_sha,
                "deploy_sha_matches": (dep_sha == expected_deploy_sha) if expected_deploy_sha else None,
                "ip_is_hashed": eff_ip.startswith("ip:"),
                "api_key_redacted": "demo_api_key_f3" not in payload_text,
                "token_redacted": "demo_token_f3" not in payload_text,
            }
        )

    cases.append(
        {
            "case": "waf_403_trace_and_redaction",
            "sent_trace_id": t_waf,
            "exact_match": r5["x_trace_id"] == t_waf,
            "event_checks": event_checks,
            **r5,
        }
    )

    return {"cases": cases, "total_events_in_window": len(events)}


async def run_bff_negative(
    client: httpx.AsyncClient,
    *,
    bff_base_url: str,
) -> dict[str, Any]:
    t_bff = f"f3_bff_{uuid.uuid4().hex[:12]}"
    r_cerebro = await _send_req(
        client,
        "POST",
        f"{bff_base_url}/api/cerebro",
        headers={"Content-Type": "application/json", "X-Trace-Id": t_bff},
        json_body={"query": "test", "userId": "user-b-forged"},
    )
    r_storage = await _send_req(
        client,
        "GET",
        f"{bff_base_url}/api/storage/view?key=a,b(c)",
        headers={"X-Trace-Id": t_bff},
    )
    return {
        "note": (
            "Pruebas horizontales autenticadas user_A vs user_B cubiertas en Vitest "
            "(src/__tests__/ais_fase3_bff_isolation.test.ts) para mantener 0 tokens LLM y "
            "no usar sesiones reales."
        ),
        "cases": [
            {
                "case": "cerebro_unauthenticated_forged_userid",
                "sent_trace_id": t_bff,
                "status_ok": r_cerebro["status_code"] in (401, 403),
                **r_cerebro,
            },
            {
                "case": "storage_view_invalid_filter_chars_unauth",
                "sent_trace_id": t_bff,
                "status_ok": r_storage["status_code"] in (400, 401, 403),
                **r_storage,
            },
        ],
    }


async def run_kill_switch_trace(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    api_prefix: str,
    api_key: str,
    doc_id: str,
    rclient: Any,
    app_id: str,
    expected_deploy_sha: str,
) -> dict[str, Any]:
    if rclient is None:
        return {"skipped": True, "reason": "AIS_REDIS_URL not configured"}

    ks_key = f"ais:killswitch:{app_id}"
    url = f"{base_url}{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    t_ks = f"f3_ks_{uuid.uuid4().hex[:12]}"
    started_ms = _now_ms()

    try:
        rclient.set(ks_key, "bench_fase3", ex=6)
        r_blocked = await _send_req(
            client,
            "POST",
            url,
            headers=_headers(api_key=api_key, auth_token="f3-ks", extra={"X-Trace-Id": t_ks}),
            json_body=body,
        )
        await asyncio.sleep(7.0)
        r_recovered = await _send_req(
            client,
            "POST",
            url,
            headers=_headers(api_key=api_key, auth_token="f3-ks", extra={"X-Trace-Id": f"{t_ks}_ok"}),
            json_body=body,
        )
    finally:
        try:
            rclient.delete(ks_key)
        except Exception:
            pass

    ended_ms = _now_ms()
    events = _fetch_events(rclient, app_id=app_id, since_ms=started_ms, until_ms=ended_ms)
    ks_events = [e for e in events if e.get("trace_id") == t_ks and e.get("vector") == "kill_switch_active"]
    ks_ev = ks_events[-1] if ks_events else None

    return {
        "blocked": {
            "sent_trace_id": t_ks,
            "exact_match": r_blocked["x_trace_id"] == t_ks,
            **r_blocked,
        },
        "recovered": r_recovered,
        "event_checks": {
            "event_found": ks_ev is not None,
            "trace_id_exact": bool(ks_ev and ks_ev.get("trace_id") == t_ks),
            "edge_request_id_present": bool(ks_ev and ks_ev.get("edge_request_id")),
            "deploy_sha_observed": ks_ev.get("deploy_sha") if ks_ev else None,
            "deploy_sha_matches": (
                (ks_ev.get("deploy_sha") == expected_deploy_sha)
                if (ks_ev and expected_deploy_sha)
                else None
            ),
        },
    }


async def run_concurrent_enum_and_burst(
    client: httpx.AsyncClient,
    *,
    base_url: str,
    api_prefix: str,
    api_key: str,
    doc_id: str,
    rl_limit: int,
    rclient: Any,
    app_id: str,
) -> dict[str, Any]:
    started_ms = _now_ms()

    # 1. 6 concurrent 404s (subject f3-enum)
    enum_url = f"{base_url}{api_prefix}/recurso-no-existe-test-fase3"
    enum_tasks = [
        _send_req(
            client,
            "GET",
            enum_url,
            headers=_headers(
                api_key=api_key,
                auth_token="f3-enum",
                extra={"X-Trace-Id": f"f3_enum_{i}_{uuid.uuid4().hex[:6]}"},
            ),
        )
        for i in range(6)
    ]
    enum_results = await asyncio.gather(*enum_tasks)
    await asyncio.sleep(1.0)

    # 2. 20 concurrent POSTs (subject f3-race, expecting RL_LIMIT 200s and rest 429)
    burst_url = f"{base_url}{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    sent_burst_traces = [f"f3_race_{i}_{uuid.uuid4().hex[:8]}" for i in range(20)]
    burst_tasks = [
        _send_req(
            client,
            "POST",
            burst_url,
            headers=_headers(
                api_key=api_key,
                auth_token="f3-race",
                extra={"X-Trace-Id": tid},
            ),
            json_body=body,
        )
        for tid in sent_burst_traces
    ]
    burst_results = await asyncio.gather(*burst_tasks)
    await asyncio.sleep(1.5)
    ended_ms = _now_ms()

    events = _fetch_events(rclient, app_id=app_id, since_ms=started_ms, until_ms=ended_ms)
    enum_events = [e for e in events if e.get("vector") == "enumeration_404"]
    burst_429_trace_ids = {
        r["x_trace_id"] for r in burst_results if r["status_code"] == 429 and r["x_trace_id"]
    }
    matched_429_events = [
        e for e in events if e.get("vector") == "volumetric_burst" and e.get("trace_id") in burst_429_trace_ids
    ]

    enum_statuses = Counter(str(r["status_code"]) for r in enum_results)
    burst_statuses = Counter(str(r["status_code"]) for r in burst_results)
    burst_exact_trace_matches = sum(
        1 for sent, r in zip(sent_burst_traces, burst_results) if r["x_trace_id"] == sent
    )

    return {
        "enum_404": {
            "statuses": dict(enum_statuses),
            "enum_events_count": len(enum_events),
        },
        "burst_race": {
            "rl_limit_expected": rl_limit,
            "statuses": dict(burst_statuses),
            "exact_trace_id_matches": burst_exact_trace_matches,
            "total_sent": len(sent_burst_traces),
            "burst_429_responses": len(burst_429_trace_ids),
            "correlated_429_events_in_stream": len(matched_429_events),
        },
    }


def _parse_suites(raw: str) -> list[str]:
    cleaned = (raw or "all").strip().lower()
    if cleaned == "all":
        return list(ALL_SUITES)
    selected = [s.strip() for s in cleaned.split(",") if s.strip()]
    invalid = [s for s in selected if s not in ALL_SUITES]
    if invalid:
        raise ValueError(f"Suites inválidas: {invalid}. Válidas: {ALL_SUITES}")
    # Always place concurrent_enum_and_burst last to avoid polluting prior tests with a 30s ban
    if "concurrent_enum_and_burst" in selected:
        selected = [s for s in selected if s != "concurrent_enum_and_burst"] + ["concurrent_enum_and_burst"]
    return selected


async def _run(args: argparse.Namespace) -> int:
    suites = _parse_suites(args.suites)
    base_url = os.getenv("TARGET_BASE_URL", "").strip().rstrip("/")
    bff_base_url = (os.getenv("BFF_BASE_URL", "").strip().rstrip("/") or base_url)
    api_prefix = os.getenv("API_PREFIX", "/_cerebro/api").strip().rstrip("/")
    api_key = os.getenv("TEST_API_KEY", "").strip()
    app_id = os.getenv("AIS_APP_ID", "lmsalquimia_fase3").strip()
    redis_url = os.getenv("AIS_REDIS_URL", "").strip()
    doc_id = os.getenv("TEST_DOC_ID", "test-fase3-trace").strip()
    expected_deploy_sha = os.getenv("EXPECTED_DEPLOY_SHA", "").strip()
    rl_limit = int(os.getenv("RL_LIMIT", "15"))

    if args.dry_check:
        print(
            json.dumps(
                {
                    "dry_check": "ok",
                    "suites": suites,
                    "api_prefix": api_prefix,
                    "app_id": app_id,
                    "doc_id": doc_id,
                    "rl_limit": rl_limit,
                    "target_configured": bool(base_url),
                    "api_key_configured": bool(api_key),
                    "redis_configured": bool(redis_url),
                    "expected_deploy_sha_configured": bool(expected_deploy_sha),
                },
                indent=2,
            )
        )
        return 0

    if not base_url:
        print("ERROR: TARGET_BASE_URL es obligatorio.", file=sys.stderr)
        return 2
    if not api_key and any(s != "bff_negative" for s in suites):
        print("ERROR: TEST_API_KEY es obligatorio para suites autenticadas.", file=sys.stderr)
        return 2

    rclient = _build_redis_client(redis_url) if redis_url else None
    report: dict[str, Any] = {
        "benchmark": "ais_fase3",
        "label": args.label,
        "started_at_utc": _now_iso(),
        "app_id": app_id,
        "api_prefix": api_prefix,
        "rl_limit": rl_limit,
        "suites_executed": suites,
        "results": {},
    }

    async with httpx.AsyncClient(timeout=20.0) as client:
        for suite in suites:
            if suite == "trace_correlation":
                report["results"][suite] = await run_trace_correlation(
                    client,
                    base_url=base_url,
                    api_prefix=api_prefix,
                    api_key=api_key,
                    doc_id=doc_id,
                    rclient=rclient,
                    app_id=app_id,
                    expected_deploy_sha=expected_deploy_sha,
                )
            elif suite == "bff_negative":
                report["results"][suite] = await run_bff_negative(
                    client,
                    bff_base_url=bff_base_url,
                )
            elif suite == "kill_switch_trace":
                report["results"][suite] = await run_kill_switch_trace(
                    client,
                    base_url=base_url,
                    api_prefix=api_prefix,
                    api_key=api_key,
                    doc_id=doc_id,
                    rclient=rclient,
                    app_id=app_id,
                    expected_deploy_sha=expected_deploy_sha,
                )
            elif suite == "concurrent_enum_and_burst":
                report["results"][suite] = await run_concurrent_enum_and_burst(
                    client,
                    base_url=base_url,
                    api_prefix=api_prefix,
                    api_key=api_key,
                    doc_id=doc_id,
                    rl_limit=rl_limit,
                    rclient=rclient,
                    app_id=app_id,
                )

    report["finished_at_utc"] = _now_iso()
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out_path = RESULTS_DIR / f"results_fase3_{args.label}.json"
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Benchmark Fase 3 completado: {out_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark Fase 3 AIS para lmsalquimia")
    parser.add_argument("--label", default="run_g_fase3_enforce", help="Etiqueta del archivo JSON")
    parser.add_argument(
        "--suites",
        default="all",
        help="Lista separada por comas o 'all' (trace_correlation,bff_negative,kill_switch_trace,concurrent_enum_and_burst)",
    )
    parser.add_argument("--dry-check", action="store_true", help="Valida configuración sin enviar tráfico")
    args = parser.parse_args()
    return asyncio.run(_run(args))


if __name__ == "__main__":
    raise SystemExit(main())
