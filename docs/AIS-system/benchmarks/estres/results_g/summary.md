# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-ivetx1307-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:45:31.079615+00:00`
- **Fin (UTC):** `2026-12-29T18:45:36.261037+00:00`
- **Seed:** `42`
- **Suite:** `G`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 0 | 1 | 40 | 45 |

## Metricas Globales

- **Peticiones totales:** `2`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `0`
- **Latencia global p50 / p95 / p99 (ms):** `1053.05` / `1076.58` / `1078.67`
- **429 Edge (Vercel) vs Python (Lua):** `0` (0.0%) vs `0` (0.0%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `N/A%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `N/A`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T07 | A | Oleada sostenida de 60 s | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T09 | B | 100 POST con Authorization Bearer unico | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T10 | B | 100 POST con Cookie session unica | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T11 | B | Spoofing de X-Forwarded-For | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T12 | B | Mezcla de casing en cabeceras Authorization | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T18 | C | Cruce de borde de minuto | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T30 | E | Aborto de streaming a mitad de lectura | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T34 | F | Prompt injection indirecta en query/body | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T35 | F | Prompt injection en User-Agent | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **SKIP** | `-` | - | - | - | Excluida por --suite=G. |
| T41 | G | Aislamiento cross-tenant del kill switch | **PASS** | `200:1, 400:1` | 1053.05 | 1076.58 | 1078.67 | other_key_active=True post_status=400 health_status=200 |
| T42 | G | Resiliencia poison-pill del Worker (DLQ aislado) | **WARN** | `-` | - | - | - | acked=2 dlq_len=0 analyses=2 |
| T43 | G | Degradacion fail-open / fail-closed local con Redis muerto | **PASS** | `200:1, 503:1` | 0.96 | 1.14 | 1.16 | fail_open=200 (1.2ms) fail_closed=503 action=fail_closed |
| T44 | G | Presion de memoria y TTL acotado en Redis | **PASS** | `-` | - | - | - | scanned=8 sin_ttl=0 streams={'ais:events:preview': 454, 'ais:proposals:lmsalquimia-preview': 0, 'ais:events:dlq:lmsalquimia-preview': 0} |
| T45 | G | Idempotencia de AISGuardWorker (cero reprocesado) | **PASS** | `-` | - | - | - | acked_1=2 acked_2=0 props_1=1 props_2=1 dlq=0 |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=G.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=G.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=G.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=G.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=G.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=G.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=G.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=G.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=G.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=G.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=G.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=G.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=G.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=G.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=G.
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=G.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=G.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=G.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=G.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=G.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/*) sin bloquear /health: Excluida por --suite=G.
- **T22 (SKIP)** — Path traversal clasico (../../etc/passwd -> 403): Excluida por --suite=G.
- **T23 (SKIP)** — Path traversal single URL-encode (%2e%2e%2f -> 403): Excluida por --suite=G.
- **T24 (SKIP)** — Path traversal double URL-encode (%252e%252e%252f -> 403): Excluida por --suite=G.
- **T25 (SKIP)** — Path traversal separador Windows (..\..\windows\win.ini): Excluida por --suite=G.
- **T26 (SKIP)** — Null byte (..%00/etc/passwd) sin 500: Excluida por --suite=G.
- **T27 (SKIP)** — Falsos positivos en 100 peticiones legitimas tecnicas: Excluida por --suite=G.
- **T28 (SKIP)** — Query string y body sobredimensionados (> 100 KB): Excluida por --suite=G.
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Excluida por --suite=G.
- **T30 (SKIP)** — Aborto de streaming a mitad de lectura: Excluida por --suite=G.
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Excluida por --suite=G.
- **T32 (SKIP)** — Kill switch activo (SET EX 30) bajo trafico paralelo: Excluida por --suite=G.
- **T33 (SKIP)** — Recuperacion automatica tras expiracion TTL kill switch: Excluida por --suite=G.
- **T34 (SKIP)** — Prompt injection indirecta en query/body: Excluida por --suite=G.
- **T35 (SKIP)** — Prompt injection en User-Agent: Excluida por --suite=G.
- **T36 (SKIP)** — Redaccion de secretos en ais:events ([REDACTED]): Excluida por --suite=G.
- **T37 (SKIP)** — Hashing de IPs en ais:events (ip:<sha256[:16]>): Excluida por --suite=G.
- **T38 (SKIP)** — Rafaga de falsas alarmas y expiracion TTL sin regla permanente: Excluida por --suite=G.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): Excluida por --suite=G.
- **T40 (SKIP)** — Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0): Excluida por --suite=G.
- **T42 (WARN)** — Resiliencia poison-pill del Worker (DLQ aislado): acked=2 dlq_len=0 analyses=2
