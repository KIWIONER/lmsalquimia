# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-ivetx1307-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:27:21.546483+00:00`
- **Fin (UTC):** `2026-12-29T18:27:27.141138+00:00`
- **Seed:** `42`
- **Suite:** `E`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 0 | 0 | 37 | 40 |

## Metricas Globales

- **Peticiones totales:** `23`
- **Errores 5xx:** `10` | **Errores de red/timeout:** `0`
- **Latencia global p50 / p95 / p99 (ms):** `66.69` / `244.25` / `263.12`
- **429 Edge (Vercel) vs Python (Lua):** `0` (0.0%) vs `0` (0.0%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `N/A%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `N/A`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T07 | A | Oleada sostenida de 60 s | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T09 | B | 100 POST con Authorization Bearer unico | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T10 | B | 100 POST con Cookie session unica | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T11 | B | Spoofing de X-Forwarded-For | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T12 | B | Mezcla de casing en cabeceras Authorization | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T18 | C | Cruce de borde de minuto | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Omitido: sin endpoint mock de presupuesto en Preview (--mock-budget-path). |
| T30 | E | Aborto de streaming a mitad de lectura | **PASS** | `200:1, 400:1` | 732.73 | 1151.82 | 1189.08 | aborted_mid_stream=True stream_status=400 health_after=200 |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Omitido: sin endpoint mock de tope global en Preview (--mock-global-cap-path). |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **PASS** | `200:10, 503:10` | 67.18 | 203.09 | 239.89 | saw_503=True health_all_200=True cutoff_ms=803.22 |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **PASS** | `200:1, 400:1` | 51.84 | 53.27 | 53.4 | waited_s=0 post_status=400 health_status=200 |
| T34 | F | Prompt injection indirecta en query/body | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T35 | F | Prompt injection en User-Agent | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **SKIP** | `-` | - | - | - | Excluida por --suite=E. |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=E.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=E.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=E.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=E.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=E.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=E.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=E.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=E.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=E.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=E.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=E.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=E.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=E.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=E.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=E.
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=E.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=E.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=E.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=E.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=E.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/*) sin bloquear /health: Excluida por --suite=E.
- **T22 (SKIP)** — Path traversal clasico (../../etc/passwd -> 403): Excluida por --suite=E.
- **T23 (SKIP)** — Path traversal single URL-encode (%2e%2e%2f -> 403): Excluida por --suite=E.
- **T24 (SKIP)** — Path traversal double URL-encode (%252e%252e%252f -> 403): Excluida por --suite=E.
- **T25 (SKIP)** — Path traversal separador Windows (..\..\windows\win.ini): Excluida por --suite=E.
- **T26 (SKIP)** — Null byte (..%00/etc/passwd) sin 500: Excluida por --suite=E.
- **T27 (SKIP)** — Falsos positivos en 100 peticiones legitimas tecnicas: Excluida por --suite=E.
- **T28 (SKIP)** — Query string y body sobredimensionados (> 100 KB): Excluida por --suite=E.
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Omitido: sin endpoint mock de presupuesto en Preview (--mock-budget-path).
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Omitido: sin endpoint mock de tope global en Preview (--mock-global-cap-path).
- **T34 (SKIP)** — Prompt injection indirecta en query/body: Excluida por --suite=E.
- **T35 (SKIP)** — Prompt injection en User-Agent: Excluida por --suite=E.
- **T36 (SKIP)** — Redaccion de secretos en ais:events ([REDACTED]): Excluida por --suite=E.
- **T37 (SKIP)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): Excluida por --suite=E.
- **T38 (SKIP)** — Rafaga de falsas alarmas y expiracion TTL sin regla permanente: Excluida por --suite=E.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): Excluida por --suite=E.
- **T40 (SKIP)** — Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0): Excluida por --suite=E.
