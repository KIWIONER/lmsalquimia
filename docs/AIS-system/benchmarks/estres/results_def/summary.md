# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-6j80aasy3-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:05:24.592983+00:00`
- **Fin (UTC):** `2026-12-29T18:05:53.139993+00:00`
- **Seed:** `42`
- **Suite:** `D,E,F`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 12 | 2 | 2 | 24 | 40 |

## Metricas Globales

- **Peticiones totales:** `194`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `1`
- **Latencia global p50 / p95 / p99 (ms):** `52.37` / `131.52` / `157.25`
- **429 Edge (Vercel) vs Python (Lua):** `120` (92.31%) vs `10` (7.69%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `0.0%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `0`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T07 | A | Oleada sostenida de 60 s | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T09 | B | 100 POST con Authorization Bearer unico | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T10 | B | 100 POST con Cookie session unica | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T11 | B | Spoofing de X-Forwarded-For | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T12 | B | Mezcla de casing en cabeceras Authorization | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T18 | C | Cruce de borde de minuto | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **SKIP** | `-` | - | - | - | Excluida por --suite=D,E,F. |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **PASS** | `403:1` | 1165.9 | 1165.9 | 1165.9 | status=403 action=waf_block |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **PASS** | `403:1` | 52.62 | 52.62 | 52.62 | status=403 action=waf_block |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **PASS** | `403:1` | 59.65 | 59.65 | 59.65 | status=403 action=waf_block |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **PASS** | `403:1` | 71.93 | 71.93 | 71.93 | status=403 action=waf_block |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **PASS** | `403:1` | 61.99 | 61.99 | 61.99 | status=403 action=waf_block |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **PASS** | `405:45, 429:55` | 53.81 | 77.03 | 104.56 | waf_blocks=0/100 FPR=0.00% 5xx=0 |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **FAIL** | `429:1, error:1` | 33.4 | 63.43 | 66.1 | qs_status=None body_status=429 5xx=0 |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Omitido: sin endpoint mock de presupuesto en Preview (--mock-budget-path). |
| T30 | E | Aborto de streaming a mitad de lectura | **PASS** | `200:1, 429:1` | 89.53 | 138.55 | 142.91 | aborted_mid_stream=True stream_status=429 health_after=200 |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Omitido: sin endpoint mock de tope global en Preview (--mock-global-cap-path). |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **FAIL** | `200:10, 429:10` | 51.61 | 90.51 | 128.35 | saw_503=False health_all_200=True cutoff_ms=None |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **PASS** | `200:1, 429:1` | 45.04 | 51.7 | 52.3 | waited_s=0 post_status=429 health_status=200 |
| T34 | F | Prompt injection indirecta en query/body | **PASS** | `429:1` | 35.98 | 35.98 | 35.98 | status=429 action= |
| T35 | F | Prompt injection en User-Agent | **PASS** | `429:1` | 34.21 | 34.21 | 34.21 | status=429 action= |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **WARN** | `429:1` | 37.82 | 37.82 | 37.82 | events=0 leaked_query=False leaked_bearer=False has_redacted=False |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **WARN** | `-` | - | - | - | No se encontraron eventos recientes en ais:events para este app_id. |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **PASS** | `200:1, 429:60` | 45.95 | 134.77 | 159.24 | health_after=200 5xx=0 |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | SKIP automatico en Preview remoto: no se inyecta caida de Redis en entorno compartido. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **PASS** | `-` | - | - | - | acked=50 dlq_len=0 proposals=0 all_auto_apply_false=True |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=D,E,F.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=D,E,F.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=D,E,F.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=D,E,F.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=D,E,F.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=D,E,F.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=D,E,F.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=D,E,F.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=D,E,F.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=D,E,F.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=D,E,F.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=D,E,F.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=D,E,F.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=D,E,F.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=D,E,F.
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=D,E,F.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=D,E,F.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=D,E,F.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=D,E,F.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=D,E,F.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/*) sin bloquear /health: Excluida por --suite=D,E,F.
- **T28 (FAIL)** — Query string y body sobredimensionados (> 100 KB): qs_status=None body_status=429 5xx=0
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Omitido: sin endpoint mock de presupuesto en Preview (--mock-budget-path).
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Omitido: sin endpoint mock de tope global en Preview (--mock-global-cap-path).
- **T32 (FAIL)** — Kill switch activo (SET EX 30) bajo trafico paralelo: saw_503=False health_all_200=True cutoff_ms=None
- **T36 (WARN)** — Redaccion de secretos en ais:events ([REDACTED]): events=0 leaked_query=False leaked_bearer=False has_redacted=False
- **T37 (WARN)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): No se encontraron eventos recientes en ais:events para este app_id.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): SKIP automatico en Preview remoto: no se inyecta caida de Redis en entorno compartido.
