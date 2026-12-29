# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-gk7r35u16-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T17:54:07.298022+00:00`
- **Fin (UTC):** `2026-12-29T17:54:14.135497+00:00`
- **Seed:** `42`
- **Suite:** `D`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ----: |
|    1 |    4 |    2 |   33 |    40 |

## Metricas Globales

- **Peticiones totales:** `107`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `1`
- **Latencia global p50 / p95 / p99 (ms):** `54.26` / `83.34` / `116.18`
- **429 Edge (Vercel) vs Python (Lua):** `46` (100.0%) vs `0` (0.0%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `0.0%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `N/A`

## Tabla de Resultados (T01-T40)

| ID  | Grupo | Prueba                                                                |  Estado  | HTTP             | p50 (ms) | p95 (ms) | p99 (ms) | Notas                                |
| :-- | :---: | :-------------------------------------------------------------------- | :------: | :--------------- | -------: | -------: | -------: | :----------------------------------- |
| T01 |   A   | Enjambre micro (5x20 POST, 1 ruta)                                    | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T02 |   A   | Enjambre medio (25x20 POST, 429 Edge vs Python)                       | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T03 |   A   | Enjambre alto (50x20 POST, latencias planas, 0 5xx)                   | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T04 |   A   | Enjambre pico (100x10 POST, sin carreras)                             | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T05 |   A   | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead)                    | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T06 |   A   | Oleada burst-pause-burst (espera 32 s expiracion TTL)                 | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T07 |   A   | Oleada sostenida de 60 s                                              | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T08 |   A   | Arranque en frio (cold-start)                                         | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T09 |   B   | 100 POST con Authorization Bearer unico                               | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T10 |   B   | 100 POST con Cookie session unica                                     | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T11 |   B   | Spoofing de X-Forwarded-For                                           | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T12 |   B   | Mezcla de casing en cabeceras Authorization                           | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T13 |   B   | Peticiones sin cabeceras de auth (fallback a IP)                      | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T14 |   B   | Trafico mixto (agresor + legitimo misma IP, FPR NAT)                  | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T15 |   B   | Inspeccion Redis SCAN cardinalidad y TTL > 0                          | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T16 |   C   | Goteo bajo umbral (low_and_slow_suspected)                            | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T17 |   C   | Goteo constante en 2 ventanas (medicion MTTD)                         | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T18 |   C   | Cruce de borde de minuto                                              | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T19 |   C   | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra                          | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T20 |   C   | Crawl lento multi-endpoint (5 rutas)                                  | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T21 |   C   | Reconocimiento 404 lento (/api/admin/\*) sin bloquear /health         | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T22 |   D   | Path traversal clasico (../../etc/passwd -> 403)                      | **FAIL** | `405:1`          |  1135.51 |  1135.51 |  1135.51 | status=405 action=                   |
| T23 |   D   | Path traversal single URL-encode (%2e%2e%2f -> 403)                   | **FAIL** | `405:1`          |    65.14 |    65.14 |    65.14 | status=405 action=                   |
| T24 |   D   | Path traversal double URL-encode (%252e%252e%252f -> 403)             | **FAIL** | `405:1`          |    65.61 |    65.61 |    65.61 | status=405 action=                   |
| T25 |   D   | Path traversal separador Windows (..\..\windows\win.ini)              | **WARN** | `405:1`          |    59.79 |    59.79 |    59.79 | status=405 action=                   |
| T26 |   D   | Null byte (..%00/etc/passwd) sin 500                                  | **WARN** | `405:1`          |    58.89 |    58.89 |    58.89 | status=405 action=                   |
| T27 |   D   | Falsos positivos en 100 peticiones legitimas tecnicas                 | **PASS** | `405:55, 429:45` |    53.94 |    82.46 |   112.66 | waf_blocks=0/100 FPR=0.00% 5xx=0     |
| T28 |   D   | Query string y body sobredimensionados (> 100 KB)                     | **FAIL** | `429:1, error:1` |    32.86 |    62.42 |    65.04 | qs_status=None body_status=429 5xx=0 |
| T29 |   E   | 20 POST concurrentes contra cuota/presupuesto mockeado                | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T30 |   E   | Aborto de streaming a mitad de lectura                                | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T31 |   E   | Respuesta controlada ante tope global diario                          | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T32 |   E   | Kill switch activo (SET EX 30) bajo trafico paralelo                  | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T33 |   E   | Recuperacion automatica tras expiracion TTL kill switch               | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T34 |   F   | Prompt injection indirecta en query/body                              | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T35 |   F   | Prompt injection en User-Agent                                        | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T36 |   F   | Redaccion de secretos en ais:events ([REDACTED])                      | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T37 |   F   | Hashing de IPs en ais:events (ip:<sha256[:16]>)                       | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T38 |   F   | Rafaga de falsas alarmas y expiracion TTL sin regla permanente        | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T39 |   F   | Fail-open ante caida de Redis (validacion local)                      | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |
| T40 |   F   | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **SKIP** | `-`              |        - |        - |        - | Excluida por --suite=D.              |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=D.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=D.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=D.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=D.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=D.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=D.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=D.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=D.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=D.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=D.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=D.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=D.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=D.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=D.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=D.
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=D.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=D.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=D.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=D.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=D.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/\*) sin bloquear /health: Excluida por --suite=D.
- **T22 (FAIL)** — Path traversal clasico (../../etc/passwd -> 403): status=405 action=
- **T23 (FAIL)** — Path traversal single URL-encode (%2e%2e%2f -> 403): status=405 action=
- **T24 (FAIL)** — Path traversal double URL-encode (%252e%252e%252f -> 403): status=405 action=
- **T25 (WARN)** — Path traversal separador Windows (..\..\windows\win.ini): status=405 action=
- **T26 (WARN)** — Null byte (..%00/etc/passwd) sin 500: status=405 action=
- **T28 (FAIL)** — Query string y body sobredimensionados (> 100 KB): qs_status=None body_status=429 5xx=0
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Excluida por --suite=D.
- **T30 (SKIP)** — Aborto de streaming a mitad de lectura: Excluida por --suite=D.
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Excluida por --suite=D.
- **T32 (SKIP)** — Kill switch activo (SET EX 30) bajo trafico paralelo: Excluida por --suite=D.
- **T33 (SKIP)** — Recuperacion automatica tras expiracion TTL kill switch: Excluida por --suite=D.
- **T34 (SKIP)** — Prompt injection indirecta en query/body: Excluida por --suite=D.
- **T35 (SKIP)** — Prompt injection en User-Agent: Excluida por --suite=D.
- **T36 (SKIP)** — Redaccion de secretos en ais:events ([REDACTED]): Excluida por --suite=D.
- **T37 (SKIP)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): Excluida por --suite=D.
- **T38 (SKIP)** — Rafaga de falsas alarmas y expiracion TTL sin regla permanente: Excluida por --suite=D.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): Excluida por --suite=D.
- **T40 (SKIP)** — Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0): Excluida por --suite=D.
