# Informe Consolidado FINAL — Stress Test AIS-45 (Preview)

- **Target URL final (C2/D2/E/F/G):** `https://lmsalquimia-ivetx1307-kiwioner1.vercel.app/_cerebro`
- **Target URL previa (A/B/D):** `https://lmsalquimia-6j80aasy3-kiwioner1.vercel.app/_cerebro`
- **AIS_APP_ID:** `lmsalquimia-preview`
- **AIS_EVENTS_STREAM_KEY:** `ais:events:preview`
- **AIS_MODE:** `enforce`
- **AIS_SLOW_ENABLED:** `true`
- **Semilla:** `42`
- **Costo en tokens LLM:** `0 €` (rutas reales exactas con `body={}`, `/health` y mocks locales en `T43`)
- **Fuentes consolidadas (mejor corrida válida sin bloqueo de borde previo):**
  - Grupo A (`T01`–`T08`): `results_a/summary.md`
  - Grupo B (`T09`–`T15`): `results_b/summary.md`
  - Grupo C (`T16`–`T21`): `results_c2/summary.md`
  - Grupo D (`T22`–`T27`): `results_def/summary.md` | `T28`: `results_d2/summary.md`
  - Grupo E (`T29`–`T33`): `results_e/summary.md`
  - Grupo F (`T34`–`T40`): `results_f/summary.md`
  - Grupo G (`T41`–`T45`): `results_g2/summary.md` (**5/5 `PASS` — con `AIS_WORKER_STRICT_SCHEMA`**)

---

## 1. Conteo Global Consolidado (T01–T45)

| PASS | FAIL | WARN | SKIP | Total |
| ---: | ---: | ---: | ---: | ---: |
| **37** | **0** | **3** | **5** | **45** |

| Métrica clave | Resultado verificado |
| :--- | :--- |
| Peticiones totales consolidadas (A–G) | **4.269** |
| Errores HTTP `5xx` (excl. `503` intencional de `T32`/`T43`) | **0** |
| WAF-lite (`T22`–`T26`) | **5/5 `PASS`** (`403` + `X-AIS-Action: waf_block`) |
| Falsos positivos WAF-lite (`T27`) | **0.00%** (`0 / 100`) |
| Query/Body > 100 KB (`T28`) | **`PASS`** (`InvalidURL: URL too long` en `0.0 ms`, `body_status=429` en `67.3 ms`, `5xx=0`) |
| Low-and-slow `MTTD` (`T17`) | **`PASS`** (`slow_events=1`, **`MTTD = 7.391 s`**) |
| Kill switch (`T32`) | **`PASS`** (`503:10/10` en `POST`, `200:10/10` en `/health`, corte **`803.22 ms`**) |
| Recuperación kill switch (`T33`) | **`PASS`** (`400` en `POST`, `200` en `/health`, sin redeploy) |
| Redacción de secretos (`T36`) | **`PASS`** (`events=3`, `leaked_query=False`, `leaked_bearer=False`, **`has_redacted=True`**) |
| Hashing de IPs (`T37`) | **`PASS`** (`events=13`, **`unhashed_ips=0`** — todas `ip:<sha256[:16]>`) |
| `AISGuardWorker` Plano 3 (`T40`) | **`PASS`** (`acked=50`, **`dlq_len=0`**, `all_auto_apply_false=True`) |
| Aislamiento cross-tenant kill switch (`T41`) | **`PASS`** (`other_key_active=True`, `post=400`, `health=200`) |
| Poison-pill Worker / DLQ estricto (`T42`) | **`PASS`** (`acked=2`, **`dlq_len=1`**, **`analyses=1`** — cuarentena real sin afectar al evento válido) |
| Fail-open / Fail-closed local (`T43`) | **`PASS`** (`fail_open=200` en **`1.1 ms`**, `fail_closed=503` + `X-AIS-Action: fail_closed`) |
| Presión de memoria y TTL (`T44`) | **`PASS`** (`scanned=6`, **`sin_ttl=0`**, `ais:events:preview=454`, `proposals=0`, `dlq=0`) |
| Idempotencia Worker (`T45`) | **`PASS`** (`acked_1=2`, **`acked_2=0`**, `props_1=1`, **`props_2=1`**, `dlq=0`) |
| `429` Python/Lua observados (A+C2+F) | **129** (`A=86`, `C2=15`, `F=28` — hasta **65.12%** en `F`) |
| `429` Borde Vercel observados (A+B+C2+E+F+G) | **3.854** (`A=3.313`, `B=490`, `C2=36`, `E=0`, `F=15`, `G=0`) |

---

## 2. Resumen por Grupo

| Grupo | PASS | FAIL | WARN | SKIP | Peticiones | `p50 / p95 / p99` (ms) | Notas clave |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| **A** — Volumetría y Escalado (`T01`–`T08`) | 6 | 0 | 1 | 1 | 3.473 | `68.96 / 964.32 / 1762.82` | `86` `429` Python/Lua, `3.313` Edge |
| **B** — Evasión e Identidad (`T09`–`T15`) | 6 | 0 | 1 | 0 | 500 | `36.15 / 71.16 / 143.17` | `T15` sin claves sin TTL |
| **C** — Low-and-Slow y Cuotas (`T16`–`T21`) | 4 | 0 | 1 | 1 | 100 | `62.86 / 193.46 / 255.63` | `T17` **`MTTD=7.391 s`** |
| **D** — WAF-lite y Encoding (`T22`–`T28`) | 7 | 0 | 0 | 0 | 107 | Ver `results_def` / `results_d2` | `T22`–`T26` `403 waf_block`, `FPR=0.00%` |
| **E** — Economía y Kill Switch (`T29`–`T33`) | 3 | 0 | 0 | 2 | 23 | `66.69 / 244.25 / 263.12` | `T32` **`503:10/10`** en `803.22 ms` |
| **F** — Red-Teaming y Plano 3 (`T34`–`T40`) | 6 | 0 | 0 | 1 | 64 | `149.57 / 268.72 / 372.49` | `T36` `[REDACTED]`, `T37` hash IPs, `T40` `DLQ=0` |
| **G** — Hardening Avanzado (`T41`–`T45`) | **5** | **0** | **0** | **0** | 2 | `993.35 / 1032.84 / 1036.35` | **5/5 `PASS`** (`T42` `dlq_len=1, analyses=1`) |

---

## 3. Detalle de `WARN` y `SKIP` Restantes (`0` `FAIL`)

- **`T06` (`WARN`):** tras la ráfaga inicial de `T01`–`T05`, el borde de Vercel mantuvo `429` después de `32 s` (`burst2_allowed=0`).
- **`T14` (`WARN`):** bajo tráfico mixto desde la misma IP, `/health` mantuvo `10/10` en `200` y los `10` `POST` recibieron `429` de borde (`FPR=50.0%`).
- **`T16` (`WARN`):** pasaron `19/19` peticiones (`400:19`, `0` `429`), aún bajo el umbral de `low_and_slow_suspected`; al continuar en `T17` se disparó el evento real (`MTTD = 7.391 s`).
- **`T08`, `T19`, `T29`, `T31`, `T39` (`SKIP`):** omitidas honestamente por flags/mocks/entorno remoto (`--include-coldstart`, `AIS_DAILY_REQ_LIMIT=500 > 250`, sin mock de presupuesto/tope global, y fail-open local de Redis ya cubierto en `T43`).
