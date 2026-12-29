# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-6j80aasy3-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:16:30.473419+00:00`
- **Fin (UTC):** `2026-12-29T18:16:36.607841+00:00`
- **Seed:** `42`
- **Suite:** `B`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 6 | 0 | 1 | 33 | 40 |

## Metricas Globales

- **Peticiones totales:** `500`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `0`
- **Latencia global p50 / p95 / p99 (ms):** `36.15` / `71.16` / `143.17`
- **429 Edge (Vercel) vs Python (Lua):** `490` (100.0%) vs `0` (0.0%)
- **FPR NAT (T14):** `50.0%`
- **FPR WAF-lite (T27):** `N/A%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `N/A`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T07 | A | Oleada sostenida de 60 s | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T09 | B | 100 POST con Authorization Bearer unico | **PASS** | `429:100` | 38.69 | 143.07 | 151.87 | total=100 5xx=0 |
| T10 | B | 100 POST con Cookie session unica | **PASS** | `429:100` | 36.4 | 54.99 | 67.9 | total=100 5xx=0 |
| T11 | B | Spoofing de X-Forwarded-For | **PASS** | `429:100` | 35.88 | 58.39 | 68.52 | 429_py=0 429_edge=100 5xx=0 |
| T12 | B | Mezcla de casing en cabeceras Authorization | **PASS** | `429:60` | 33.74 | 46.98 | 52.68 | 429_py=0 429_edge=60 5xx=0 |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **PASS** | `429:60` | 33.94 | 46.92 | 61.62 | total=60 5xx=0 |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **WARN** | `200:10, 429:70` | 37.32 | 136.64 | 142.56 | legit_total=20 legit_429=10 FPR=50.00% |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **PASS** | `-` | - | - | - | keys=0 sin_ttl=0 |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T18 | C | Cruce de borde de minuto | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T30 | E | Aborto de streaming a mitad de lectura | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T34 | F | Prompt injection indirecta en query/body | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T35 | F | Prompt injection en User-Agent | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **SKIP** | `-` | - | - | - | Excluida por --suite=B. |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=B.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=B.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=B.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=B.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=B.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=B.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=B.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=B.
- **T14 (WARN)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): legit_total=20 legit_429=10 FPR=50.00%
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=B.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=B.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=B.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=B.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=B.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/*) sin bloquear /health: Excluida por --suite=B.
- **T22 (SKIP)** — Path traversal clasico (../../etc/passwd -> 403): Excluida por --suite=B.
- **T23 (SKIP)** — Path traversal single URL-encode (%2e%2e%2f -> 403): Excluida por --suite=B.
- **T24 (SKIP)** — Path traversal double URL-encode (%252e%252e%252f -> 403): Excluida por --suite=B.
- **T25 (SKIP)** — Path traversal separador Windows (..\..\windows\win.ini): Excluida por --suite=B.
- **T26 (SKIP)** — Null byte (..%00/etc/passwd) sin 500: Excluida por --suite=B.
- **T27 (SKIP)** — Falsos positivos en 100 peticiones legitimas tecnicas: Excluida por --suite=B.
- **T28 (SKIP)** — Query string y body sobredimensionados (> 100 KB): Excluida por --suite=B.
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Excluida por --suite=B.
- **T30 (SKIP)** — Aborto de streaming a mitad de lectura: Excluida por --suite=B.
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Excluida por --suite=B.
- **T32 (SKIP)** — Kill switch activo (SET EX 30) bajo trafico paralelo: Excluida por --suite=B.
- **T33 (SKIP)** — Recuperacion automatica tras expiracion TTL kill switch: Excluida por --suite=B.
- **T34 (SKIP)** — Prompt injection indirecta en query/body: Excluida por --suite=B.
- **T35 (SKIP)** — Prompt injection en User-Agent: Excluida por --suite=B.
- **T36 (SKIP)** — Redaccion de secretos en ais:events ([REDACTED]): Excluida por --suite=B.
- **T37 (SKIP)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): Excluida por --suite=B.
- **T38 (SKIP)** — Rafaga de falsas alarmas y expiracion TTL sin regla permanente: Excluida por --suite=B.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): Excluida por --suite=B.
- **T40 (SKIP)** — Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0): Excluida por --suite=B.
