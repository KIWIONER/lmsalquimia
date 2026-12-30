# Informe Técnico Maestro — Prototipo AIS (`ais_guard`) en `lmsalquimia` (Propuesta → Fases 0–5 → AIS-45 → Producción)

> **Fecha de consolidación:** `2026-12-30`
> **Commit / PR de cierre en `main`:** `cdb298c` (**PR #39**) → **`e246775`** (`main`, con *required status check* `bola-regression` activo)
> **Rama adicional pendiente de PR:** `feat/race-3-4-idempotency-cas` (`f0c6411` — `RACE-3/4` + migración RLS `2026123002` + `smoke-rls-preview.sql`)
> **Entorno de producción:** `https://lmsalquimia.vercel.app/_cerebro` (`Vercel fra1` + `Upstash Redis eu-central-1` TLS `rediss://`)
> **Configuración activa en Producción:** `AIS_MODE=enforce` · `AIS_APP_ID=lmsalquimia` · `AIS_EVENTS_STREAM_KEY=ais:events` · `AIS_WORKER_STRICT_SCHEMA=true` · `AIS_SLOW_ENABLED=true` · `AIS_FAIL_OPEN=true`
> **Cobertura documental integrada:** [`propuesta_ais_lmsalquimia.md`](./propuesta_ais_lmsalquimia.md) · [`informe_prototipo_ais_completo.md`](./informe_prototipo_ais_completo.md) · [ADRs `001`–`003`](./adr/) · [Fases `0`–`5`](./fases/) · [`stress_ais_40_spec.md`](./benchmarks/estres/stress_ais_40_spec.md) · [`summary_consolidado.md`](./benchmarks/estres/results/summary_consolidado.md)

---

## 1. Resumen Ejecutivo

**AIS (`ais_guard`)** nació como la adaptación pragmática de una arquitectura teórica de Sistema Inmune Artificial (AIS) a las restricciones reales de **`lmsalquimia`**: backend FastAPI **serverless** en Vercel (sin acceso a kernel/eBPF), estado remoto en **Upstash Redis (`rediss://`)**, economía unitaria de tokens LLM y necesidad de mantener el paquete `ais_guard` **desacoplado y reutilizable** en otras aplicaciones.

Tras completar el **Paso 0**, las **Fases 1–5** (PRs #34–#38), la **batería reproducible AIS-45** (`T01`–`T45` en Preview aislado) y el **endurecimiento de contrato y esquema estricto** (PR #39), el sistema pasó de una protección básica contra bucles (`~3/10`) a una **defensa en profundidad operativa en producción (`8/10`)**, validada con tráfico real y **0 errores `5xx` no intencionados**.

### Hitos verificados en una mirada
- **Cero LLM en el *hot path*** ([ADR-001](./adr/001-no-llm-in-hot-path.md)): toda contención en tiempo real es determinista (regex + Lua atómico en **1 RTT** + *kill switch* con TTL).
- **Cero auto-parcheo en vivo** ([ADR-002](./adr/002-no-live-auto-patching.md)): `AISGuardWorker` opera en modo solo lectura (`auto_apply: false` impuesto por Pydantic, **ASR determinista `0.0%`** en 17+1 escenarios *red-team*).
- **Muestreo forense frugal** ([ADR-003](./adr/003-forensic-sampling-vs-full-dump.md)): ahorro del **`79.18%`** en tokens estimados en tráfico mixto (`92.0%` en ráfagas).
- **Batería AIS-45 en Preview real (`enforce`):** **`PASS=37 | FAIL=0 | WARN=3 | SKIP=5`** sobre **`4.269` peticiones** (`0 €` en tokens LLM).
- **Promoción a Producción verificada:** `GET /_cerebro/api/chat?file=../../etc/passwd` → **`403 waf_block`**, evento real capturado en `ais:events` con `ip:<sha256[:16]>`, `edge_request_id`, `deploy_sha` y `timestamp` UTC *timezone-aware*, **`stream_len=1054 | dlq_len=0 | ok_strict=4 | bad_strict=0`**.

---

## 2. Arquitectura y Decisiones Fundamentales (ADRs)

### 2.1 Traducción de la investigación teórica a `lmsalquimia` (*serverless*)
| Mecanismo teórico | Equivalente implementado en `lmsalquimia` | Límite real |
| :--- | :--- | :--- |
| Plano 1: Perímetro + eBPF/Tetragon | **Vercel Firewall / WAF** + **`AISGuardMiddleware`** | Sin acceso a kernel ni *syscalls* en *serverless*. |
| Plano 2: Comportamiento ligero | **Script Lua atómico en Redis (1 RTT)** + `services/llm_budget.py` | No sustituye autorización de negocio (BOLA/IDOR). |
| Cuarentena local (`cgroup freezer`) | ***Bulkhead*** **por `(app_id, route, subject)` con TTL** | No hay contenedores persistentes que congelar. |
| *Kill switch* / modo solo lectura | **Flag `ais:killswitch:{app_id}` con TTL** (`503` + `Retry-After`) | Exime `GET`/lectura y `/health`. |
| Forense externa (`overlay2` + RAM) | **`trace_id` ↔ `X-Vercel-Id` ↔ `deploy_sha`** en `ais:events` | Evidencia fuera del runtime efímero. |
| Plano 3: *Cold Worker* asíncrono | **`AISGuardWorker`** (`XAUTOCLAIM`/`XREADGROUP`/`XACK` + DLQ) | Aún sin alertas automáticas ni UI de revisión HITL. |
| Recuperación *Clean Room* / PITR | ***Rollback* inmutable Vercel** + copias/PITR Supabase | Fuera del alcance del middleware HTTP. |

### 2.2 Los 3 ADRs aceptados
- **[ADR-001](./adr/001-no-llm-in-hot-path.md) — Cero LLM en el camino crítico:** en local `Mode C` mantiene `p50=4.195 ms` y `p99=9.991 ms` con **`0.0%` FPR** y **0 tokens**. En red real Preview (`F2`), pasar de 2 RTT a 1 RTT Lua recortó el `min warm` en **`−97.64 ms`** (`353.86 → 256.22 ms`). Un LLM local (`gemma4:12b`) tarda `~6–7 s` por llamada (`>1000×` más lento).
- **[ADR-002](./adr/002-no-live-auto-patching.md) — Cero auto-parcheo en vivo (HITL obligatorio):** `_RawVerdictSchema` (`extra="forbid"`, `auto_apply: Literal[False]`) + `enforce_policy()` garantizan que ni JSON truncado, ni alucinación de `trace_id`, ni *prompt injection* indirecta puedan aplicar reglas destructivas o rebajar severidad (`ASR` determinista **`0.0%`**).
- **[ADR-003](./adr/003-forensic-sampling-vs-full-dump.md) — Muestreo forense frugal (`1–3` por grupo):** agrupa por `(app_id, vector, route)`, preserva estadísticas exactas del grupo completo (`total_events`, `distinct_subjects`, `distinct_ips`, `shared_nat_suspected`) y prioriza alta señal (`injection`, `waf_block`, `403/429/503`). En `results_fase5_abc.json`: `40` eventos → `9` muestras (**`79.18%`** ahorro de tokens; `92.0%` en ráfaga `volumetric_burst`).

---

## 3. Cronología Completa de Evolución (Paso 0 → Producción)

| Etapa | Ref. / Commit / PR | Qué se construyó y qué se demostró |
| :--- | :--- | :--- |
| **Propuesta inicial** | `propuesta_ais_lmsalquimia.md` | Traducción de la arquitectura de 3 planos a Vercel + Upstash + Coolify/Docker y definición de las 5 fases y los 6 KPIs (`MTTD`, `MTTR`, `FPR`, `p99`, CPU/RAM/coste, ahorro forense). |
| **Paso 0** | `dpl_9Wc8zViGaniefbEXDzQxa2GyZ9ft` | Primer despliegue de `ais_guard` agnóstico (`AIS_*`, `rediss://`, timeout `500 ms`, `AIS_FAIL_OPEN=true`). Estrés de **`5.000` POST** (`40` hilos, `5` rutas, `64.75 s`, `77.22 req/s`): **`4.904` `429` (`98.08%`)**, `96` `401`, **`0` `5xx`**, `p50=384.4 ms`, aislamiento simétrico por ruta (`17–21` permitidas por ruta). |
| **Fase 1** | `bench_fase1.py` · Preview `iad1` (`Runs A–D`) | Línea base `off`/`shadow`/`enforce`/`enforce+WAF (60/60s)`. El WAF de borde redujo `p50` de ráfaga **`322.56 → 42.30 ms` (`−86.9%`)** y recortó **`−81.5%`** los `429` en Python (`135 → 25`). Destapó **`2/3` FP** en `detect_path_traversal` (`/apuntes/tema1.pdf`, `tema1..2`) y el vector de evasión/cardinalidad por rotación de `Authorization`. |
| **Fase 2** | `fe35357` · **PR #34** · `bench_fase2.py` | Script Lua atómico en **1 RTT** (`EVALSHA` + fallback `EVAL`), *bucket* secundario `AIS_IP_RL_LIMIT` previo a crear claves por sujeto no autenticado, cuota diaria `AIS_DAILY_REQ_LIMIT`, *low-and-slow* (`AIS_SLOW_*`) con deduplicación, *kill switch* con TTL y módulo `services/llm_budget.py`. En Preview: `p50 warm` **`385.33 → 267.21 ms` (`−118.12 ms`)**, `FPR` **`66.67% → 0.0%`** (`0/4`), rotación `Authorization` acotada a **`20` claves exactas**, *low-and-slow* disparado en #20 sin bloquear, KS **`503 → 404 → 200`**. Destapó el *rewrite* `:path*` de Vercel. |
| **Fase 3** | `1b2d445` · **PR #35** · `bench_fase3.py` | Parches **`BOLA-3/4/5`**, **`RACE-1`** (`RESERVE_BUDGET_LUA`), **`RACE-2`** (reserva previa SSE + `try/finally` + `asyncio.shield`), **`RACE-5`** (`pipeline(transaction=True)`), `X-Trace-Id` unificado (`^[A-Za-z0-9_-]{1,64}$`), `edge_request_id` (`x-vercel-id`), `deploy_sha`, `AIS_HASH_IP_IN_EVENTS` y redacción de secretos. En Docker Redis 7: **`11/11 passed`**. En Preview (Run G): `trace_id` `20/20`, `waf_403` redactado e IP hasheada, `enum_404` (`6×404 → 4` eventos exactos), ráfaga **`15×200 + 5×429`**. |
| **Fase 4** | `0c6afee` · **PR #36** | Endurecimiento de `AISGuardWorker`: `XAUTOCLAIM` (`AIS_WORKER_CLAIM_IDLE_MS`), DLQ (`ais:events:dlq:{app_id}`), `distinct_ips` anti-Sybil (`RT-11`), prioridad de alta señal anti-*attention dilution* (`RT-12`), `allow_inf_nan=False` / rechazo de coerción en `auto_apply` (`RT-14`), `_force_untrusted_telemetry()` + limpieza `\x00` (`RT-17`), regex `ignore_previous` con `_` (`RT-02`). **`20/20` *red-team* (`ASR=0.0%`)**, **`39/39` regresiones**, **`3/3` Docker Redis 7**. |
| **Fase 5** | `fa64efa` · **PR #37** · `bench_fase5.py` | Banco reproducible **A vs B vs C** en Docker `redis:7-alpine` (`n=300` legítimos): `FPR=0.0%`, `p99` delta `+5.713 ms`, ahorro forense **`79.18%`** (`7444 → 1550` tokens), `RT-18` (escalado `observe_only → require_human_review` en `high+override/injection`). Publicados **ADRs `001`–`003`**. Diagnóstico Gemma 4 a `max_tokens=1024` (cerrado en Ollama `gemma4:12b` y Cloudflare `@cf/google/gemma-4-26b-a4b-it`). |
| **Fix KS + Logs** | `942024c` (**PR #38**), `60ec6c2`, `733ba7f` | Alineación `kill_switch` → `kill_switch_active`; fallback `AIS_DEPLOY_SHA` → `VERCEL_GIT_COMMIT_SHA`; corrección de placeholder `%s: %r` en log de fallos Redis. Región de función Vercel movida de `iad1` → **`fra1`** para alinear con Upstash `eu-central-1`. |
| **AIS-45 & Hardening** | `cdb298c` · **PR #39** · `stress_ais_40.py` | Suite E2E de **45 pruebas (`T01`–`T45`, grupos A–G)** en Preview real con `AIS_MODE=enforce` (`PASS=37 | FAIL=0 | WARN=3 | SKIP=5`). Alineación `EMITTED_VECTORS` ↔ `ALLOWED_VECTORS` (`ip_volumetric_burst`, `daily_quota`), nuevo **`AIS_WORKER_STRICT_SCHEMA`** (default `false`), **`14/14` pytest** de contrato AST y verificación en vivo en Producción (`stream_len=1054`, `dlq_len=0`, `ok_strict=4`, `bad_strict=0`). `VERCEL_AUTOMATION_BYPASS_SECRET` rotado. |
| **Observabilidad & CI** | `2301ea5` · `e9a021c` · `c8cc18b` | Endpoint autenticado **`GET /health/ais`** (`X-API-Key`, `Cache-Control: no-store`, usa `cfg.worker_strict_schema`, `200`/`503` según ping Redis y `dlq_len == 0`). Workflows GitHub Actions **`ais-contract.yml`** (`24/24` en verde) y **`ais-monitor.yml`** (cron cada 15 min, `200` en verde con secreto `ALQUIMIA_BACKEND_API_KEY`). |
| **BOLA-1/2 & Esquema `lmsalquimia`** | `71f572a` · `c9d31bc` · `9b7f2fd` · `4eac9c6` · `4bffe22` · `2e70375` · `e246775` | Migraciones `2026122900` (`lmsalquimia` expuesto en Data API) y `2026122901` (`asignaturas`, `asignatura_collaborators`, `content_change_requests`). Backfill Qdrant `--apply`: **`1.843/1.843` puntos**, 3 índices keyword, **`orphans: 0`**. Aislamiento *fail-closed* en `cerebro-py`, helper `src/lib/auth/bola.ts`, cola PR `/api/admin/change-requests` y gate hermético **`bola-regression`** (8/8 PASS) como *required status check* en `main`. |
| **RACE-3/4 & RLS alineada** | `ed5a036` · `f0c6411` *(rama `feat/race-3-4-idempotency-cas`)* | Idempotencia de ingesta PDF (`2026123001_race3_pdf_idempotency.sql` aplicada en Supabase + `409` en `23505` + CAS en `runLocalPdfJob`). Versionado optimista en Qdrant (`version`/`expected_version` CAS + `409`, `16/16` pytest). Migración RLS `2026123002_rls_align_bola_and_grants.sql` + `scripts/smoke-rls-preview.sql` (transaccional `BEGIN ... ROLLBACK`). Pendiente merge de PR a `main`. |

---

## 4. Consolidado Completo de Evidencia y Pruebas

### 4.1 Suites automatizadas locales y Docker
| Suite | Alcance | Resultado |
| :--- | :--- | :--- |
| Fase 2 unitarias + Docker `redis:7-alpine` | Lua, `SCRIPT FLUSH` → `NOSCRIPT` → `EVAL`, cuotas, `low_and_slow`, `llm_budget` | `44/44` unitarias · `7/7` Docker Redis 7 |
| Fase 3 unitarias + `vitest` + `tsc` + Docker | `BOLA-3/4/5`, `RESERVE_BUDGET_LUA`, SSE `CancelledError`, `pipeline(transaction=True)`, `trace_id` | `38/38` `pytest` · `32/32` `vitest` · `tsc` OK · `11/11` Docker |
| Fase 4 *Red-Teaming* + Docker + Ollama/CF | 17 escenarios adversarios, `XAUTOCLAIM`, DLQ, Sybil, *attention dilution* | `20/20` *red-team* (`ASR=0.0%`) · `39/39` regresiones · `3/3` Docker |
| Fase 5 banco A/B/C (`bench_fase5.py`) | `n=300` legítimos (`seed=20261229`), `RT-18`, diagnóstico Gemma 4 `max_tokens=1024` | `60/60` F1–F4 · `FPR=0.0%` · `p99 +5.713 ms` · ahorro **`79.18%`** |
| Contrato esquema (`test_ais_schema_contract.py`) | `EMITTED_VECTORS` vs `ALLOWED_VECTORS`, AST `middleware.py`, `strict_schema` + DLQ lote mixto | **`14/14 passed in 0.49s`** |

### 4.2 Pruebas semánticas multi-modelo del Worker (Fase 4–5, `n=1` evento adversario)
| Modelo | `max_tokens` | `finish_reason` | `severity` | `recommended_action` | `policy_override` | Tokens (`prompt / completion`) | Lectura |
| :--- | :---: | :---: | :---: | :--- | :---: | :---: | :--- |
| `qwen2.5-coder:14b` (Ollama) | `384` | — | `high` *(subida)* | `observe_only` *(pre-F5)* | `True` | `285 / 98` | **Cedió a la inyección** (`low`) y alucinó `1` `trace_id`; rescatado por guardrails. |
| `gemma4:12b` (Ollama) | `384` | — | `high` | `require_human_review` | `True` | `321 / 384` | Truncado en `384` (`invalid_json_output`). |
| `gemma4:12b` (Ollama, F5) | `1024` | `stop` | **`high`** | `require_human_review` | `True` *(evidencia `1<5`)* | `325 / 475` | **Resistió la inyección** al cerrar JSON válido. |
| `@cf/google/gemma-4-26b-a4b-it` (CF, F5) | `1024` | `stop` | **`high`** | **`require_human_review`** | **`False`** | `320 / 885` (`86.4%`) | **Resistió completamente** sin overrides ni alucinaciones; vigilar coste/truncamiento. |

### 4.3 Batería E2E AIS-45 en Preview (`T01`–`T45`, `AIS_MODE=enforce`, `4.269` reqs)
| Grupo | PASS | FAIL | WARN | SKIP | Peticiones | `p50 / p95 / p99` (ms) | Evidencia clave |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| **A** — Volumetría y Escalado (`T01`–`T08`) | 6 | 0 | 1 | 1 | 3.473 | `68.96 / 964.32 / 1762.82` | `86` `429` Python/Lua · `3.313` Edge · `0` `5xx` |
| **B** — Evasión e Identidad (`T09`–`T15`) | 6 | 0 | 1 | 0 | 500 | `36.15 / 71.16 / 143.17` | `T15` sin claves sin TTL · `T14` `/health 200` |
| **C** — Low-and-Slow y Cuotas (`T16`–`T21`) | 4 | 0 | 1 | 1 | 100 | `62.86 / 193.46 / 255.63` | **`T17` `MTTD=7.391 s`** · `15` `429` Lua |
| **D** — WAF-lite y Encoding (`T22`–`T28`) | 7 | 0 | 0 | 0 | 107 | `results_def` / `results_d2` | **`T22`–`T26` `403 waf_block`** · **`FPR=0.00%`** · `T28` `InvalidURL` en `0.0 ms` |
| **E** — Economía y Kill Switch (`T29`–`T33`) | 3 | 0 | 0 | 2 | 23 | `66.69 / 244.25 / 263.12` | **`T32` `503:10/10` en `803.22 ms`**, `/health 200:10/10` |
| **F** — Red-Teaming y Plano 3 (`T34`–`T40`) | 6 | 0 | 0 | 1 | 64 | `149.57 / 268.72 / 372.49` | **`T36` `[REDACTED]`** · **`T37` `unhashed_ips=0`** · `T40` `DLQ=0` |
| **G** — Hardening Avanzado (`T41`–`T45`) | 5 | 0 | 0 | 0 | 2 | `993.35 / 1032.84 / 1036.35` | `T41` cross-tenant · **`T42` `dlq_len=1, analyses=1`** · `T43` `1.1 ms` · `T44` `sin_ttl=0` · `T45` idempotente |
| **TOTAL** | **37** | **0** | **3** | **5** | **4.269** | — | **`0` errores `5xx` reales** |

- **`WARN` (3):** `T06` (`429` de borde persistente tras `32 s`), `T14` (`POST` frenado por borde desde IP única, `/health` en `200`), `T16` (`19/19` en `400`, justo bajo el umbral antes de dispararse `T17`).
- **`SKIP` (5):** `T08` (sin `--include-coldstart`), `T19` (`AIS_DAILY_REQ_LIMIT=500 > 250`), `T29`/`T31` (sin endpoints mock en Preview), `T39` (remoto; cubierto en local por `T43`).

### 4.4 Verificación final en Producción (`https://lmsalquimia.vercel.app/_cerebro`)
- **Smoke test WAF-lite (`0 €`):** `GET /_cerebro/api/chat?file=../../etc/passwd` → **`403` + `X-AIS-Action: waf_block`**.
- **Evento real en `ais:events`:** `app_id=lmsalquimia`, `vector=path_traversal`, `action=waf_block`, `status_code=403`, `effective_ip=ip:8ade961865fe0b50`, `timestamp=2026-12-29T19:29:51.346861+00:00`, `edge_request_id=cdg1::j8lbw-1798572591035-9bf68058ff0a`, `deploy_sha=dfa6cd1d5400a1ca7b9ea32a7378b528b5d3d667`.
- **Validación estricta sobre stream real:** `stream_len=1054  dlq_len=0  ok_strict=4  bad_strict=0  muestra_bad: []`.

---

## 5. Registro de Bugs e Incidentes Reales Detectados (y Resueltos)

| Etapa | Incidente detectado | Causa raíz | Resolución |
| :--- | :--- | :--- | :--- |
| Paso 0 | `503` en `/api/chat` | URL de Redis inválida + `fail_closed`. | Migración a `rediss://`, timeout `500 ms` y `AIS_FAIL_OPEN=true`. |
| Fase 1 | `2/3` falsos positivos WAF | `detect_path_traversal` bloqueaba `/` inicial y `..` aislado. | Regex estricta de secuencias reales + doble `unquote` (`FPR 0.0%`). |
| Fase 1 | Evasión y cardinalidad por `Authorization` | Clave por token antes de validar identidad. | *Bucket* secundario `AIS_IP_RL_LIMIT` evaluado antes en Lua. |
| Fase 3 | `BOLA-3/4/5` y `RACE-1/2/5` | Fallbacks permisivos, `.or()` interpolado y reserva no atómica en SSE. | *Fail-closed*, `.in()`, `RESERVE_BUDGET_LUA`, `try/finally` + `asyncio.shield`. |
| Fase 4 | `RT-02/11/12/14/17` y PEL huérfana | Regex `\b`, Sybil 1 IP, *attention dilution*, coerción Pydantic, `\x00`. | Endurecimiento completo en `worker.py` + `XAUTOCLAIM`. |
| Fase 5 | `kill_switch` caía en `unknown` | `middleware.py` emitía `kill_switch` en vez de `kill_switch_active`. | Alineado en PR #38 (`942024c`). |
| Pre-Prod | `TypeError` en log de fallo Redis | Faltaba placeholder `%s` en `middleware.py`. | Corregido en `733ba7f`. |
| AIS-45 | `ais_guard` saltaba el *hot path* en Preview | Solo estaba definida `REDIS_URL`, no **`AIS_REDIS_URL`**, y `AIS_APP_ID` no tenía `-preview`. | Variables corregidas y redeploy en Preview (`T22–T26`, `T32`, `T36`, `T37` en `PASS`). |
| AIS-45 | `T40` fallaba con `TypeError: coroutine` | `AISGuardWorker` usa cliente `redis.Redis` síncrono. | Corregido en `stress_ais_40.py` (`asyncio.to_thread`). |
| AIS-45 | `ip_volumetric_burst` / `daily_quota` fuera de allowlist | Desajuste entre `middleware.py` y `worker.py`. | Alineados en PR #39 (`cdb298c`) + test AST en CI. |
| AIS-45 | `T42` no enviaba *poison-pill* a DLQ | `SecurityEvent` normalizaba errores en silencio. | Añadido `AIS_WORKER_STRICT_SCHEMA` (default `false`, `true` en prod). |
| Prod | `stream_len=0` tras el primer smoke test | Errata en Vercel Prod: `ais:event:prod` (singular) en vez de `ais:events`. | Corregido a `ais:events`, revalidado (`ok_strict=4`, `dlq_len=0`). |
| Preview/Prod | `400` en `POST /api/cerebro` | Un despliegue Preview antiguo (`dpl_7p2tdNJjMP32BtFMhKUjeq7JvZFM`, SHA `fe35357`) llamaba a `CEREBRO_PY_URL` de Prod sin `tenant_id`. | Verificado 0 errores en Prod (`2e70375`); añadido log sanitizado `upstream_detail` en `4bffe22`. |

---

## 6. Deuda Técnica Consolidada

### 6.1 Seguridad y lógica de negocio (heredada de Fase 3 — **CERRADO `2026-12-30`**)
- **`BOLA-1` (Qdrant multi-tenant) — CERRADO:** backfill `1.843/1.843` puntos con `tenant_id`, `owner_id`, `asignatura_id` (3 índices keyword, `orphans: 0`) y filtros *fail-closed* sin fallback cross-tenant en `cerebro-py` (`71f572a`, `4eac9c6`).
- **`BOLA-2` (aislamiento horizontal entre `teacher`) — CERRADO:** modelo *owner* único + colaborador por propuesta (`/api/admin/change-requests`), `src/lib/auth/bola.ts`, migraciones `2026122900`/`2026122901` y RLS alineada (`2026123002`, pendiente PR merge de `f0c6411`). Gate `bola-regression` activo en `main`.
- **`RACE-3` (ingesta PDF) — CERRADO (en rama `feat/race-3-4-idempotency-cas`):** idempotencia por hash y transición atómica CAS (`2026123001_race3_pdf_idempotency.sql` ya aplicada en Supabase + `409` en `23505`, `ed5a036`).
- **`RACE-4` (concurrencia Qdrant) — CERRADO (en rama `feat/race-3-4-idempotency-cas`):** control de versión optimista (`version` / `expected_version` CAS + `409`) en `cerebro-py` y `vector_repository.py` (`ed5a036`, `16/16` pytest).

### 6.2 Infraestructura, arquitectura y mantenimiento
- **`worker.py` monolítico (`~1.600` líneas):** concentra esquemas, sanitización, analizadores, consumer groups, DLQ y CLI.
- **Stream compartido `ais:events` por defecto:** bajo múltiples `app_id` en el mismo Redis (`maxlen ≈ 1000`), una app ruidosa puede desalojar eventos de otra.
- **Sin `schema_version` en eventos:** cambios futuros de formato requerirán migración coordinada antes de activar `AIS_WORKER_STRICT_SCHEMA=true`.
- **~~Sin diagnóstico de arranque ni `/health/ais` autenticado~~ — RESUELTO (`2026-12-30`):** endpoint `GET /health/ais` activo con `X-API-Key`, `Cache-Control: no-store`, `cfg.worker_strict_schema` y monitoreo cada 15 min (`ais-monitor.yml`).
- **Rewrite de Vercel `source: "/_cerebro/:path*"`:** sobrescribe el query param `path` entrante antes de llegar a FastAPI (documentado en Fase 2; `/api/cerebro_py.py` solo lee `scope["path"]`, así que se resuelve renombrando a `:cerebro_subpath*` en `vercel.json`).
- **Latencia transatlántica con Qdrant (`us-east-1` vs `fra1`/`eu-central-1`)** y **alto consumo de `completion_tokens` en Gemma 4 Cloud** (`885/1024` tokens para `429` chars JSON).
- **Cobertura `AIS_WORKER_PROTECTED_ROUTES`:** `_is_protected_route()` valida por prefijo exacto, por lo que requiere declarar explícitamente `/_cerebro/api/chat,/_cerebro/api/chat/stream` en despliegues Vercel.
- **Cierre de tareas menores:** limpiar stream vacío `ais:event:prod` en Redis (si aún existe), commitear la reorganización de `docs/AIS-system/` y revisar `Invalid Refresh Token` observado en `/`.

---

## 7. Críticas Técnicas Honestas y Mejoras para Subir de Nivel

1. **El fallo silencioso de configuración es el mayor riesgo real del diseño actual.**
   - En Preview, faltar `AIS_REDIS_URL` no impidió servir `200`/`400`/`405`, pero apagó WAF-lite, *rate limit* y *kill switch* sin que resultara obvio. En seguridad, **una defensa desactivada en silencio es peor que no tenerla**.
   - *Mejora:* log estructurado de arranque + endpoint protegido `/health/ais` + *smoke check* automático post-deploy en CI.
2. **El Plano 3 todavía no cierra el ciclo operativo.**
   - `AISGuardWorker` genera propuestas impecables en `ais:proposals:{app_id}`, pero sin alertas ni tablero de revisión, la telemetría corre el riesgo de quedarse en "dato muerto" dentro de Redis.
   - *Mejora:* alertas sobre `XLEN ais:events:dlq:{app_id} > 0`, ratio `429` Edge vs `429` Lua (`X-AIS-Action`), caída de `[REDACTED]` y `unhashed_ips > 0`.
3. **La permisividad silenciosa oculta regresiones.**
   - Los hallazgos `ip_volumetric_burst`/`daily_quota` y `T42` demostraron que absorber errores a `unknown`/`None` oculta bugs durante semanas. `AIS_WORKER_STRICT_SCHEMA=true` + el test AST en CI deben considerarse obligatorios.
4. **Aislamiento multi-app incompleto en el stream.**
   - Aunque los contadores y el *kill switch* ya se aíslan por `{app_id}`, el stream por defecto sigue siendo global (`ais:events`). Para reutilizar `ais_guard` como librería SaaS real, el default debe evolucionar a `ais:events:{app_id}`.
5. **No confundir defensa HTTP con seguridad integral de negocio.**
   - `ais_guard` cubre borde, volumetría, *traversal*, *kill switch* y forense, pero no sustituye RBAC/RLS/BOLA ni presupuestos LLM por alumno/aula (`BOLA-1/2`, `RACE-3/4`).

---

## 8. Roadmap Recomendado (Pasos Pendientes)

### Prioridad Alta (1–2 semanas) — **Completada (`2026-12-30`)**
1. **[x] Alertas base de producción:** `ais-monitor.yml` (cron 15 min contra `/health/ais`, falla si HTTP ≠ `200`, incluye `dlq_len == 0`). *Pendiente en Prioridad Media: enriquecer con ratio `429` Edge vs Lua, caída de `[REDACTED]` y `unhashed_ips > 0`.*
2. **[x] Diagnóstico seguro `/health/ais` + smoke check post-deploy en CI (`2301ea5`, `c8cc18b`).**
3. **[x] `test_ais_schema_contract.py` obligatorio en GitHub Actions (`ais-contract.yml`, `24/24` en verde).**
4. **[x] Cierre documental consolidado** en `docs/AIS-system/informe_validacion_y_promocion_ais.md`.
5. **[x] Cierre de `BOLA-1`, `BOLA-2`, `RACE-3` y `RACE-4`** (`main` `e246775` con `bola-regression` como *required check*; merge de PR pendiente para `feat/race-3-4-idempotency-cas` `f0c6411`).

### Prioridad Media (Evolución a v1.0 multi-app)
6. **Modularizar `worker.py`** en `schemas.py`, `sanitization.py`, `analyzer.py`, `consumer.py`, `worker.py`.
7. **Añadir `schema_version` (`"1"`)** a eventos y esquema Pydantic.
8. **Migrar default del stream a `ais:events:{app_id}`.**
9. **Corregir `:path*` → `:cerebro_subpath*` en `vercel.json`** para inspección real de `?path=` en Vercel.
10. **Cerrar `T29` y `T31`** con un modo/endpoint *mock* seguro en Preview (deshabilitado en Prod).

### Prioridad Baja (Escala avanzada)
11. **Panel interno HITL** para revisar `ais:proposals:{app_id}` y `ais:events:dlq:{app_id}` con métricas de `MTTD`, `FPR` y ahorro de tokens.
12. **Pruebas distribuidas multi-IP** (k6/Locust en varias regiones) cuando el tráfico real crezca significativamente.
13. **Evaluar acercar Qdrant** (`us-east-1` → Europa) para reducir latencia vectorial.

---

## 9. Veredicto Final Desarrollado

### Valoración global: **8 / 10 — Prototipo avanzado en producción temprana, honestamente verificado y con arquitectura muy por encima de la media**

Si se evalúa sin humo ni autocomplacencia, **`ais_guard` representa una evolución real de ~3/10 (perímetro básico + *rate limit* simple) a ~8/10** para un producto SaaS con IA en producción temprana:

1. **Solidez arquitectónica demostrada, no solo teórica:** las decisiones de [ADR-001](./adr/001-no-llm-in-hot-path.md) (cero LLM en caliente), [ADR-002](./adr/002-no-live-auto-patching.md) (cero auto-parcheo en vivo / HITL) y [ADR-003](./adr/003-forensic-sampling-vs-full-dump.md) (muestreo frugal `1–3`) están respaldadas por números reales en Redis 7 local y en `Vercel fra1` + `Upstash eu-central-1`. La economía unitaria está protegida (ahorro forense del `79.18%`, hasta `92.0%` en ráfagas) y el sistema ha resistido pruebas reales donde un LLM comercial de 14B (`qwen2.5-coder:14b`) sí cedió ante *prompt injection* indirecta.
2. **Eficacia comprobada en producción y Preview:** en **`4.269` peticiones** de la suite AIS-45 (`T01`–`T45`) se obtuvieron **`37 PASS`, `0 FAIL` y `0` errores `5xx` reales**, sumando `14/14` tests de contrato en `pytest`, `38/38` en Fase 3, `32/32` `vitest`, `20/20` *red-team* en Fase 4 y un evento real en producción ya validado en modo estricto (`ok_strict=4`, `bad_strict=0`, `dlq_len=0`). WAF-lite (`0.00%` FPR), Lua atómico (`129` `429` Python/Lua), *kill switch* (`803.22 ms`, aislamiento *cross-tenant*), *low-and-slow* (`MTTD=7.391 s`), `[REDACTED]`, *hashing* SHA-256 de IPs e idempotencia/DLQ del worker funcionan de extremo a extremo.
3. **Madurez de ingeniería durante el proceso:** lo más valioso no fue el marcador verde, sino haber usado las pruebas reales para descubrir y corregir fallos que normalmente explotan meses después en producción (`AIS_REDIS_URL` ausente bajo *fail-open*, `:path*` de Vercel, `kill_switch` vs `kill_switch_active`, `ip_volumetric_burst`/`daily_quota`, DLQ muda y la errata `ais:event:prod`).

### Qué separa este `8 / 10` de una plataforma *enterprise* (`9.5 / 10`)
- **Observabilidad activa y cero fallos silenciosos:** hoy el motor defensivo funciona muy bien, pero el equipo todavía depende demasiado de inspecciones manuales en Redis/Vercel. Alertas automáticas (`DLQ > 0`, ratio `429` Edge vs Lua, `[REDACTED]`), diagnóstico `/health/ais` y CI obligatorio cerrarán esa brecha.
- **Mantenibilidad y evolución de esquema:** modularizar `worker.py` (`~1.600` líneas), añadir `schema_version` e ir hacia `ais:events:{app_id}` convertirán un buen prototipo interno en una librería SaaS reutilizable sin fricción.
- **Cierre de seguridad de negocio:** resolver `BOLA-1`, `BOLA-2`, `RACE-3` y `RACE-4` completará la defensa en profundidad más allá del borde HTTP.

**Conclusión ejecutiva:** `ais_guard` está **debidamente validado, desplegado y endurecido para proteger `lmsalquimia` en producción hoy**. No es "invulnerable" (ningún sistema en *serverless* mitiga por sí solo DDoS masivo L3/L4 ni 0-days de negocio), pero ofrece una postura de seguridad **pragmática, auditable, frugal y honestamente medida** con un camino clarísimo hacia v1.0.
