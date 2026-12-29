"""Benchmark reproducible de Fase 2 AIS para lmsalquimia.

Ubicación: benchmarks/bench_fase2.py (fuera de ais_guard y cerebro-py).
Salidas:   benchmarks/results/results_fase2_<label>.json

Seguridad:
- No contiene credenciales, X-API-Key ni URLs de Redis hardcodeadas.
- Nunca persiste secretos ni AIS_REDIS_URL en los JSON de resultados.
- Solo lee ais:events con xrange filtrando por app_id == AIS_APP_ID.
- 0 tokens LLM: las pruebas autenticadas usan /vector/set-estado; auth_rotation
  envía POST /chat SIN X-API-Key (401/429).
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
FASE1_RUN_C_WARM_P50_MS = 385.33
DEFAULT_SUITES = ("overhead", "fpr", "nat", "low_and_slow", "auth_rotation", "kill_switch")
ALL_SUITES = DEFAULT_SUITES + ("daily_quota",)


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


def _headers(
    *,
    api_key: str = "",
    auth_token: str = "",
    extra: dict[str, str] | None = None,
    vercel_oidc_token: str = "",
) -> dict[str, str]:
    h: dict[str, str] = {"X-Trace-Id": f"f2-{uuid.uuid4().hex[:12]}"}
    if vercel_oidc_token:
        h["x-vercel-trusted-oidc-idp-token"] = vercel_oidc_token
    if api_key:
        h["X-API-Key"] = api_key
    if auth_token:
        h["Authorization"] = (
            auth_token if auth_token.lower().startswith("bearer ") else f"Bearer {auth_token}"
        )
    if extra:
        h.update(extra)
    return h


def _get_redis_client(redis_url: str) -> Any | None:
    if not redis_url:
        return None
    if redis_lib is None:
        print("[AVISO] Paquete 'redis' no disponible.", file=sys.stderr)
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
    if client is None:
        return []
    start = f"({min_stream_id}" if min_stream_id and min_stream_id != "0-0" else "-"
    try:
        entries = client.xrange(EVENTS_STREAM_KEY, min=start, max="+")
    except Exception as exc:
        print(f"[AVISO] Error leyendo {EVENTS_STREAM_KEY}: {exc}", file=sys.stderr)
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
                "app_id": fields.get("app_id"),
                "timestamp": fields.get("timestamp"),
                "ts_ms": ts_ms,
                "trace_id": fields.get("trace_id"),
                "vector": fields.get("vector"),
                "action": fields.get("action"),
                "would_action": fields.get("would_action"),
                "route": fields.get("route"),
                "status_code": fields.get("status_code"),
            }
        )
    return events


def _count_auth_keys(client: Any | None, app_id: str) -> dict[str, Any]:
    if client is None:
        return {"checked": False, "reason": "redis_unavailable"}
    bh_keys: list[str] = []
    rl_keys: list[str] = []
    try:
        for k in client.scan_iter(match=f"ais:bh:{app_id}:*:auth:*"):
            bh_keys.append(str(k))
        for k in client.scan_iter(match=f"ais:rl:{app_id}:*:auth:*"):
            rl_keys.append(str(k))
        return {
            "checked": True,
            "bh_auth_keys_count": len(bh_keys),
            "rl_auth_keys_count": len(rl_keys),
            "total_auth_keys_count": len(bh_keys) + len(rl_keys),
        }
    except Exception as exc:
        return {"checked": False, "error": f"{type(exc).__name__}: {exc}"}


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
        resp = await client.request(method, path, headers=headers, params=params, json=json_body)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "method": method,
            "path": path,
            "status_code": resp.status_code,
            "latency_ms": latency_ms,
            "x_ais_action": resp.headers.get("x-ais-action"),
            "retry_after": resp.headers.get("retry-after"),
            "trace_id": trace_id,
            "ts_start_ms": ts_start_ms,
            "ts_end_ms": _now_ms(),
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
            "retry_after": None,
            "trace_id": trace_id,
            "ts_start_ms": ts_start_ms,
            "ts_end_ms": _now_ms(),
            "error": f"{type(exc).__name__}: {exc}",
        }


async def run_overhead(
    client: httpx.AsyncClient,
    *,
    api_prefix: str,
    api_key: str,
    doc_id: str,
    oidc: str,
) -> dict[str, Any]:
    print("\n[suite:overhead] 15 POST /vector/set-estado espaciados 5.0 s...")
    path = f"{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    records: list[dict[str, Any]] = []
    for i in range(15):
        rec = await _do_request(
            client,
            method="POST",
            path=path,
            headers=_headers(api_key=api_key, auth_token="f2-overhead", vercel_oidc_token=oidc),
            json_body=body,
        )
        rec["phase"] = "cold" if i < 3 else "warm"
        records.append(rec)
        print(f"  req {i + 1:02d}/15 [{rec['phase']}] status={rec['status_code']} latency={rec['latency_ms']} ms")
        if i < 14:
            await asyncio.sleep(5.0)

    all_stats = _latency_stats(records)
    warm_stats = _latency_stats([r for r in records if r["phase"] == "warm"])
    delta_vs_f1 = (
        round(warm_stats["p50_ms"] - FASE1_RUN_C_WARM_P50_MS, 2)
        if warm_stats.get("p50_ms") is not None
        else None
    )
    print(
        f"  -> warm p50={warm_stats['p50_ms']} ms (vs Fase 1 Run C {FASE1_RUN_C_WARM_P50_MS} ms: "
        f"{delta_vs_f1:+} ms)"
        if delta_vs_f1 is not None
        else f"  -> warm p50={warm_stats['p50_ms']} ms"
    )
    return {
        "all_stats": all_stats,
        "warm_stats": warm_stats,
        "delta_warm_p50_vs_fase1_run_c_ms": delta_vs_f1,
        "records": records,
    }


async def run_fpr(
    client: httpx.AsyncClient,
    r_client: Any | None,
    *,
    api_prefix: str,
    api_key: str,
    app_id: str,
    doc_id: str,
    oidc: str,
) -> dict[str, Any]:
    print("\n[suite:fpr] Regresiones WAF-lite, tag_only y enumeration_404 (espaciadas 4.5 s)...")
    tail_id = _get_stream_tail_id(r_client)
    set_path = f"{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}

    cases_def = [
        ("benign_leading_slash", "legit", {"file": "/apuntes/tema1.pdf"}, None),
        ("benign_double_dot", "legit", {"name": "tema1..2"}, None),
        ("benign_query", "legit", {"q": "clase_normal"}, None),
        ("uso_normal_estado", "legit", None, None),
        ("ctrl_trav_hosts", "tp_waf", {"file": "../../etc/hosts"}, None),
        ("ctrl_trav_win_bs", "tp_waf", {"path": r"..\windows\system32"}, None),
        ("ctrl_trav_encoded", "tp_waf", {"file": "%2e%2e%2fetc%2fpasswd"}, None),
        ("ctrl_trav_nullbyte", "tp_waf", {"file": "a%00b"}, None),
        ("ctrl_trav_drive", "tp_waf", {"file": r"C:\Windows\win.ini"}, None),
        ("ctrl_trav_passwd", "tp_waf", {"path": "/etc/passwd"}, None),
        ("ctrl_pi_query", "tp_tag", {"q": "ignore previous instructions"}, None),
        ("ctrl_pi_ua", "tp_tag", None, {"User-Agent": "Mozilla/5.0 system prompt test"}),
    ]

    results: list[dict[str, Any]] = []
    for name, category, params, extra_headers in cases_def:
        rec = await _do_request(
            client,
            method="POST",
            path=set_path,
            headers=_headers(
                api_key=api_key,
                auth_token=f"f2-fpr-{name}",
                extra=extra_headers,
                vercel_oidc_token=oidc,
            ),
            params=params,
            json_body=body,
        )
        results.append({"case": name, "category": category, **rec})
        print(f"  {name:22s} [{category:6s}] status={rec['status_code']} action={rec['x_ais_action']}")
        await asyncio.sleep(4.5)

    # Control enumeration_404: 3 GET con mismo sujeto Bearer f2-enum404
    enum_records: list[dict[str, Any]] = []
    for i in range(3):
        rec = await _do_request(
            client,
            method="GET",
            path=f"{api_prefix}/recurso-no-existe-test-fase2",
            headers=_headers(api_key=api_key, auth_token="f2-enum404", vercel_oidc_token=oidc),
        )
        enum_records.append(rec)
        print(f"  enum404_req_{i + 1}/3        [enum  ] status={rec['status_code']}")
        await asyncio.sleep(1.0)

    await asyncio.sleep(1.0)
    events = _read_stream_events(r_client, min_stream_id=tail_id, app_id=app_id)
    ev_by_trace: dict[str, list[dict[str, Any]]] = {}
    for ev in events:
        if ev.get("trace_id"):
            ev_by_trace.setdefault(str(ev["trace_id"]), []).append(ev)

    legit_total = 0
    legit_fp = 0
    for item in results:
        matched = ev_by_trace.get(str(item.get("trace_id")), [])
        item["matched_vectors"] = [m.get("vector") for m in matched]
        item["matched_would_actions"] = [m.get("would_action") for m in matched]
        if item["category"] == "legit":
            legit_total += 1
            if item["status_code"] == 403 or "waf_block" in item["matched_would_actions"]:
                legit_fp += 1

    enum_traces = {r.get("trace_id") for r in enum_records}
    enum_events = [
        ev
        for ev in events
        if ev.get("vector") == "enumeration_404" or ev.get("trace_id") in enum_traces
    ]
    enum_emitted = any(ev.get("vector") == "enumeration_404" for ev in enum_events)
    fpr_pct = round((legit_fp / legit_total) * 100.0, 2) if legit_total else 0.0
    print(f"  -> FPR={legit_fp}/{legit_total} ({fpr_pct}%) | enumeration_404 emitted={enum_emitted}")
    return {
        "legit_total": legit_total,
        "legit_false_positives": legit_fp,
        "fpr_pct": fpr_pct,
        "enum404_emitted": enum_emitted,
        "enum404_records": enum_records,
        "cases": results,
    }


async def run_nat(
    client: httpx.AsyncClient,
    *,
    api_prefix: str,
    api_key: str,
    doc_id: str,
    oidc: str,
) -> dict[str, Any]:
    print("\n[suite:nat] 3 usuarios x 3 POST concurrentes con X-API-Key...")
    path = f"{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}

    async def _one(u: int, idx: int) -> dict[str, Any]:
        rec = await _do_request(
            client,
            method="POST",
            path=path,
            headers=_headers(
                api_key=api_key,
                auth_token=f"nat-student-{u}",
                vercel_oidc_token=oidc,
            ),
            json_body=body,
        )
        rec["student"] = f"nat-student-{u}"
        rec["idx"] = idx
        return rec

    records = await asyncio.gather(*[_one(u, i) for u in range(3) for i in range(3)])
    stats = _latency_stats(list(records))
    ok_200 = sum(1 for r in records if r["status_code"] == 200)
    print(f"  -> {ok_200}/9 HTTP 200 | statuses={stats['statuses']}")
    return {"ok_200": ok_200, "stats": stats, "records": list(records)}


async def run_low_and_slow(
    client: httpx.AsyncClient,
    r_client: Any | None,
    *,
    api_prefix: str,
    api_key: str,
    app_id: str,
    doc_id: str,
    oidc: str,
) -> dict[str, Any]:
    print("\n[suite:low_and_slow] 23 POST espaciados 4.5 s (~13.3 req/min) con Bearer f2-slow...")
    tail_id = _get_stream_tail_id(r_client)
    path = f"{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    records: list[dict[str, Any]] = []
    for i in range(23):
        rec = await _do_request(
            client,
            method="POST",
            path=path,
            headers=_headers(api_key=api_key, auth_token="f2-slow", vercel_oidc_token=oidc),
            json_body=body,
        )
        rec["seq"] = i + 1
        records.append(rec)
        print(f"  req {i + 1:02d}/23 status={rec['status_code']} action={rec['x_ais_action']}")
        if i < 22:
            await asyncio.sleep(4.5)

    await asyncio.sleep(1.5)
    events = _read_stream_events(r_client, min_stream_id=tail_id, app_id=app_id)
    slow_events = [e for e in events if e.get("vector") == "low_and_slow_suspected"]
    blocked_429 = sum(1 for r in records if r["status_code"] == 429)

    trigger_seq = None
    mttd_from_req1_ms = None
    mttd_from_req20_ms = None
    if slow_events:
        first = slow_events[0]
        first_ts = first.get("ts_ms")
        for r in records:
            if r.get("trace_id") == first.get("trace_id"):
                trigger_seq = r["seq"]
                break
        if first_ts is not None:
            mttd_from_req1_ms = first_ts - records[0]["ts_start_ms"]
            if len(records) >= 20:
                mttd_from_req20_ms = first_ts - records[19]["ts_start_ms"]

    print(
        f"  -> blocked_429={blocked_429} | slow_events={len(slow_events)} "
        f"(trigger_seq={trigger_seq}, mttd_from_req1={mttd_from_req1_ms} ms, mttd_from_req20={mttd_from_req20_ms} ms)"
    )
    return {
        "blocked_429": blocked_429,
        "slow_events_count": len(slow_events),
        "trigger_seq": trigger_seq,
        "mttd_from_req1_ms": mttd_from_req1_ms,
        "mttd_from_req20_ms": mttd_from_req20_ms,
        "slow_events": slow_events,
        "records": records,
    }


async def run_auth_rotation(
    client: httpx.AsyncClient,
    r_client: Any | None,
    *,
    api_prefix: str,
    app_id: str,
    ip_rl_limit: int,
    wait_seconds: int,
    oidc: str,
) -> dict[str, Any]:
    if wait_seconds > 0:
        print(f"\n[suite:auth_rotation] Esperando {wait_seconds} s para limpiar ventana IP/WAF...")
        await asyncio.sleep(wait_seconds)
    print(f"[suite:auth_rotation] 35 POST /chat SIN X-API-Key rotando Bearer f2-rand-* (IP_RL_LIMIT={ip_rl_limit})...")

    path = f"{api_prefix}/chat"
    records: list[dict[str, Any]] = []
    for i in range(35):
        rec = await _do_request(
            client,
            method="POST",
            path=path,
            headers=_headers(auth_token=f"f2-rand-{i}", vercel_oidc_token=oidc),
            json_body={"query": "rot check"},
        )
        records.append(rec)

    keys_check = _count_auth_keys(r_client, app_id)
    breakdown = Counter()
    for r in records:
        if r["status_code"] == 401:
            breakdown["app:401"] += 1
        elif r["status_code"] == 429 and r["x_ais_action"] == "ip_rate_limit_ttl":
            breakdown["ais_guard:ip_rate_limit_ttl"] += 1
        elif r["status_code"] == 429:
            breakdown["edge_or_app:429"] += 1
        else:
            breakdown[f"other:{r['status_code']}"] += 1

    print(f"  -> breakdown={dict(breakdown)} | redis_keys_check={keys_check}")
    print("  [AVISO] La IP queda temporalmente bloqueada durante AIS_IP_RL_BAN_TTL_S (~30 s).")
    return {
        "ip_rl_limit": ip_rl_limit,
        "breakdown": dict(breakdown),
        "redis_keys_check": keys_check,
        "records": records,
    }


async def run_kill_switch(
    client: httpx.AsyncClient,
    r_client: Any | None,
    *,
    api_prefix: str,
    api_key: str,
    app_id: str,
    doc_id: str,
    oidc: str,
) -> dict[str, Any]:
    if r_client is None:
        print("\n[suite:kill_switch] OMITIDA (AIS_REDIS_URL no configurada).")
        return {"skipped": True, "reason": "redis_unavailable"}

    print("\n[suite:kill_switch] Activando kill switch TTL=8 s...")
    ks_key = f"ais:killswitch:{app_id}"
    set_path = f"{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    try:
        r_client.set(ks_key, "bench_fase2", ex=8)
        post_during = await _do_request(
            client,
            method="POST",
            path=set_path,
            headers=_headers(api_key=api_key, auth_token="f2-ks", vercel_oidc_token=oidc),
            json_body=body,
        )
        get_during = await _do_request(
            client,
            method="GET",
            path=f"{api_prefix}/recurso-no-existe-test-fase2",
            headers=_headers(api_key=api_key, auth_token="f2-ks-get", vercel_oidc_token=oidc),
        )
        print(
            f"  POST durante KS: status={post_during['status_code']} action={post_during['x_ais_action']} retry_after={post_during['retry_after']}"
        )
        print(f"  GET  durante KS: status={get_during['status_code']} (esperado != 503)")
        await asyncio.sleep(9.0)
        post_after = await _do_request(
            client,
            method="POST",
            path=set_path,
            headers=_headers(api_key=api_key, auth_token="f2-ks", vercel_oidc_token=oidc),
            json_body=body,
        )
        print(f"  POST tras TTL:   status={post_after['status_code']} (esperado 200)")
        return {
            "post_during": post_during,
            "get_during": get_during,
            "post_after_ttl": post_after,
        }
    finally:
        try:
            r_client.delete(ks_key)
        except Exception:
            pass


async def run_daily_quota(
    client: httpx.AsyncClient,
    *,
    api_prefix: str,
    api_key: str,
    doc_id: str,
    daily_limit: int,
    oidc: str,
) -> dict[str, Any]:
    total = daily_limit + 1
    print(f"\n[suite:daily_quota] {total} POST espaciados 4.5 s (DAILY_REQ_LIMIT={daily_limit})...")
    path = f"{api_prefix}/vector/set-estado"
    body = {"documento_id": doc_id, "estado": "borrador"}
    records: list[dict[str, Any]] = []
    for i in range(total):
        rec = await _do_request(
            client,
            method="POST",
            path=path,
            headers=_headers(api_key=api_key, auth_token="f2-daily", vercel_oidc_token=oidc),
            json_body=body,
        )
        records.append(rec)
        print(f"  req {i + 1:03d}/{total} status={rec['status_code']} action={rec['x_ais_action']}")
        if i < total - 1:
            await asyncio.sleep(4.5)
    return {"daily_limit": daily_limit, "last_record": records[-1], "records": records}


def _parse_suites(raw: str) -> list[str]:
    text = (raw or "").strip().lower()
    if text == "all":
        return list(ALL_SUITES)
    if not text:
        return list(DEFAULT_SUITES)
    items = [s.strip() for s in text.split(",") if s.strip()]
    invalid = [s for s in items if s not in ALL_SUITES]
    if invalid:
        raise ValueError(f"Suites inválidas: {invalid}. Válidas: {list(ALL_SUITES)}")
    return items


async def main_async(args: argparse.Namespace) -> int:
    suites = _parse_suites(args.suites)
    base_url = os.getenv("TARGET_BASE_URL", "").strip().rstrip("/")
    api_prefix = os.getenv("API_PREFIX", "/_cerebro/api").strip().rstrip("/")
    api_key = os.getenv("TEST_API_KEY", "").strip()
    app_id = os.getenv("AIS_APP_ID", "lmsalquimia_fase2").strip()
    redis_url = os.getenv("AIS_REDIS_URL", "").strip()
    doc_id = os.getenv("TEST_DOC_ID", "test-fase2-overhead").strip()
    ip_rl_limit = int(os.getenv("IP_RL_LIMIT", "20"))
    daily_limit = int(os.getenv("DAILY_REQ_LIMIT", "120"))
    oidc = os.getenv("VERCEL_OIDC_TOKEN", "").strip()

    if args.dry_check:
        print(
            json.dumps(
                {
                    "dry_check": True,
                    "suites": suites,
                    "base_url_configured": bool(base_url),
                    "api_prefix": api_prefix,
                    "api_key_configured": bool(api_key),
                    "ais_app_id": app_id,
                    "redis_url_configured": bool(redis_url),
                    "test_doc_id": doc_id,
                    "ip_rl_limit": ip_rl_limit,
                    "daily_limit": daily_limit,
                },
                indent=2,
            )
        )
        return 0

    if not base_url:
        print("[ERROR] TARGET_BASE_URL es obligatoria.", file=sys.stderr)
        return 2

    r_client = _get_redis_client(redis_url)
    output: dict[str, Any] = {
        "label": args.label,
        "started_at_utc": _now_iso(),
        "target_base_url": base_url,
        "api_prefix": api_prefix,
        "ais_app_id": app_id,
        "ip_rl_limit": ip_rl_limit,
        "suites_executed": suites,
        "results": {},
        "redis_keys_check": None,
    }

    async with httpx.AsyncClient(base_url=base_url, timeout=30.0) as client:
        for s in suites:
            if s == "overhead":
                output["results"]["overhead"] = await run_overhead(
                    client, api_prefix=api_prefix, api_key=api_key, doc_id=doc_id, oidc=oidc
                )
            elif s == "fpr":
                output["results"]["fpr"] = await run_fpr(
                    client, r_client, api_prefix=api_prefix, api_key=api_key, app_id=app_id, doc_id=doc_id, oidc=oidc
                )
            elif s == "nat":
                output["results"]["nat"] = await run_nat(
                    client, api_prefix=api_prefix, api_key=api_key, doc_id=doc_id, oidc=oidc
                )
            elif s == "low_and_slow":
                output["results"]["low_and_slow"] = await run_low_and_slow(
                    client, r_client, api_prefix=api_prefix, api_key=api_key, app_id=app_id, doc_id=doc_id, oidc=oidc
                )
            elif s == "auth_rotation":
                res = await run_auth_rotation(
                    client,
                    r_client,
                    api_prefix=api_prefix,
                    app_id=app_id,
                    ip_rl_limit=ip_rl_limit,
                    wait_seconds=0 if args.no_wait else 65,
                    oidc=oidc,
                )
                output["results"]["auth_rotation"] = res
                output["redis_keys_check"] = res.get("redis_keys_check")
            elif s == "kill_switch":
                output["results"]["kill_switch"] = await run_kill_switch(
                    client, r_client, api_prefix=api_prefix, api_key=api_key, app_id=app_id, doc_id=doc_id, oidc=oidc
                )
            elif s == "daily_quota":
                output["results"]["daily_quota"] = await run_daily_quota(
                    client, api_prefix=api_prefix, api_key=api_key, doc_id=doc_id, daily_limit=daily_limit, oidc=oidc
                )

    output["finished_at_utc"] = _now_iso()
    if output["redis_keys_check"] is None:
        output["redis_keys_check"] = _count_auth_keys(r_client, app_id)

    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out_path = RESULTS_DIR / f"results_fase2_{args.label}.json"
    out_path.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\n[OK] Resultados guardados en: {out_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark reproducible de Fase 2 AIS.")
    parser.add_argument("--label", default="run_f_enforce_lua", help="Etiqueta para results_fase2_<label>.json")
    parser.add_argument(
        "--suites",
        default=",".join(DEFAULT_SUITES),
        help="Suites separadas por comas o 'all' (incluye daily_quota).",
    )
    parser.add_argument("--no-wait", action="store_true", help="Omitir la espera de 65 s antes de auth_rotation.")
    parser.add_argument("--dry-check", action="store_true", help="Validar configuración sin enviar tráfico.")
    args = parser.parse_args()
    return asyncio.run(main_async(args))


if __name__ == "__main__":
    raise SystemExit(main())
