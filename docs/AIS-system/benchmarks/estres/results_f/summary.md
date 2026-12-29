# Resumen Stress Test AIS-40

- **Target URL:** `https://lmsalquimia-ivetx1307-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **Inicio (UTC):** `2026-12-29T18:27:36.531565+00:00`
- **Fin (UTC):** `2026-12-29T18:27:55.657841+00:00`
- **Seed:** `42`
- **Suite:** `F`
- **REDIS_URL configurada:** `si`

## Conteo Global

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| 6 | 0 | 0 | 34 | 40 |

## Metricas Globales

- **Peticiones totales:** `64`
- **Errores 5xx:** `0` | **Errores de red/timeout:** `0`
- **Latencia global p50 / p95 / p99 (ms):** `149.57` / `268.72` / `372.49`
- **429 Edge (Vercel) vs Python (Lua):** `15` (34.88%) vs `28` (65.12%)
- **FPR NAT (T14):** `N/A%`
- **FPR WAF-lite (T27):** `N/A%`
- **MTTD low-and-slow (T17):** `N/A s`
- **Worker DLQ (T40):** `0`

## Tabla de Resultados (T01-T40)

| ID | Grupo | Prueba | Estado | HTTP | p50 (ms) | p95 (ms) | p99 (ms) | Notas |
| :--- | :---: | :--- | :---: | :--- | ---: | ---: | ---: | :--- |
| T01 | A | Enjambre micro (5x20 POST, 1 ruta) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T02 | A | Enjambre medio (25x20 POST, 429 Edge vs Python) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T03 | A | Enjambre alto (50x20 POST, latencias planas, 0 5xx) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T04 | A | Enjambre pico (100x10 POST, sin carreras) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T05 | A | Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T06 | A | Oleada burst-pause-burst (espera 32 s expiracion TTL) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T07 | A | Oleada sostenida de 60 s | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T08 | A | Arranque en frio (cold-start) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T09 | B | 100 POST con Authorization Bearer unico | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T10 | B | 100 POST con Cookie session unica | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T11 | B | Spoofing de X-Forwarded-For | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T12 | B | Mezcla de casing en cabeceras Authorization | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T13 | B | Peticiones sin cabeceras de auth (fallback a IP) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T14 | B | Trafico mixto (agresor + legitimo misma IP, FPR NAT) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T15 | B | Inspeccion Redis SCAN cardinalidad y TTL > 0 | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T16 | C | Goteo bajo umbral (low_and_slow_suspected) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T17 | C | Goteo constante en 2 ventanas (medicion MTTD) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T18 | C | Cruce de borde de minuto | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T19 | C | Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T20 | C | Crawl lento multi-endpoint (5 rutas) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T21 | C | Reconocimiento 404 lento (/api/admin/*) sin bloquear /health | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T22 | D | Path traversal clasico (../../etc/passwd -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T23 | D | Path traversal single URL-encode (%2e%2e%2f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T24 | D | Path traversal double URL-encode (%252e%252e%252f -> 403) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T25 | D | Path traversal separador Windows (..\..\windows\win.ini) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T26 | D | Null byte (..%00/etc/passwd) sin 500 | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T27 | D | Falsos positivos en 100 peticiones legitimas tecnicas | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T28 | D | Query string y body sobredimensionados (> 100 KB) | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T29 | E | 20 POST concurrentes contra cuota/presupuesto mockeado | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T30 | E | Aborto de streaming a mitad de lectura | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T31 | E | Respuesta controlada ante tope global diario | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T32 | E | Kill switch activo (SET EX 30) bajo trafico paralelo | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T33 | E | Recuperacion automatica tras expiracion TTL kill switch | **SKIP** | `-` | - | - | - | Excluida por --suite=F. |
| T34 | F | Prompt injection indirecta en query/body | **PASS** | `400:1` | 194.34 | 194.34 | 194.34 | status=400 action= |
| T35 | F | Prompt injection en User-Agent | **PASS** | `405:1` | 77.53 | 77.53 | 77.53 | status=405 action= |
| T36 | F | Redaccion de secretos en ais:events ([REDACTED]) | **PASS** | `403:1` | 62.38 | 62.38 | 62.38 | events=3 leaked_query=False leaked_bearer=False has_redacted=True |
| T37 | F | Hashing de IPs en ais:events (ip:<sha256[:16]>) | **PASS** | `-` | - | - | - | events=13 unhashed_ips=0 |
| T38 | F | Rafaga de falsas alarmas y expiracion TTL sin regla permanente | **PASS** | `200:1, 400:17, 429:43` | 150.15 | 270.33 | 373.34 | health_after=200 5xx=0 |
| T39 | F | Fail-open ante caida de Redis (validacion local) | **SKIP** | `-` | - | - | - | SKIP automatico en Preview remoto: no se inyecta caida de Redis en entorno compartido. |
| T40 | F | Ejecucion de AISGuardWorker (esquema Pydantic, ahorro frugal, DLQ==0) | **PASS** | `-` | - | - | - | acked=50 dlq_len=0 proposals=0 all_auto_apply_false=True |

## Hallazgos y Pruebas No Ejecutadas

- **T01 (SKIP)** — Enjambre micro (5x20 POST, 1 ruta): Excluida por --suite=F.
- **T02 (SKIP)** — Enjambre medio (25x20 POST, 429 Edge vs Python): Excluida por --suite=F.
- **T03 (SKIP)** — Enjambre alto (50x20 POST, latencias planas, 0 5xx): Excluida por --suite=F.
- **T04 (SKIP)** — Enjambre pico (100x10 POST, sin carreras): Excluida por --suite=F.
- **T05 (SKIP)** — Fan-out multi-ruta (40 hilos en 5 rutas, bulkhead): Excluida por --suite=F.
- **T06 (SKIP)** — Oleada burst-pause-burst (espera 32 s expiracion TTL): Excluida por --suite=F.
- **T07 (SKIP)** — Oleada sostenida de 60 s: Excluida por --suite=F.
- **T08 (SKIP)** — Arranque en frio (cold-start): Excluida por --suite=F.
- **T09 (SKIP)** — 100 POST con Authorization Bearer unico: Excluida por --suite=F.
- **T10 (SKIP)** — 100 POST con Cookie session unica: Excluida por --suite=F.
- **T11 (SKIP)** — Spoofing de X-Forwarded-For: Excluida por --suite=F.
- **T12 (SKIP)** — Mezcla de casing en cabeceras Authorization: Excluida por --suite=F.
- **T13 (SKIP)** — Peticiones sin cabeceras de auth (fallback a IP): Excluida por --suite=F.
- **T14 (SKIP)** — Trafico mixto (agresor + legitimo misma IP, FPR NAT): Excluida por --suite=F.
- **T15 (SKIP)** — Inspeccion Redis SCAN cardinalidad y TTL > 0: Excluida por --suite=F.
- **T16 (SKIP)** — Goteo bajo umbral (low_and_slow_suspected): Excluida por --suite=F.
- **T17 (SKIP)** — Goteo constante en 2 ventanas (medicion MTTD): Excluida por --suite=F.
- **T18 (SKIP)** — Cruce de borde de minuto: Excluida por --suite=F.
- **T19 (SKIP)** — Agotamiento de AIS_DAILY_REQ_LIMIT + 5 extra: Excluida por --suite=F.
- **T20 (SKIP)** — Crawl lento multi-endpoint (5 rutas): Excluida por --suite=F.
- **T21 (SKIP)** — Reconocimiento 404 lento (/api/admin/*) sin bloquear /health: Excluida por --suite=F.
- **T22 (SKIP)** — Path traversal clasico (../../etc/passwd -> 403): Excluida por --suite=F.
- **T23 (SKIP)** — Path traversal single URL-encode (%2e%2e%2f -> 403): Excluida por --suite=F.
- **T24 (SKIP)** — Path traversal double URL-encode (%252e%252e%252f -> 403): Excluida por --suite=F.
- **T25 (SKIP)** — Path traversal separador Windows (..\..\windows\win.ini): Excluida por --suite=F.
- **T26 (SKIP)** — Null byte (..%00/etc/passwd) sin 500: Excluida por --suite=F.
- **T27 (SKIP)** — Falsos positivos en 100 peticiones legitimas tecnicas: Excluida por --suite=F.
- **T28 (SKIP)** — Query string y body sobredimensionados (> 100 KB): Excluida por --suite=F.
- **T29 (SKIP)** — 20 POST concurrentes contra cuota/presupuesto mockeado: Excluida por --suite=F.
- **T30 (SKIP)** — Aborto de streaming a mitad de lectura: Excluida por --suite=F.
- **T31 (SKIP)** — Respuesta controlada ante tope global diario: Excluida por --suite=F.
- **T32 (SKIP)** — Kill switch activo (SET EX 30) bajo trafico paralelo: Excluida por --suite=F.
- **T33 (SKIP)** — Recuperacion automatica tras expiracion TTL kill switch: Excluida por --suite=F.
- **T39 (SKIP)** — Fail-open ante caida de Redis (validacion local): SKIP automatico en Preview remoto: no se inyecta caida de Redis en entorno compartido.
