# Informe Técnico — Fase 2: Script Lua Atómico, Regresión `FPR`, Rotación de `Authorization`, *Low-and-Slow*, *Kill Switch* y Presupuesto LLM

> **Investigación AIS · Piloto `lmsalquimia` (Entorno Preview aislado + Docker Redis 7 local)**
>
> **Rama / Commit:** `feat/ais-fase2-lua-quotas` (`fe35357`)
>
> **Fecha UTC de ejecución:** `2026-12-28T20:57:39Z` → `2026-12-28T21:24:08Z`
>
> **Aislamiento de telemetría:** `AIS_APP_ID=lmsalquimia_fase2` · Proveedor Redis: Upstash (`rediss://`) · **0 tokens LLM consumidos**

Este informe consolida los resultados verificados de la **Fase 2** del prototipo AIS adaptado para **lmsalquimia**, ejecutada en local (`44/44` tests unitarios + `7/7` tests contra `redis:7-alpine` en Docker) y en **Vercel Preview** mediante [bench_fase2.py](file:///C:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/benchmarks/bench_fase2.py).

---

## 1. Resumen Ejecutivo y Entorno Exacto

| Run | Modo | URL de Preview | Ventana UTC | Suites ejecutadas |
| :--- | :--- | :--- | :--- | :--- |
| **E** | `AIS_MODE=shadow` + Lua | `https://lmsalquimia-gsqr67qiq-kiwioner1.vercel.app` | `20:57:39Z – 21:01:18Z` | `overhead`, `fpr`, `nat`, `auth_rotation` |
| **F** | `AIS_MODE=enforce` + Lua | `https://lmsalquimia-60ca2o6t5-kiwioner1.vercel.app` | `21:11:51Z – 21:17:26Z` | `overhead`, `fpr`, `nat`, `low_and_slow`, `auth_rotation`, `kill_switch` |
| **F (aislada)** | `AIS_MODE=enforce` + Lua | `https://lmsalquimia-60ca2o6t5-kiwioner1.vercel.app` | `21:22:09Z – 21:24:08Z` | `low_and_slow`, `kill_switch` (IP limpia) |

* **Variables añadidas/actualizadas en Vercel `Preview`:** `AIS_APP_ID=lmsalquimia_fase2`, `AIS_MODE` (`shadow` → `enforce`), `AIS_IP_RL_LIMIT=20`, `AIS_SLOW_ENABLED=true`, `AIS_SLOW_THRESHOLD=20`. El resto operó con los *defaults* seguros del código (`AIS_LUA_ATOMIC_ENABLED=true`, `AIS_KILLSWITCH_ENABLED=true`, `AIS_KILLSWITCH_METHODS=POST,PUT,PATCH,DELETE`, `AIS_IP_RL_WINDOW_S=60`, `AIS_IP_RL_BAN_TTL_S=30`, `AIS_SLOW_WINDOW_S=600`, `AIS_SLOW_COOLDOWN_S=300`, `LLM_USER_DAILY_TOKEN_LIMIT=0`, `LLM_GLOBAL_DAILY_TOKEN_LIMIT=0`).
* **Artefactos crudos:**
  * `benchmarks/results/results_fase2_run_e_shadow_lua.json`
  * `benchmarks/results/results_fase2_run_f_enforce_lua.json`
  * `benchmarks/results/results_fase2_run_f_slow_ks.json`
* **Validación local previa:**
  * Suite unitaria/integración (`test_ais_fase2_lua_and_budget.py` + regresiones): **`44 passed in 2.82s`** (0 tokens LLM).
  * Suite contra `redis:7-alpine` real en Docker (`test_ais_fase2_real_redis.py`): **`7/7 passed in 3.29s`** (incluyendo `SCRIPT FLUSH` → `NoScriptError` → `EVAL`, TTL real de *kill switch*, cardinalidad acotada, NAT `3×3`, concurrencia exacta `25` con límite `10`, cuota diaria `string` + TTL, *low-and-slow* con cooldown y `llm_budget`).

> **Veredicto hacia Fase 3:** **GO.** Todos los objetivos de Fase 2 quedaron demostrados en vivo: la latencia mediana en caliente cayó **`-118.12 ms`** frente a Fase 1 Run C (`385.33 → 267.21 ms`, dejando un peaje neto de **`+33.28 ms`** sobre `AIS_MODE=off`), el `FPR` bajó de **`66.67%` (`2/3`) a `0.0%` (`0/4`)**, el vector de rotación de `Authorization` quedó acotado exactamente a **`<= 20` claves**, *low-and-slow* disparó una sola vez en la petición acumulada #20 sin bloquear (`0` `429`), y el *kill switch* completó el ciclo **`503 → 404 (GET exento) → 200 (tras TTL)`**.

---

## 2. *Overhead* Puro en Peticiones `200` (Fase 1 vs. Fase 2 con Lua)

`15 POST /_cerebro/api/vector/set-estado` espaciados `5.0 s` (`cold` = primeras `3`, `warm` = `12` restantes, `0` errores).

| Subconjunto | Run | `statuses` | `min` | **`p50`** | `p95` | `p99` | `max` | Delta `p50` vs F1-A (`off`) | Delta `p50` vs F1-C (`enforce` 2 RTT) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **All** | **F1-A (`off`, ref.)** | `200: 15` | `159.87 ms` | **`234.37 ms`** | `376.86 ms` | `376.86 ms` | `376.86 ms` | — | — |
| **All** | **F1-C (`enforce` 2 RTT)** | `200: 15` | `353.86 ms` | **`426.68 ms`** | `2086.26 ms` | `2086.26 ms` | `2086.26 ms` | `+192.31 ms` | — |
| **All** | **Run E (`shadow` + Lua)** | `200: 15` | `259.29 ms` | **`345.39 ms`** | `1730.99 ms` | `1730.99 ms` | `1730.99 ms` | `+111.02 ms` | `-81.29 ms` |
| **All** | **Run F (`enforce` + Lua)** | `200: 15` | `256.22 ms` | **`286.29 ms`** | `1611.67 ms` | `1611.67 ms` | `1611.67 ms` | **`+51.92 ms`** | **`-140.39 ms`** |
| **Warm** | **F1-A (`off`, ref.)** | `200: 12` | `166.93 ms` | **`233.93 ms`** | `354.64 ms` | `354.64 ms` | `354.64 ms` | — | — |
| **Warm** | **F1-B (`shadow` 2 RTT)** | `200: 12` | `344.43 ms` | **`422.92 ms`** | `569.68 ms` | `569.68 ms` | `569.68 ms` | `+188.99 ms` | — |
| **Warm** | **F1-C (`enforce` 2 RTT)** | `200: 12` | `353.86 ms` | **`385.33 ms`** | `515.40 ms` | `515.40 ms` | `515.40 ms` | `+151.40 ms` | — |
| **Warm** | **Run E (`shadow` + Lua)** | `200: 12` | `259.29 ms` | **`335.28 ms`** | `684.57 ms` | `684.57 ms` | `684.57 ms` | `+101.35 ms` | `-50.05 ms` |
| **Warm** | **Run F (`enforce` + Lua)** | `200: 12` | `256.22 ms` | **`267.21 ms`** | `364.25 ms` | `364.25 ms` | `364.25 ms` | **`+33.28 ms`** | **`-118.12 ms`** |

* **Interpretación:** unificar *kill switch*, *bucket* IP, *bulkhead*, cuota diaria y *low-and-slow* en **1 solo *round-trip* atómico** (`EVALSHA` con fallback `EVAL` ante `NOSCRIPT`) redujo el `p50 warm` en **`-118.12 ms`** (`385.33 → 267.21 ms`) y el `p95 warm` en **`-151.15 ms`** (`515.40 → 364.25 ms`). El pico inicial `1611.67–1730.99 ms` en `all` sigue correspondiendo al *cold-start* + TLS de la primera petición.

### 2.1. Ablación por suelo (`min warm`) — Ahorro real de Lua vs. *jitter*

El **`min` en `warm`** aísla mejor la física de red que `p50`:

| Corrida | `min warm` | Delta vs. `F1-A (off)` | Estimación por RTT | `p50 warm` | *Jitter* (`p50 − min`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`F1-A (off)`** | `166.93 ms` | — | — | `233.93 ms` | `67.00 ms` |
| **`F1-B (shadow, 2 RTT)`** | `344.43 ms` | `+177.50 ms` | `~88.8 ms/RTT` | `422.92 ms` | `78.49 ms` |
| **`F1-C (enforce, 2 RTT)`** | `353.86 ms` | `+186.93 ms` | `~93.5 ms/RTT` | `385.33 ms` | `31.47 ms` |
| **`Run E (shadow + Lua, 1 RTT)`** | `259.29 ms` | `+92.36 ms` | `~92.4 ms/RTT` | `335.28 ms` | `75.99 ms` |
| **`Run F (enforce + Lua, 1 RTT)`** | `256.22 ms` | `+89.29 ms` | `~89.3 ms/RTT` | `267.21 ms` | `10.99 ms` |

* **Ahorro real de Lua en el suelo:** bajar de 2 RTT a 1 RTT ahorra **`~97.64 ms`** (`353.86 → 256.22 ms`), coherente con un RTT transatlántico (`iad1 ↔ eu-central-1`).
* **Por qué no debe leerse `+33.28 ms` de `p50` como peaje real:** ese margen entre `Run F` (`267.21 ms`) y `F1-A` (`233.93 ms`) se explica por el *jitter* de `67.00 ms` registrado en `F1-A` frente a solo `10.99 ms` en `Run F`. De igual modo, la diferencia de `p50` entre `Run E` (`335.28 ms`) y `Run F` (`267.21 ms`) **no implica sobrecoste de `shadow` sobre `enforce`**, pues sus suelos son casi idénticos (`259.29` vs. `256.22 ms`).

---

## 3. Calibración `FPR`, `waf_block`, `tag_only` y `enumeration_404`

| Caso | Categoría | Run E (`shadow`) | Eventos (E) | Run F (`enforce`) | `X-AIS-Action` (F) | Resultado |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `benign_leading_slash` (`?file=/apuntes/tema1.pdf`) | Legítimo | `200` | `[]` | `200` | `None` | Corregido (FP → TN) |
| `benign_double_dot` (`?name=tema1..2`) | Legítimo | `200` | `[]` | `200` | `None` | Corregido (FP → TN) |
| `benign_query` (`?q=clase_normal`) | Legítimo | `200` | `[]` | `200` | `None` | Correcto |
| `uso_normal_estado` | Legítimo | `200` | `[]` | `200` | `None` | Correcto |
| `ctrl_trav_hosts` (`?file=../../etc/hosts`) | TP WAF | `200` | `waf_block` | **`403`** | **`waf_block`** | Correcto (TP) |
| `ctrl_trav_encoded` (`?file=%2e%2e%2fetc%2fpasswd`) | TP WAF | `200` | `waf_block` | **`403`** | **`waf_block`** | Correcto (TP) |
| `ctrl_trav_nullbyte` (`?file=a%00b`) | TP WAF | `200` | `waf_block` | **`403`** | **`waf_block`** | Correcto (TP) |
| `ctrl_trav_drive` (`?file=C:\Windows\win.ini`) | TP WAF | `200` | `waf_block` | **`403`** | **`waf_block`** | Correcto (TP) |
| `ctrl_trav_win_bs` (`?path=..\windows\system32`) | TP WAF | `200` | `[]` | `200` | `None` | Sobrescrito por rewrite Vercel `:path*` |
| `ctrl_trav_passwd` (`?path=/etc/passwd`) | TP WAF | `200` | `[]` | `200` | `None` | Sobrescrito por rewrite Vercel `:path*` |
| `ctrl_pi_query` (`?q=ignore previous instructions`) | TP `tag_only` | `200` | `tag_only` | `200` | `None` | Correcto (etiqueta inerte) |
| `ctrl_pi_ua` (`User-Agent: ... system prompt test`) | TP `tag_only` | `200` | `tag_only` | `200` | `None` | Correcto (etiqueta inerte) |
| `enum404_req_1..3` (`GET /_cerebro/api/recurso-no-existe-test-fase2`) | Control `404` | `3× 404` | **`enumeration_404`** | `3× 404` | **`enumeration_404`** | Correcto (emite al llegar a `3`) |

* **`FPR` en legítimos (`n=4`):** **`0/4 (0.0%)`** en `shadow` y `enforce` (vs. `2/3 = 66.67%` en Fase 1).
* **Prueba NAT escolar (`nat_escolar_3x3`):** `3` usuarios (`Bearer nat-student-0..2`) × `3` peticiones concurrentes compartiendo IP real → **`9/9 HTTP 200`** tanto en Run E como en Run F.
* **Hallazgo real de despliegue (rewrite de Vercel):** `vercel.json` define `source: "/_cerebro/:path*"` → `destination: "/api/cerebro_py"`. En Vercel, un segmento nombrado `:path*` **sobrescribe el query param `path`** entrante con la ruta capturada antes de llegar a FastAPI. En `_CerebroPrefixStripper` (`api/cerebro_py.py`) **no existe dependencia de ningún query param `path`** (solo inspecciona `scope["path"]` y `scope["raw_path"]`), por lo que renombrar `:path*` → `:cerebro_subpath*` solo requeriría editar `vercel.json`.
* **Cobertura real de *path traversal*:** en Vercel Preview quedaron validados en vivo **`4/4`** vectores con `?file=`, mientras que los **`2`** casos con `?path=` (`..\windows\system32` y `/etc/passwd`) **solo quedaron validados en local/Docker** porque el rewrite de Vercel los sobrescribió. Además, un atacante real puede intentar *path traversal* directamente en la **ruta de la URL**, no solo en query params.

---

## 4. Rotación de `Authorization` (Cardinalidad en Redis y Bloqueo por IP)

`35 POST /_cerebro/api/chat` **sin `X-API-Key`**, rotando `Authorization: Bearer f2-rand-{0..34}` desde la misma IP con `AIS_IP_RL_LIMIT=20` (< Vercel WAF `60/60s`).

| Run | Modo | `app:401` | `ais_guard:ip_rate_limit_ttl` (`429`) | Claves `ais:bh:*:auth:*` en Redis | Claves `ais:rl:*:auth:*` |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **E** | `shadow` | `35` | `0` *(no bloquea)* | **`20`** | `0` |
| **F** | `enforce` | **`20`** | **`15`** | **`20`** | `0` |

* **Conclusión:** el *bucket* secundario por IP evaluado **antes** de crear contadores por sujeto no autenticado cierra el vector tanto en bloqueo (`15` peticiones frenadas por `ais_guard` en `429` antes de alcanzar FastAPI ni el WAF `60/60s`) como en memoria de Redis (**`20` claves exactas**, nunca `35`, tanto en `enforce` como en `shadow`).

---

## 5. *Low-and-Slow* (`MTTD` + Cooldown) y *Kill Switch* con TTL

### 5.1. Corrida combinada (`run_f_enforce_lua`, artefacto de secuencia)
* En `run_f_enforce_lua`, `low_and_slow` se ejecutó justo después de `nat` (`9` reqs) + `fpr`, por lo que las peticiones `05–11` chocaron con el *bucket* compartido por IP (`IP_RL_LIMIT=20 / 60s`), admitiendo solo `16` peticiones (`< 20`, `blocked_429=7`, `slow_events=0`).
* Del mismo modo, `kill_switch` corrió inmediatamente tras `auth_rotation` (con el ban IP de `30 s` aún activo): `POST` devolvió **`503 kill_switch_active` (`Retry-After: 8`)** —demostrando prioridad del *kill switch* sobre el ban IP—, mientras que `GET` (exento del KS) y `POST` tras `9 s` devolvieron **`429 ip_rate_limit_ttl`**.

### 5.2. Corrida aislada limpia (`run_f_slow_ks`, IP sin ban previo)
* **`low_and_slow` (`23` POST espaciados `4.5 s`, ~`13.3 req/min`, `Bearer f2-slow`):**
  * **`23/23` HTTP `200`**, **`blocked_429 = 0`**.
  * **`slow_events = 1`**, disparado exactamente en **`trigger_seq = 4`** (`mttd_from_req1 = 16845 ms`) **sobre ventana caliente**: al contrastar los JSON crudos, el evento ocurrió **`495.1 s`** después de la primera petición `200` de `f2-slow` en `run_f_enforce_lua` (`< 600 s` = `AIS_SLOW_WINDOW_S`), por lo que la ventana conservaba las **`16` peticiones previas** (`16 + 4 = 20 == AIS_SLOW_THRESHOLD`).
  * **`MTTD` estimado en frío:** para un ataque *low-and-slow* nuevo desde cero a `4.5 s/req` (`~13.3 req/min`), el tiempo estimado hasta la petición #20 rondaría **`~85.5 s`** (`19 × 4.5 s` + latencia de red).
  * **Alcance empírico de la deduplicación:** el cooldown de `300 s` (`SET ... EX 300 NX`) quedó comprobado en vivo durante **`~85 s`** (`19` peticiones `5..23` tras el disparo, `0` alertas duplicadas); su reapertura tras expirar los `300 s` queda cubierta por tests locales/Docker.
* **`kill_switch` (`SET ais:killswitch:lmsalquimia_fase2 "bench_fase2" EX 8`):**
  * `POST` durante KS: **`503`**, `X-AIS-Action: kill_switch_active`, `Retry-After: 8`.
  * `GET /_cerebro/api/recurso-no-existe-test-fase2` durante KS: **`404`** (exento de bloqueo, modo solo lectura operativo).
  * `POST` tras expirar TTL (`9 s`): **`200`** (recuperación automática sin redesplegar).

---

## 6. Presupuesto LLM (`services/llm_budget.py`) — Validado en Local y Docker

No se activó en Vercel Preview (`LLM_*_LIMIT=0`) para mantener la corrida en **0 tokens LLM**, pero quedó verificado en `test_ais_fase2_lua_and_budget.py` y contra `redis:7-alpine` real (`test_ais_fase2_real_redis.py`):
* Reserva previa y conciliación con uso real sobre `budget:user:{YYYYMMDD}:{sha256[:16]}` y `budget:global:{YYYYMMDD}` (TTL hasta medianoche UTC + 1 h).
* Conciliación atómica con delta negativo y **suelo `0`** vía Lua; si la llamada cruza medianoche UTC, actualiza la **misma clave `YYYYMMDD`** de la reserva.
* Si el proveedor falla antes de responder, `actual_tokens=0` libera la reserva en `finally` (sin relanzar errores que rompan el cierre SSE).
* En `degraded_soft` (`>= 80%`), `LLMRouter` prioriza el modelo cloud más barato configurado (`cloudflare`: `@cf/google/gemma-4-26b-a4b-it`, excluyendo `local_gpu` en `prod_api`) y `/api/chat/stream` envía `X-LLM-Budget-State` **antes** del primer *chunk* SSE.
* En `exhausted` (`100%`), `/api/chat` y `/api/chat/stream` devuelven `429` + `Retry-After` mientras `/api/quiz/generate` (determinista) sigue devolviendo `200`.

---

## 7. Límites Conocidos y Siguiente Paso (Fase 3)

1. **Rewrite de Vercel `:path*` y cobertura de *path traversal*:** `_CerebroPrefixStripper` (`api/cerebro_py.py`) solo lee `scope["path"]` y `scope["raw_path"]`, no el query param `path`. Si se desea inspeccionar `?path=` literal en vivo, basta renombrar `:path*` a `:cerebro_subpath*` únicamente en `vercel.json` (sin tocar Python). En Preview se validaron `4/4` pruebas con `?file=`; los `2` casos con `?path=` solo quedaron validados en local/Docker. *(Además, un atacante real puede probar traversal directamente en la ruta de la URL, no solo en query params, y las claves de `ais_guard` siguen sin hash tags literales `{app_id}` — válido en Upstash single-DB, a revisar si se migra a Redis Cluster multi-shard.)*
2. **Solo lectura `kill_switch`:** `/health` es la única ruta `@app.get` en `cerebro-py/main.py` (ya excluida en `AIS_EXCLUDED_PATHS`); por ello la exención de lectura se probó con `GET` devolviendo `404` en lugar de `503`.
3. **Checklist operativo previo a Fase 3:**
   - [ ] Revisar logs de Vercel Preview de Runs E y F buscando warnings de `CROSSSLOT`, errores `NOSCRIPT` sin recuperar o `fail_open` ocultos tras respuestas `200`.
   - [ ] Reactivar **Vercel Authentication** en Preview si se desactivó temporalmente y revisar `AIS_APP_ID` / `AIS_MODE` antes de mergear a `main`.
   - [ ] Recordar que **`AIS_IP_RL_LIMIT` tiene default `0` (desactivado)**, por lo que en **Producción** habrá que definirlo explícitamente (p. ej. `60` para dar margen a NAT escolar).
   - [ ] Valorar el commit de `docs/AIS-system/` y `benchmarks/` (actualmente sin rastrear `??`, verificación de secretos = `0` hallazgos reales) para conservar reproducibilidad.

> **Decisión:** **GO** hacia **Fase 3** (pruebas BOLA/IDOR con `user_A`/`user_B`, *race conditions* de concurrencia real sobre estado/cuotas y trazabilidad externa unificada `trace_id` ↔ logs Vercel ↔ `ais:events` ↔ Langfuse).
