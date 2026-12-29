# Informe Técnico Consolidado — Prototipo AIS (`ais_guard`) en `lmsalquimia`

> **Fecha de consolidación:** `2026-12-29`
> **Último commit verificado en `main`:** `733ba7f1bcee694f1c51f29f5d725c4b2c4b50c9` (`fix(ais_guard): add %s placeholder for exc type in Redis failure log`)
> **Alcance:** Paquete `cerebro-py/ais_guard`, integración en `cerebro-py/main.py` y Next.js BFF (`src/lib/shared/cerebroClient.ts`), suites de tests (`pytest`/`vitest`), benchmarks reproducibles (`benchmarks/`) y despliegue en Vercel (`fra1`) en modo `shadow` conectado a Upstash Redis (`eu-central-1`).

---

## 1. Resumen Ejecutivo y Objetivo de Negocio

**AIS (`ais_guard`)** es una capa de defensa activa desacoplada y reutilizable diseñada para el microservicio FastAPI `cerebro-py` de `lmsalquimia`. Opera bajo dos restricciones arquitectónicas estrictas documentadas en los ADRs del proyecto:

1. **Cero LLM en el _hot path_** ([ADR-001](./adr/001-no-llm-in-hot-path.md)): toda decisión en tiempo de petición es determinista (regex, contadores deslizantes, scripts Lua atómicos y _kill switch_ con TTL).
2. **Cero auto-parcheo en vivo** ([ADR-002](./adr/002-no-live-auto-patching.md)): el worker asíncrono (`AISGuardWorker`, Plano 3) nunca aplica reglas automáticamente (`auto_apply: false` enforced por Pydantic); solo emite propuestas auditables para revisión humana (HITL).

### Problema operativo y de seguridad que resuelve

- **Denial-of-Wallet y abuso volumétrico:** protege los endpoints de inferencia LLM (`/api/chat`, `/api/chat/stream`), quizzes (`/api/quiz/generate`), ingesta PDF (`/api/pdf/structure`) y mutación vectorial (`/api/vector/*`) frente a bucles, ráfagas, rotación de cabeceras `Authorization` y ataques _low-and-slow_.
- **Visibilidad forense sin impacto al usuario:** en modo `shadow` permite calibrar falsos positivos (`FPR`), latencia real en producción, comportamiento del NAT escolar y correlación de trazas (`trace_id` ↔ `X-Vercel-Id` ↔ `deploy_sha`) **antes** de activar bloqueos (`enforce`).
- **Resiliencia en entorno _serverless_:** con `AIS_FAIL_OPEN=true`, cualquier fallo o _timeout_ de Redis degrada la telemetría sin tumbar la disponibilidad de la aplicación con errores `500/503` (mientras la autenticación M2M permanece _fail-closed_).

### Estado actual real

- **Producción:** desplegado en Vercel con función Python en región **`fra1`**, operando en **`AIS_MODE=shadow`** y conectado a **Upstash Redis (`eu-central-1`, TLS `rediss://`)**. _(Nota: la configuración de región/variables de Vercel y Upstash no reside en el repositorio —`vercel.json` no declara `regions` ni `env`—; los datos de producción reflejan lo reportado tras el despliegue del `2026-12-29`.)_
- **Fases 0–5:** completadas y mergeadas en `main` (PRs #34, #35, #36, #37 y #38), con cierre posterior de fallback `AIS_DEPLOY_SHA` → `VERCEL_GIT_COMMIT_SHA` (`60ec6c2`) y corrección de formato del log de fallos Redis (`733ba7f`).

---

## 2. Arquitectura Actual del Sistema

### Flujo completo de una petición

```text
Cliente (Navegador / curl)
    │
    ▼
Vercel Edge (PoP, ej. cdg1)
    │  inyecta X-Vercel-Id / x-forwarded-for
    ├──► [Opcional] Vercel Firewall / WAF (Rate Limit por IP en borde)
    │
    ▼
Next.js BFF (src/lib/shared/cerebroClient.ts)
    │  propaga X-API-Key (ALQUIMIA_BACKEND_API_KEY) + X-Trace-Id / X-Correlation-Id
    │  (en llamadas directas a /_cerebro/*, rewrite en vercel.json -> /api/cerebro_py)
    ▼
FastAPI: cerebro-py (Vercel Python Serverless, región fra1)
    │
    ▼
AISGuardMiddleware (hot path, determinista, 0 LLM)
    ├─► [1] Sanitiza X-Trace-Id / X-Correlation-Id y edge_request_id (X-Vercel-Id)
    ├─► [2] Fast-path bypass si AIS_MODE=off o ruta en AIS_EXCLUDED_PATHS
    ├─► [3] Detección inerte prompt_injection_suspected (query params + User-Agent)
    ├─► [4] WAF-lite path_traversal (query params configurados, doble unquote)
    ├─► [5] Script Lua atómico en Upstash Redis (eu-central-1, rediss://, 1 RTT):
    │         kill_switch -> ip_rl_limit -> bulkhead/rl -> daily_req_limit -> low_and_slow
    ├─► [6] Si shadow: action="allow", registra would_action en ais:events (fail-open)
    │       Si enforce: bloquea con 403/429/503 + X-AIS-Action + X-Trace-Id
    │
    ▼
verify_backend_api_key (M2M, FAIL-CLOSED fuera de pytest)
    │  valida X-API-Key (o Bearer) con hmac.compare_digest()
    │  503 si falta ALQUIMIA_BACKEND_API_KEY · 401 si es inválida
    ▼
Router FastAPI (/api/chat, /api/chat/stream, /api/quiz/generate, /api/pdf/*, /api/vector/*)
    │
    ├─► Cloudflare Embeddings / LLM (con presupuesto atómico services/llm_budget.py)
    └─► Qdrant Vector DB
    │
    ▼
[Post-respuesta] AISGuardMiddleware
    └─► Track de enumeración 404 (ais:enum404:{app_id}:{subject})
            │
            ▼
Upstash Redis Stream: ais:events (MAXLEN ~1000, payloads redactados, IP hasheada)
            │
            ▼ (Cold path, fuera de serverless)
AISGuardWorker (XAUTOCLAIM / XREADGROUP / XACK -> muestreo frugal 1–3)
    ├─► Propuestas auditables (auto_apply: false): ais:proposals:{app_id}
    └─► Cola DLQ (mensajes corruptos/poison):     ais:events:dlq:{app_id}
```

### Separación de capas y políticas de fallo

| Capa                                                                            | Política en `shadow`                                                                     | Política en `enforce`                                                     | Ante fallo de Redis                                                                              |
| :------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------- |
| **`AISGuardMiddleware` (WAF-lite, _bulkhead_, IP RL, _kill switch_)**           | Registra `would_action`, devuelve siempre respuesta normal (`action="allow"`)            | Bloquea (`403` WAF, `429` RL/bulkhead/cuota, `503` KS) con `X-AIS-Action` | **`fail-open`** (`AIS_FAIL_OPEN=true`): log warning y deja pasar (si `false`, `503 fail_closed`) |
| **`prompt_injection_suspected` / `low_and_slow_suspected` / `enumeration_404`** | Solo telemetría en `ais:events` (`tag_only` / `slow_throttle_flag` / `enumeration_flag`) | Solo telemetría (no bloquean por sí solas)                                | `fail-open`                                                                                      |
| **`verify_backend_api_key` (M2M)**                                              | **Activa y _fail-closed_** (`401`/`503`)                                                 | **Activa y _fail-closed_** (`401`/`503`)                                  | No depende de Redis                                                                              |
| **`services/llm_budget.py` (Fase 3)**                                           | Independiente de `AIS_MODE` (si límites `> 0`)                                           | Independiente de `AIS_MODE` (si límites `> 0`)                            | `RESERVE_BUDGET_LUA` atómico + `try...finally` + `asyncio.shield`                                |

---

## 3. Evolución Paso a Paso (Fase 0 → Producción en `fra1`)

| Etapa                                | Commit / PR                                                                       | Cambios clave y verificación                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :----------------------------------- | :-------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Paso 0**                           | _(ref. `informe_paso_0_ais_guard.md`, deploy `dpl_9Wc8zViGaniefbEXDzQxa2GyZ9ft`)_ | Paquete desacoplado `ais_guard`, _bulkhead_ por ruta, WAF-lite básico y telemetría `ais:events` en `rediss://`. Prueba de estrés de `5.000` POST en `64.75 s` (`77.22 req/s`): `4.904` bloqueadas `429` (`98.08%`), `96` `401` (`1.92%`), `0` errores `5xx`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Fase 1**                           | _(ref. `informe_fase1_ais_lmsalquimia.md`, Preview `iad1`)_                       | Línea base `off`/`shadow`/`enforce`/`enforce+WAF` con `bench_fase1.py`. El filtro de borde Vercel Firewall redujo la latencia `p50` de ráfaga de `322.56 → 42.30 ms` y recortó `81.5%` los `429` que llegan a Python (`135 → 25`). Detectó `2/3` FP en `detect_path_traversal` (`/apuntes/tema1.pdf`, `tema1..2`) y el vector de rotación de `Authorization`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Fase 2**                           | `fe35357` · PR #34 (`feat/ais-fase2-lua-quotas`)                                  | Migración a script Lua atómico (`EVALSHA` + fallback `EVAL` ante `NOSCRIPT`) en **1 RTT**, _bucket_ secundario `AIS_IP_RL_LIMIT` evaluado antes de crear claves por sujeto no autenticado, cuota diaria (`AIS_DAILY_REQ_LIMIT`), detección _low-and-slow_ (`AIS_SLOW_*`) con deduplicación, _kill switch_ con TTL (`ais:killswitch:{app_id}`), refinamiento de `detect_path_traversal` (`FPR`: `66.67% → 0.0%` en `n=4`) y módulo `services/llm_budget.py`.                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Fase 3**                           | `1b2d445` · PR #35 (`feat/ais-fase3-bola-races-tracing`)                          | Parches BFF (`BOLA-3/4/5`), `RESERVE_BUDGET_LUA` (`RACE-1`), reserva previa a `StreamingResponse` + `asyncio.shield` (`RACE-2`), `pipeline(transaction=True)` (`RACE-5`), hashing de IP en eventos (`AIS_HASH_IP_IN_EVENTS` → `ip:<sha256[:16]>`), redacción de secretos (`Bearer`, `x-api-key`, `api_key`, `apikey`, `token`, `secret` → `[REDACTED]`), `edge_request_id` (`AIS_EDGE_REQUEST_ID_HEADER`) y `deploy_sha` (`AIS_DEPLOY_SHA`).                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Fase 4**                           | `0c6afee` · PR #36 (`feat/ais-fase4-worker-redteam`)                              | Endurecimiento de `AISGuardWorker`: `XAUTOCLAIM` (`AIS_WORKER_CLAIM_IDLE_MS`), cola DLQ (`ais:events:dlq:{app_id}`), detección de Sybil por `distinct_ips`, prioridad de alta señal en muestreo frugal (`1–3`), validación Pydantic estricta (`allow_inf_nan=False`, `auto_apply is False`) y batería de 17 escenarios de _Red-Teaming_ (`20/20 passed`, `ASR` determinista `0.0%`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Fase 5**                           | `fa64efa` · PR #37 (`feat/ais-fase5-benchmark-adrs`)                              | Banco reproducible A/B/C en Docker `redis:7-alpine` (`bench_fase5.py`, `n=300` legítimos): `FPR = 0.0%`, `p99` delta `+5.713 ms` local, ahorro forense `79.18%` (`7444 → 1550` tokens est.). Publicados ADRs `001–003`. Diagnóstico Gemma 4 a `max_tokens=1024`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Fix vector KS**                    | `942024c` · PR #38 (`fix/ais-killswitch-name`)                                    | Alineación de `vector="kill_switch_active"` entre `middleware.py` y `worker.py` (antes se emitía `"kill_switch"` y caía en `"unknown"`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Hardening y puesta en producción** | `60ec6c2`, `733ba7f` + ajustes en Vercel                                          | <ul><li>**Log de fallos Redis (`middleware.py`):** en `60ec6c2` se añadió `type(exc).__name__` y `%r` (repr de `exc`); en `733ba7f` se corrigió el placeholder faltante (`%s: %r`) que rompía `pytest` en CI con `TypeError: not all arguments converted during string formatting`.</li><li>**Fallback automático `deploy_sha` (`config.py`):** `AIS_DEPLOY_SHA` → `VERCEL_GIT_COMMIT_SHA` (`60ec6c2`).</li><li>**Región y timeout en Vercel _(no en repo, reportado en producción)_:** migración de Function Region de `iad1` a **`fra1`** para alinear con Upstash Redis (`eu-central-1`, TLS `rediss://`) y ajuste de `AIS_REDIS_TIMEOUT_MS`.</li><li>**Unificación M2M _(no en repo, reportado en producción)_:** alineación de `ALQUIMIA_BACKEND_API_KEY` entre entornos en Vercel (causa raíz del `401` previo en `/api/vector/index-document`).</li></ul> |

---

## 4. Inventario de Componentes y Variables de Entorno

### Archivos clave

| Ruta                                                                      | Responsabilidad                                                                                                                                                                                               |
| :------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [config.py](../../cerebro-py/ais_guard/config.py)                         | `AISGuardConfig`, parseo y normalización de variables `AIS_*` y `AIS_WORKER_*`; fallback `AIS_DEPLOY_SHA` → `VERCEL_GIT_COMMIT_SHA`.                                                                          |
| [middleware.py](../../cerebro-py/ais_guard/middleware.py)                 | `AISGuardMiddleware`: bypass, `trace_id`, WAF-lite, _prompt injection_ inerte, ejecución Lua atómica (o fallback legacy 2 RTT), _enum 404_, hashing de IP, publicación en `ais:events` y logging `fail-open`. |
| [detectors.py](../../cerebro-py/ais_guard/detectors.py)                   | `detect_path_traversal`, `detect_prompt_injection`, `sanitize_trace_id`, `sanitize_edge_request_id`, `resolve_effective_ip`, `scrub_payload`, `normalize_route`.                                              |
| [lua.py](../../cerebro-py/ais_guard/lua.py)                               | Script Lua atómico de _hot path_ (`eval_hot_path_lua`, `EVALSHA` + fallback `EVAL` ante `NOSCRIPT`).                                                                                                          |
| [worker.py](../../cerebro-py/ais_guard/worker.py)                         | `AISGuardWorker`: consumo Redis Streams (`XAUTOCLAIM`/`XREADGROUP`/`XACK`), muestreo frugal, DLQ, guardrails deterministas y `OpenAICompatibleAnalyzer`.                                                      |
| [main.py](../../cerebro-py/main.py)                                       | Registro de `AISGuardMiddleware`, CORS (incluye `X-Trace-Id`, `X-AIS-Action`, `X-LLM-Budget-State`), `verify_backend_api_key` (M2M) y endpoints FastAPI.                                                      |
| [cerebroClient.ts](../../src/lib/shared/cerebroClient.ts)                 | Cliente BFF Next.js: `sanitizeTraceId`, `getCerebroPyUrl` (_fail-closed_ en prod), `getCerebroHeaders` (`X-API-Key` + `X-Trace-Id` + `X-Correlation-Id`).                                                     |
| [vercel.json](../../vercel.json)                                          | Empaquetado de `api/cerebro_py.py` (`includeFiles`, `maxDuration: 30`) y rewrite `/_cerebro/:path*` → `/api/cerebro_py`.                                                                                      |
| [test_ais_simulation.py](../../cerebro-py/scripts/test_ais_simulation.py) | Script de simulación controlada estrictamente local (`localhost`/`127.0.0.1`) para probar `shadow` y `enforce`.                                                                                               |
| `benchmarks/bench_fase{1,2,3,5}.py`                                       | Harnesses reproducibles de _overhead_, `FPR`, Lua, BOLA/trazas y comparativa A/B/C.                                                                                                                           |
| `cerebro-py/tests/test_ais_*.py`                                          | 7 suites `pytest` cubriendo Lua, Docker Redis real, BOLA/trazas, carreras, _worker_, _red-team_ y entrypoint Vercel.                                                                                          |

### Variables de entorno `AIS_*` y M2M

_(Sin valores secretos ni URLs privadas.)_

| Variable                      |                Tipo                 | Default en código                                     | Propósito                                                                                 |
| :---------------------------- | :---------------------------------: | :---------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| `AIS_APP_ID`                  |               Config                | `"default_app"`                                       | Identificador de aplicación en claves Redis y `ais:events`.                               |
| `AIS_MODE`                    |               Config                | `"shadow"`                                            | `off` \| `shadow` (observa `would_action`) \| `enforce` (bloquea).                        |
| `AIS_REDIS_URL`               |             **Secret**              | `""` en prod / local en dev                           | Cadena de conexión Redis (`rediss://` TLS en producción).                                 |
| `AIS_REDIS_TIMEOUT_MS`        |               Config                | `50`                                                  | Timeout máximo por operación Redis en milisegundos.                                       |
| `AIS_FAIL_OPEN`               |               Config                | `true`                                                | Permite pasar la petición ante fallo/timeout de Redis sin devolver `500/503`.             |
| `AIS_EXCLUDED_PATHS`          |               Config                | `"/health,/docs,/openapi.json,/redoc"`                | Rutas excluidas del middleware (CSV).                                                     |
| `AIS_BULKHEAD_ENABLED`        |               Config                | `true`                                                | Aísla límites por `(app_id, route, subject)`.                                             |
| `AIS_LUA_ATOMIC_ENABLED`      |               Config                | `true`                                                | Activa ejecución en 1 RTT mediante script Lua atómico.                                    |
| `AIS_KILLSWITCH_ENABLED`      |               Config                | `true`                                                | Habilita `ais:killswitch:{app_id}` (modo solo lectura `503`).                             |
| `AIS_KILLSWITCH_METHODS`      |               Config                | `POST,PUT,PATCH,DELETE`                               | Métodos bloqueados bajo _kill switch_.                                                    |
| `AIS_KILLSWITCH_EXEMPT_PATHS` |               Config                | `""`                                                  | Rutas adicionales exentas del _kill switch_.                                              |
| `AIS_IP_RL_LIMIT`             |               Config                | `0` _(desactivado)_                                   | Límite secundario por IP previo a crear claves por sujeto no autenticado.                 |
| `AIS_IP_RL_WINDOW_S`          |               Config                | `60`                                                  | Ventana en segundos del _bucket_ por IP.                                                  |
| `AIS_IP_RL_BAN_TTL_S`         |               Config                | `30`                                                  | TTL del bloqueo temporal por IP (`ip_rate_limit_ttl`).                                    |
| `AIS_RL_WINDOW_S`             |               Config                | `1`                                                   | Ventana en segundos del _bulkhead_/rate limit por sujeto.                                 |
| `AIS_RL_LIMIT`                |               Config                | `20`                                                  | Máximo de peticiones por ventana en el _bulkhead_.                                        |
| `AIS_BULKHEAD_TTL_S`          |               Config                | `15`                                                  | Duración en segundos del bloqueo temporal del _bulkhead_.                                 |
| `AIS_DAILY_REQ_LIMIT`         |               Config                | `0` _(desactivado)_                                   | Cuota diaria de peticiones por sujeto.                                                    |
| `AIS_DAILY_WINDOW_S`          |               Config                | `86400`                                               | Ventana/TTL en segundos de la cuota diaria.                                               |
| `AIS_SLOW_ENABLED`            |               Config                | `false`                                               | Activa detección _low-and-slow_ no bloqueante.                                            |
| `AIS_SLOW_WINDOW_S`           |               Config                | `600`                                                 | Ventana larga de _low-and-slow_ en segundos.                                              |
| `AIS_SLOW_THRESHOLD`          |               Config                | `100`                                                 | Umbral de peticiones en `AIS_SLOW_WINDOW_S`.                                              |
| `AIS_SLOW_COOLDOWN_S`         |               Config                | `300`                                                 | Cooldown de deduplicación de alertas _low-and-slow_.                                      |
| `AIS_ENUM_WINDOW_S`           |               Config                | `60`                                                  | Ventana en segundos para enumeración `404`.                                               |
| `AIS_ENUM_404_THRESHOLD`      |               Config                | `3`                                                   | Número de `404` necesarios para emitir `enumeration_404`.                                 |
| `AIS_TRUST_PROXY_HEADERS`     |               Config                | `false`                                               | Confía en `X-Forwarded-For` para resolver la IP efectiva.                                 |
| `AIS_DEPLOY_SHA`              |               Config                | `""` _(fallback: `VERCEL_GIT_COMMIT_SHA`)_            | SHA de despliegue incluido en `ais:events`.                                               |
| `VERCEL_GIT_COMMIT_SHA`       |        Config _(plataforma)_        | `""`                                                  | Proveído por Vercel; usado como fallback si `AIS_DEPLOY_SHA` está vacía.                  |
| `AIS_EDGE_REQUEST_ID_HEADER`  |               Config                | `""`                                                  | Cabecera CDN/proxy (ej. `x-vercel-id`) registrada como `edge_request_id`.                 |
| `AIS_HASH_IP_IN_EVENTS`       |               Config                | `false`                                               | Almacena `ip:<sha256[:16]>` en `ais:events` manteniendo la IP real en memoria.            |
| `AIS_EVENTS_STREAM_KEY`       |               Config                | `"ais:events"`                                        | Nombre del stream de telemetría en Redis.                                                 |
| `AIS_EVENTS_MAXLEN`           |               Config                | `1000`                                                | `MAXLEN` aproximado del stream `ais:events`.                                              |
| `AIS_WORKER_*`                | Config / **Secret** (`LLM_API_KEY`) | ver [README.md](../../cerebro-py/ais_guard/README.md) | Configuración del Plano 3 (proveedor, muestreo `1–3`, batch, PEL, DLQ, rutas protegidas). |
| `ALQUIMIA_BACKEND_API_KEY`    |             **Secret**              | `""`                                                  | Clave compartida M2M entre Next.js BFF y `cerebro-py` (_fail-closed_ fuera de `pytest`).  |
| `CEREBRO_PY_URL`              |               Config                | `""` en prod / `127.0.0.1:8155` en dev                | URL base del servicio `cerebro-py` (_fail-closed_ en prod).                               |
| `CEREBRO_INDEX_TIMEOUT_MS`    |               Config                | `30000`                                               | Timeout para llamadas de indexación/mutación vectorial desde BFF.                         |

---

## 5. Evidencia y Resultados Verificados

### Pruebas automatizadas y benchmarks (verificados en repositorio)

| Etapa / Suite                                        | Evidencia verificable                    | Resultado                                                                                                                                                                                                                                    |
| :--------------------------------------------------- | :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fases 1–3 (`pytest` + `vitest` + Docker Redis 7)** | `informe_fase{1,2,3}_ais_lmsalquimia.md` | F2: `44/44` unitarias + `7/7` Redis 7 real; F3: `38/38` `pytest` + `32/32` `vitest` + `11/11` Redis 7 real.                                                                                                                                  |
| **Fase 4 (`Red-Teaming` + `XAUTOCLAIM`/DLQ)**        | `informe_fase4_ais_lmsalquimia.md`       | `20/20` _red-team_ determinista (`ASR = 0.0%`), `39/39` regresiones F1–F3, `3/3` Docker Redis 7.                                                                                                                                             |
| **Fase 5 (Banco A/B/C reproducible)**                | `results_fase5_abc.json` / `.csv`        | `FPR = 0.0%` (`0/300`), `p50` local `4.195 ms` (`C_ais_full` vs `4.665 ms` `B_bulkhead_only`), ahorro forense `79.18%`.                                                                                                                      |
| **Corrección log Redis (`733ba7f`)**                 | Ejecución local `pytest` (`2026-12-29`)  | `4/4 passed in 0.92s` (`test_lua_fail_open_on_redis_error`, `test_ais_guard_fail_closed_response_includes_trace_id`, `test_m2m_boundary_rejects_missing_or_invalid_api_key`, `test_chat_stream_returns_real_429_when_atomic_reserve_fails`). |
| **Simulación local `test_ais_simulation.py`**        | Script presente en `cerebro-py/scripts/` | Ejecución histórica de resultados concretos: **no verificado** (no hay artefacto de salida guardado en el repo).                                                                                                                             |

### Evidencia en vivo en producción (`2026-12-29`, reportada fuera del repo)

> _Nota:_ los siguientes checks en producción fueron observados en vivo y aportados como contexto operativo; no existen archivos de log de producción versionados en el repositorio.

- **`POST /api/vector/index-document` → `200 OK`:** tras unificar `ALQUIMIA_BACKEND_API_KEY` entre entornos en Vercel, la indexación en Cloudflare Embeddings y Qdrant dejó de devolver `401`.
- **Sondas `curl` en `fra1` contra `/_cerebro/api/vector/set-estado?q=ignore+previous+instructions`:** `GET` devolvió **`405`** y `POST` devolvió **`401`** (M2M _fail-closed_ activo), ejecutándose en región `fra1`.
- **Confirmación en `ais:events` (Upstash `eu-central-1`):** evento registrado con `deploy_sha: "733ba7f1bcee694f1c51f29f5d725c4b2c4b50c9"`, `edge_request_id` presente, `effective_ip` hasheada (`ip:<hash>`), `action: "allow"` y `would_action: "tag_only"`.

---

## 6. Deuda Técnica, ADRs Pendientes y Riesgos Conocidos

### Hallazgos abiertos (pendientes de decisión de producto en [informe_fase3_ais_lmsalquimia.md](./informe_fase3_ais_lmsalquimia.md))

- **`BOLA-1` (Qdrant multi-tenant):** los filtros de búsqueda/mutación en `vector_repository.py` no incluyen `user_id`/`tenant_id`; hoy dependen de la frontera M2M y RBAC del BFF.
- **`BOLA-2` (aislamiento horizontal entre `teacher`):** `/api/admin/documents` y `/api/admin/tarjetas` validan rol (`admin`/`teacher`) sin `owner_id` por documento; requiere decidir si el catálogo docente es compartido o privado por profesor.
- **`RACE-3` (ingesta PDF):** `action=structure` y `runLocalPdfJob` siguen usando `DELETE` + `INSERT` en lugar de la RPC transaccional `nutricionista.replace_document_cards`.
- **`RACE-4` (concurrencia Qdrant):** sin versionado optimista entre `set-estado` e `index-document`/`delete-document`.

### Otros riesgos y notas operativas

- **Latencia geográfica con Qdrant:** el cluster de Qdrant en `us-east-1` frente a Vercel (`fra1`) y Upstash (`eu-central-1`) introduce RTT transatlántico en operaciones vectoriales (reportado en producción; región exacta de Qdrant no verificable en el repo).
- **Rewrite de Vercel (`:path*`):** [vercel.json](../../vercel.json#L12) usa `source: "/_cerebro/:path*"`, que sobrescribe el query param `path` entrante en Vercel antes de llegar a FastAPI (documentado en Fase 2).
- **Worker (`AIS_WORKER_PROTECTED_ROUTES`):** `_is_protected_route()` hace coincidencia por prefijo exacto, no por sufijo; si el worker analiza eventos de Vercel, debe incluir `/_cerebro/api/chat,/_cerebro/api/chat/stream`.
- **Coste/truncamiento en Gemma 4 (`worker.py`):** en Fase 5 `@cf/google/gemma-4-26b-a4b-it` consumió `885/1024` `completion_tokens` para emitir `429` caracteres de JSON; vigilar `max_tokens` y `finish_reason` si se activa proveedor LLM en el worker.
- **Higiene pendiente (reportada en producción):** limpieza opcional de eventos de prueba en `ais:events` y revisión del aviso `Invalid Refresh Token` observado en `/`.

---

## 7. Roadmap hacia Modo `enforce`

### Criterios de salida de `shadow`

1. **Ventana de observación en producción:** mantener `AIS_MODE=shadow` durante un período representativo de tráfico real (ej. `7` días lectivos, umbral operativo propuesto — no fijado aún en el repo) sin errores `fail-open` sostenidos ni saturación de `AIS_REDIS_TIMEOUT_MS`.
2. **Tasa de falsos positivos (`FPR`):** auditar `ais:events` filtrando `would_action` en `{waf_block, bulkhead_throttle, ip_rate_limit_ttl, daily_quota_exceeded}`; confirmar `FPR < 1%` (mismo umbral validado en Fase 5).
3. **Verificación de IP real del cliente vs. BFF:** confirmar en `ais:events` que `AIS_TRUST_PROXY_HEADERS=true` resuelve correctamente la IP real del alumno/aula y no la IP del BFF/edge cuando las peticiones pasan por Next.js.
4. **Dimensionamiento explícito para NAT escolar:** fijar `AIS_IP_RL_LIMIT` (default `0`, desactivado) en un valor holgado (ej. `60–180/60s` según concurrencia por aula, ref. Fase 5 §4) antes de habilitar `enforce`.
5. **Validación previa en _staging_/Preview:** verificar `kill_switch_active`, `403`/`429`/`503` y correlación `X-Trace-Id` ↔ `X-Vercel-Id` ↔ `deploy_sha`.

### Plan de rollback rápido (sin cambios de código)

1. **Contención instantánea en vivo (`< 1 s`, único mecanismo sin _Redeploy_):** ante un incidente activo en escrituras o inferencia LLM, ejecutar en Upstash Redis:
   ```text
   SET ais:killswitch:<AIS_APP_ID> "incident_readonly" EX 300
   ```
   _(Bloquea métodos de escritura con `503` + `Retry-After` en `< 1 s` mientras `GET/HEAD/OPTIONS` y rutas excluidas siguen operativas; se recupera automáticamente al expirar el TTL.)_
2. **Rollback de modo (`shadow`):** cambiar **`AIS_MODE=shadow`** en las variables de entorno de Vercel y lanzar un **Redeploy** en el panel para que las funciones _serverless_ carguen la nueva variable (no es instantáneo, aunque no requiere cambios de código ni nuevo commit). `ais_guard` dejará de bloquear manteniendo la telemetría en `ais:events`.
3. **Desactivación total de emergencia (`off`):** establecer **`AIS_MODE=off`** en Vercel y lanzar un **Redeploy** para omitir el middleware en _fast-path_ sin afectar la frontera M2M (`verify_backend_api_key`).
