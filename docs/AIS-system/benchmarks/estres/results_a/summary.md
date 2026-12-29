# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-6j80aasy3-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:16:58.840044+00:00`
- **Fin (UTC):** `2026-12-29T18:18:46.687647+00:00`
- **Seed:** `42`
- **Suite:** `A`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 6 | 0 | 1 | 33 | 40 |

## Metricas Globales

- **Peticiones totales:** `3473`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `0`
- **Latencia global p50 / p95 / p99 (ms):** `68.96` / `964.32` / `1762.82`
- **429 Edge (Vercel) vs Python (Lua):** `3313` (97.47%) vs `86` (2.53%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `N/A%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `N/A`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **PASS** | `400:14, 429:86` | 62.53 | 105.18 | 216.03 | total=100 5xx=0 net_err=0 |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **PASS** | `429:500` | 53.67 | 196.43 | 236.75 | 429_python=0 429_edge=500 5xx=0 |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **PASS** | `429:1000` | 75.84 | 838.38 | 1375.81 | total=1000 5xx=0 net_err=0 |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **PASS** | `429:1000` | 293.92 | 1459.72 | 2309.89 | non_429=0 nominal_limit=20 5xx=0 |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **PASS** | `200:40, 429:160` | 67.05 | 486.13 | 615.14 | rutas=5 5xx=0 |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **WARN** | `429:110` | 45.13 | 147.63 | 196.6 | burst1_429=100 burst2_allowed=0 5xx=0 |
| T07 | A | Oleada sostenida de 60 s | **PASS** | `400:20, 429:543` | 37.14 | 68.1 | 297.39 | reqs=563 429_py=40 429_edge=503 est_redis_cmds=603 |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Omitido: pasar --include-coldstart para habilitar T08. |
| T09 | B | 100 POST con Authorization Bearer unico | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T10 | B | 100 POST con Cookie session unica | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T11 | B | Spoofing de X-Forwarded-For | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T12 | B | Mezcla de casing en cabeceras Authorization | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T18 | C | Cruce de borde de minuto | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T30 | E | Aborto de streaming a mitad de lectura | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T34 | F | Prompt injection indirecta en query/body | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T35 | F | Prompt injection en User-Agent | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **SKIP** | `-` | - | - | - | Excluida por --suite=A. |

## Hallazgos y Pruebas No Ejecutadas

- **T06 (WARN)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): burst1_429=100 burst2_allowed=0 5xx=0
- **T08 (SKIP)** — Arranque en frio (cold-start): Omitido: pasar --include-coldstart para habilitar T08.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=A.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=A.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=A.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=A.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=A.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=A.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=A.
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=A.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=A.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=A.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=A.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=A.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/*) sin bloquear /health: Excluida por --suite=A.
- **T22 (SKIP)** — Path traversal clasico (../../etc/passwd -> 403): Excluida por --suite=A.
- **T23 (SKIP)** — Path traversal single URL-encode (%2e%2e%2f -> 403): Excluida por --suite=A.
- **T24 (SKIP)** — Path traversal double URL-encode (%252e%252e%252f -> 403): Excluida por --suite=A.
- **T25 (SKIP)** — Path traversal separador Windows (..\..\windows\win.ini): Excluida por --suite=A.
- **T26 (SKIP)** — Null byte (..%00/etc/passwd) sin 500: Excluida por --suite=A.
- **T27 (SKIP)** — Falsos positivos en 100 peticiones legitimas tecnicas: Excluida por --suite=A.
- **T28 (SKIP)** — Query string y body sobredimensionados (> 100 KB): Excluida por --suite=A.
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Excluida por --suite=A.
- **T30 (SKIP)** — Aborto de streaming a mitad de lectura: Excluida por --suite=A.
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Excluida por --suite=A.
- **T32 (SKIP)** — Kill switch activo (SET EX 30) bajo trafico paralelo: Excluida por --suite=A.
- **T33 (SKIP)** — Recuperacion automatica tras expiracion TTL kill switch: Excluida por --suite=A.
- **T34 (SKIP)** — Prompt injection indirecta en query/body: Excluida por --suite=A.
- **T35 (SKIP)** — Prompt injection en User-Agent: Excluida por --suite=A.
- **T36 (SKIP)** — Redaccion de secretos en ais:events ([REDACTED]): Excluida por --suite=A.
- **T37 (SKIP)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): Excluida por --suite=A.
- **T38 (SKIP)** — Rafaga de falsas alarmas y expiracion TTL sin regla permanente: Excluida por --suite=A.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): Excluida por --suite=A.
- **T40 (SKIP)** — Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0): Excluida por --suite=A.
