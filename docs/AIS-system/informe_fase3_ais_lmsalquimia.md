# Informe Técnico — Fase 3: Pruebas BOLA/IDOR, *Race Conditions* Atómicas, Cancelación SSE y Trazabilidad Externa Unificada (`trace_id`)

> **Investigación AIS · Piloto `lmsalquimia` (Entorno Preview aislado + Docker Redis 7 local)**
>
> **Rama / Commit:** `feat/ais-fase3-bola-races-tracing` (`1b2d445`)
>
> **Deployment Preview:** `dpl_2VQMXdFRKaTtDuuzRcn3quTrd7jq` (`https://lmsalquimia-jaeyckom0-kiwioner1.vercel.app`)
>
> **Fecha UTC de ejecución (Run G):** `2026-12-28T22:44:10Z` → `2026-12-28T22:44:47Z`
>
> **Aislamiento de telemetría:** `AIS_APP_ID=lmsalquimia_fase3` · Proveedor Redis: Upstash (`rediss://`) · **0 tokens LLM consumidos**

Este informe consolida los resultados verificados de la **Fase 3** del prototipo AIS adaptado para **lmsalquimia**, ejecutada en local (`pytest` + `vitest`), contra **`redis:7-alpine` real en Docker (`11/11 passed`)**, y en **Vercel Preview** mediante [bench_fase3.py](file:///C:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/benchmarks/bench_fase3.py).

---

## 1. Resumen Ejecutivo y Validación Previa

| Entorno / Suite | Resultado | Detalle clave |
| :--- | :---: | :--- |
| **`pytest` local (unitarias + regresiones F2/F3)** | **`38/38 passed`** | `test_ais_fase3_bola_and_tracing.py` (`9/9`, incl. fuga de `pre_reservation`), `test_ais_fase2_lua_and_budget.py`, `test_ais_guard_and_vercel_entrypoint.py` |
| **`vitest` BFF y aislamiento horizontal** | **`32/32 passed`** | `ais_fase3_bff_isolation.test.ts` (`5/5`), `student_horizontal_isolation.test.ts` (`5/5`), `security_denial_of_wallet.test.ts`, `documents_route.test.ts`, `tarjetas_routes.test.ts` |
| **`npx tsc --noEmit` (Next.js)** | **OK (exit `0`)** | Sin errores de tipos en todo el proyecto |
| **`pytest` contra `redis:7-alpine` real (Docker)** | **`11/11 passed in 3.55s`** | `test_ais_fase3_races_real_redis.py` + regresión `test_ais_fase2_real_redis.py` |
| **Run G en Vercel Preview (`run_g_fase3_enforce`)** | **100% verde** | Correlación `trace_id` `20/20`, WAF `403` redactado, KS `503→200`, `enum_404` (`4` eventos en `6×404`), ráfaga `15×200 + 5×429` exacta |

* **Variables añadidas/actualizadas en Vercel `Preview`:** `AIS_APP_ID=lmsalquimia_fase3`, `AIS_IP_RL_LIMIT=45`, `AIS_EDGE_REQUEST_ID_HEADER=x-vercel-id`, `AIS_HASH_IP_IN_EVENTS=true`, `AIS_DEPLOY_SHA=1b2d445`. *(En `Production` se mantuvo `AIS_APP_ID=lmsalquimia` y ninguna de las 3 nuevas variables existe en `Production`.)*
* **Artefacto crudo:** `benchmarks/results/results_fase3_run_g_fase3_enforce.json`.

> **Veredicto hacia Fase 4:** **GO.** Los objetivos de Fase 3 quedaron demostrados tanto en concurrencia real (Docker Redis 7) como en Vercel Preview: cero carreras en cuotas LLM y `bulkhead` (`15×200 + 5×429` exactos), liberación garantizada de reservas ante cancelación SSE o error previo a LLM, redacción efectiva de secretos en `ais:events`, IP hasheada en stream y correlación unificada `trace_id` ↔ HTTP ↔ `ais:events` ↔ `x-vercel-id` ↔ `deploy_sha` ↔ `LangfuseObserver`.

---

## 2. Cobertura de Hallazgos: Parcheados vs. ADRs Pendientes

### Parches aplicados (sin cambios de esquema ni re-indexado Qdrant)

| ID | Capa | Cambio aplicado | Verificación |
| :--- | :--- | :--- | :--- |
| **`BOLA-3`** | `src/app/api/jobs/route.ts` | `resolveJobUserId()` estrictamente *fail-closed* (eliminado fallback a `ADMIN_AUTH_USER_ID` / `listUsers()[0]`). | `vitest` (`500` fail-closed si `userId` vacío) |
| **`BOLA-4`** | `src/app/api/storage/view/route.ts` | `sanitizeS3Key()` rechaza `,`, `(`, `)`; sustituido `.or(...)` por `.in("url", [s3Uri, key])`. | `vitest` (`400` ante caracteres de filtro) + Preview (`401` sin sesión) |
| **`BOLA-5`** | `cerebro/route.ts`, `observability.py`, `chat_service.py` | Confirmado que `cerebro` rechaza `userId` forjado (`400` Zod estricto) y `chat_service` no lee memoria por `sessionId`. Sal por usuario (`sha256(f"{user_id}:{session_id}")[:16]`) en telemetría/logs. | `vitest` + `pytest` |
| **`RACE-1`** | `cerebro-py/services/llm_budget.py` | `reserve()` migrado a script Lua atómico único **`RESERVE_BUDGET_LUA`** (`EVALSHA` → fallback `EVAL` ante `NOSCRIPT`, *check-before-increment*, `EXPIRE` si `TTL == -1`, `KEYS[1..2]` explícitos). | Docker Redis 7 (`30` reservas concurrentes, `soft_block_anonymous` exacto, `TTL > 0`) |
| **`RACE-2`** | `main.py`, `chat_service.py`, `llm_router.py` | Reserva previa antes de `StreamingResponse` en `/api/chat/stream` → devuelve **HTTP `429`** real (no `200` SSE). `try...finally` externo + transferencia de propiedad *exactamente una vez* + `asyncio.shield` en `reconcile()`. | Docker Redis 7 (`CancelledError` libera reserva) + `pytest` (fuga en fallo de retrieval corregida) |
| **`RACE-5`** | `ais_guard/middleware.py` | `pipeline(transaction=True)` explícito en `_record_404` y `_check_sliding_window`. | Docker Redis 7 (`10` concurrentes → `1..10`) + Preview (`6×404` → `4` eventos exactos) |
| **`TRC-1..6`** | `ais_guard`, `main.py`, `observability.py`, `cerebroClient.ts`, `cerebro/route.ts` | `X-Trace-Id` unificado (fallback `X-Correlation-Id`), sanitizado con `^[A-Za-z0-9_-]{1,64}$`, devuelto en `200`/`401`/`403`/`429`/`503`/`fail_closed`; `AIS_DEPLOY_SHA`, `AIS_EDGE_REQUEST_ID_HEADER`, `AIS_HASH_IP_IN_EVENTS`; redacción de `x-api-key`/`api_key`/`apikey`/`token`/`secret`; `normalize_langfuse_trace_id()` (`32-hex` / UUID + `metadata.ais_trace_id`) y IDs hasheados. | `pytest` + `vitest` + **Run G Preview** |

### Hallazgos documentados como ADRs pendientes de decisión de producto
* **`BOLA-1` (Qdrant multi-tenant):** los filtros de búsqueda/mutación en `vector_repository.py` no incluyen `user_id`/`tenant_id` (hoy dependen de la frontera M2M y RBAC del BFF).
* **`BOLA-2` (aislamiento horizontal entre `teacher`):** `/api/admin/documents` y `/api/admin/tarjetas` validan rol (`admin`/`teacher`) sin `owner_id` por documento; requiere decidir si el catálogo docente es compartido o privado por profesor.
* **`RACE-3` (ingesta PDF):** `action=structure` y `runLocalPdfJob` siguen usando `DELETE` + `INSERT`, aunque ya se verificó compatibilidad directa con la RPC transaccional `nutricionista.replace_document_cards` (sin cambios de esquema).
* **`RACE-4` (concurrencia Qdrant):** sin versionado optimista entre `set-estado` e `index-document`/`delete-document`.

---

## 3. Resultados Verificados en Vivo — Run G (`Preview`, `AIS_APP_ID=lmsalquimia_fase3`)

### 3.1. `trace_correlation` (pausa `4.5 s` entre peticiones)

| Caso | HTTP | Latencia | `X-Trace-Id` devuelto | Verificación clave |
| :--- | :---: | :---: | :--- | :--- |
| `valid_custom_x_trace_id` | `200` | `1877.21 ms` *(cold)* | `f3_trace_66b094827955` | **`exact_match: true`** |
| `fallback_x_correlation_id` | `200` | **`248.57 ms`** *(warm)* | `f3_corr_ea127a68be30` | **`exact_match: true`** |
| `oversized_x_trace_id_regenerated` (`73` chars) | `200` | `255.24 ms` | `baf69db6-1a6c-4f9e-8499-b9ffb4e08f2b` | **`regenerated_valid: true`** |
| `invalid_chars_x_trace_id_regenerated` (`"f3 bad;drop"`) | `200` | `269.72 ms` | `3711b5c2-7a13-4690-b22f-4a0ccc16543b` | **`regenerated_valid: true`** |
| `waf_403_trace_and_redaction` (`?file=../../etc/hosts&api_key=...&token=...`) | **`403`** | **`243.36 ms`** | `f3_waf_ec4c074ef94e` | `X-AIS-Action: waf_block` · **`exact_match: true`** |

**Comprobación forense en `ais:events` para `waf_403`:**
* `event_found: true` · `trace_id_exact: true`
* `deploy_sha_observed: "1b2d445"` · **`deploy_sha_matches: true`**
* `edge_request_id_present: true` (`"cdg1::2lnlf-1798497872248-d0f631014cd4"`)
* **`ip_is_hashed: true`** · **`api_key_redacted: true`** · **`token_redacted: true`**

> **Nota técnica real de Vercel (`x-vercel-id`):** dentro de FastAPI, la cabecera entrante `x-vercel-id` contiene el formato `cdg1::2lnlf-1798497872248-d0f631014cd4`, mientras que la respuesta HTTP añade el salto de región `iad1::` (`cdg1::iad1::2lnlf-1798497872248-d0f631014cd4`). Ambos comparten exactamente el mismo identificador único (`2lnlf-1798497872248-d0f631014cd4`), permitiendo correlación forense 1:1 en logs de Vercel.

### 3.2. `bff_negative` (Next.js BFF sin sesión real)

| Caso | HTTP | Latencia | `X-Trace-Id` devuelto | Resultado |
| :--- | :---: | :---: | :--- | :--- |
| `POST /api/cerebro` (sin sesión + `userId` forjado) | **`401`** | `1135.51 ms` | `f3_bff_948e3fab91c5` | **Match exacto en BFF** |
| `GET /api/storage/view?key=a,b(c)` (sin sesión) | **`401`** | `793.09 ms` | `null` *(ruta no parcheada para header)* | Bloqueado antes de tocar S3/Supabase |

### 3.3. `kill_switch_trace` (`SET ais:killswitch:lmsalquimia_fase3 "bench_fase3" EX 6`)

| Estado | HTTP | Latencia | `X-AIS-Action` | `Retry-After` | `X-Trace-Id` |
| :--- | :---: | :---: | :--- | :---: | :--- |
| Bloqueado (KS activo) | **`503`** | `349.95 ms` | `kill_switch_active` | `6` | `f3_ks_74ae57d7593b` (`exact_match: true`) |
| Recuperado (tras `7 s`) | **`200`** | `361.38 ms` | `None` | `None` | `f3_ks_74ae57d7593b_ok` |

* **En `ais:events`:** `event_found: true`, `trace_id_exact: true`, `edge_request_id_present: true`, `deploy_sha_observed: "1b2d445"` (`deploy_sha_matches: true`).

### 3.4. `concurrent_enum_and_burst` (concurrencia real en Preview)

| Prueba | Solicitudes | Códigos HTTP | Correlación `trace_id` / `ais:events` |
| :--- | :---: | :--- | :--- |
| **`enum_404`** (`Bearer f3-enum`) | `6` concurrentes | **`404: 6`** | **`enum_events_count: 4`** (exacto: peticiones #3, #4, #5 y #6 sobre umbral `3`) |
| **`burst_race`** (`Bearer f3-race`, `RL_LIMIT=15`) | `20` concurrentes | **`200: 15`, `429: 5`** | **`exact_trace_id_matches: 20/20`** · **`correlated_429_events_in_stream: 5/5`** |

---

## 4. Checklist de Cierre antes de Fase 4

- [ ] **Reactivar Vercel Authentication** en **Preview** (`Settings → Deployment Protection`) tras finalizar Run G.
- [ ] **Recordar nota serverless de `asyncio.shield`:** en Vercel Python, una desconexión abrupta con destrucción del loop podría interrumpir la conciliación en `finally`; el riesgo queda acotado al TTL diario y mitigado por `RESERVE_BUDGET_LUA`.
- [ ] **Decidir en PR futuro:** si `teacher` comparte catálogo (`BOLA-2`), si se añade `tenant_id` a Qdrant (`BOLA-1`), y si se migran `action=structure`/`runLocalPdfJob` a `replace_document_cards` (`RACE-3`).
- [ ] **Solución `vercel.json` (`:path*`):** sigue aislada fuera de este commit para mantener el diff mínimo; aplicar si se desea inspeccionar `?path=` literal en vivo.

> **Decisión:** **GO** hacia **Fase 4** (`AISGuardWorker` real fuera de serverless leyendo `rediss://`, muestreo frugal `1–3`, contrato Pydantic con `auto_apply: false` y *Red-Teaming* contra el propio AIS: *prompt injection* indirecta en telemetría y envenenamiento/autoinmunidad).
