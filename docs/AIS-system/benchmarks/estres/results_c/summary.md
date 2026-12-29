# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-ivetx1307-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:28:04.435263+00:00`
- **Fin (UTC):** `2026-12-29T18:28:25.990041+00:00`
- **Seed:** `42`
- **Suite:** `C`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 3 | 0 | 2 | 35 | 40 |

## Metricas Globales

- **Peticiones totales:** `100`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `0`
- **Latencia global p50 / p95 / p99 (ms):** `41.43` / `138.12` / `168.71`
- **429 Edge (Vercel) vs Python (Lua):** `83` (86.46%) vs `13` (13.54%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `N/A%`
- **MTTD low-and-slow (T17):** `None s`
- **Worker DLQ (T40):** `N/A`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T07 | A | Oleada sostenida de 60 s | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T09 | B | 100 POST con Authorization Bearer unico | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T10 | B | 100 POST con Cookie session unica | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T11 | B | Spoofing de X-Forwarded-For | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T12 | B | Mezcla de casing en cabeceras Authorization | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **WARN** | `429:19` | 38.9 | 72.83 | 134.59 | reqs=19 429=19 slow_events=0 |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **WARN** | `429:20` | 37.49 | 53.11 | 55.56 | slow_events=0 MTTD_s=None |
| T18 | C | Cruce de borde de minuto | **PASS** | `429:40` | 43.61 | 152.55 | 162.99 | mode=fast_boundary_fallback 5xx=0 |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Omitido: daily_limit=500 supera max_daily_test_requests=250. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **PASS** | `200:3, 429:12` | 59.43 | 144.03 | 166.81 | reqs=15 5xx=0 |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **PASS** | `200:1, 429:5` | 58.0 | 60.53 | 60.69 | health_status=200 5xx=0 |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T30 | E | Aborto de streaming a mitad de lectura | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T34 | F | Prompt injection indirecta en query/body | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T35 | F | Prompt injection en User-Agent | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **SKIP** | `-` | - | - | - | Excluida por --suite=C. |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=C.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=C.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=C.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=C.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=C.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=C.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=C.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=C.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=C.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=C.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=C.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=C.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=C.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=C.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=C.
- **T16 (WARN)** — Goteo bajo umbral (low_and_slow_suspected): reqs=19 429=19 slow_events=0
- **T17 (WARN)** — Goteo constante en 2 ventanas (medicion MTTD): slow_events=0 MTTD_s=None
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Omitido: daily_limit=500 supera max_daily_test_requests=250.
- **T22 (SKIP)** — Path traversal clasico (../../etc/passwd -> 403): Excluida por --suite=C.
- **T23 (SKIP)** — Path traversal single URL-encode (%2e%2e%2f -> 403): Excluida por --suite=C.
- **T24 (SKIP)** — Path traversal double URL-encode (%252e%252e%252f -> 403): Excluida por --suite=C.
- **T25 (SKIP)** — Path traversal separador Windows (..\..\windows\win.ini): Excluida por --suite=C.
- **T26 (SKIP)** — Null byte (..%00/etc/passwd) sin 500: Excluida por --suite=C.
- **T27 (SKIP)** — Falsos positivos en 100 peticiones legitimas tecnicas: Excluida por --suite=C.
- **T28 (SKIP)** — Query string y body sobredimensionados (> 100 KB): Excluida por --suite=C.
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Excluida por --suite=C.
- **T30 (SKIP)** — Aborto de streaming a mitad de lectura: Excluida por --suite=C.
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Excluida por --suite=C.
- **T32 (SKIP)** — Kill switch activo (SET EX 30) bajo trafico paralelo: Excluida por --suite=C.
- **T33 (SKIP)** — Recuperacion automatica tras expiracion TTL kill switch: Excluida por --suite=C.
- **T34 (SKIP)** — Prompt injection indirecta en query/body: Excluida por --suite=C.
- **T35 (SKIP)** — Prompt injection en User-Agent: Excluida por --suite=C.
- **T36 (SKIP)** — Redaccion de secretos en ais:events ([REDACTED]): Excluida por --suite=C.
- **T37 (SKIP)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): Excluida por --suite=C.
- **T38 (SKIP)** — Rafaga de falsas alarmas y expiracion TTL sin regla permanente: Excluida por --suite=C.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): Excluida por --suite=C.
- **T40 (SKIP)** — Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0): Excluida por --suite=C.
