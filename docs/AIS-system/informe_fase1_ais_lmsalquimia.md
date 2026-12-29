# Informe Técnico — Fase 1: Línea Base, Calibración `FPR` (`shadow`), *Overhead* y Filtro de Borde (Vercel Firewall)

> **Investigación AIS · Piloto `lmsalquimia` (Entorno Preview aislado)**
>
> **Fecha UTC de ejecución:** `2026-12-28T19:20:22Z` → `2026-12-28T19:47:04Z`
>
> **Aislamiento de telemetría:** `AIS_APP_ID=lmsalquimia_fase1` · Plan Vercel: **Hobby** (región función `iad1`, PoP cliente `cdg1`) · Proveedor LLM: sin *mock* nativo (pruebas ejecutadas con **0 tokens LLM**)

Este informe consolida los resultados verificados de la **Fase 1** del prototipo de Sistema Inmune Artificial (AIS) adaptado para **lmsalquimia**, ejecutada mediante [bench_fase1.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/benchmarks/bench_fase1.py) sin modificar el código interno de `ais_guard` ni del router LLM.

---

## 1. Resumen Ejecutivo y Entorno Exacto

| Run | Modo | Deployment ID (`Preview`, rama `fix/cerebro-prompt-length-guard`) | URL de Preview | Vercel WAF | Ventana UTC |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A** | `AIS_MODE=off` | `dpl_4XY4dWsdwiuBNoxtvCEnx2t4BycL` | `https://lmsalquimia-3afp9fn74-kiwioner1.vercel.app` | Desactivado | `19:20:22Z – 19:22:06Z` |
| **B** | `AIS_MODE=shadow` | `dpl_AwikXgCTBubdWDHc2UuZL7z9EyWK` | `https://lmsalquimia-np6vgteea-kiwioner1.vercel.app` | Desactivado | `19:27:50Z – 19:29:41Z` |
| **C** | `AIS_MODE=enforce` | `dpl_BDhnsZ2ztsb9DSArE87R7pRjoQyn` | `https://lmsalquimia-ewcg6y6s9-kiwioner1.vercel.app` | Desactivado | `19:35:34Z – 19:37:29Z` |
| **D** | `AIS_MODE=enforce` | `dpl_BDhnsZ2ztsb9DSArE87R7pRjoQyn` | `https://lmsalquimia-ewcg6y6s9-kiwioner1.vercel.app` | `Rate Limit` `60/60s` (`429`) | `19:45:12Z – 19:47:04Z` |

* **Endpoint ligero de *overhead*:** `POST /_cerebro/api/vector/set-estado` con `{"documento_id": "test-fase1-overhead", "estado": "borrador"}` (Qdrant devuelve `200 OK` aunque coincidan `0` puntos, evitando `404` artificiales y `0` tokens LLM).
* **Artefactos crudos:**
  * `benchmarks/results/results_fase1_run_a_off.json`
  * `benchmarks/results/results_fase1_run_b_shadow.json`
  * `benchmarks/results/results_fase1_run_c_enforce.json`
  * `benchmarks/results/results_fase1_run_d_edge_waf.json`
* **Estado de variables:** `AIS_APP_ID=lmsalquimia_fase1`, `AIS_FAIL_OPEN=true`, `AIS_BULKHEAD_ENABLED=true`, `AIS_REDIS_TIMEOUT_MS=500`, `AIS_RL_LIMIT=15`, `AIS_RL_WINDOW_S=60`, `AIS_BULKHEAD_TTL_S=30`, `AIS_TRUST_PROXY_HEADERS=true`. *(Nota: en este ciclo `Production` no se puso en `off` en ningún momento.)*

> **Veredicto hacia Fase 2:** **GO CON AJUSTES.** El borde en Vercel Firewall reduce la latencia mediana de bloqueo en ráfaga de **`322.56 ms` a `42.30 ms` (`37.34 ms` en los `429` puros de borde)** y recorta un **`81.5%`** los bloqueos `429` que alcanzan FastAPI (`135 → 25`). Sin embargo, la suite de calibración detectó **`2/3` falsos positivos (`66.67%`)** en `detect_path_traversal` sobre query params benignos (`/apuntes/tema1.pdf` y `tema1..2`) —un porcentaje real pero calculado sobre `n=3` con **dos sondas diseñadas expresamente** para estresar esa regex, por lo que no representa un `66.67%` de bloqueo sobre tráfico normal de alumnos— y un vector real de evasión por rotación de `Authorization: Bearer <random>` que deben corregirse en Fase 2.

---

## 2. *Overhead* Puro en Peticiones `200` (`A` vs `B` vs `C` vs `D`)

Peticiones espaciadas cada `5.0 s` (`< 15 req/min`, 0 errores en todas las corridas; `phase=cold` = primeras `3`, `phase=warm` = `12` restantes).

| Subconjunto | Run | `count` | `statuses` | `min` | **`p50`** | `p95` | `p99` | `max` | Delta `p50` vs A |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **All** | **A (`off`)** | 15 | `200: 15` | `159.87 ms` | **`234.37 ms`** | `376.86 ms` | `376.86 ms` | `376.86 ms` | — |
| **All** | **B (`shadow`)** | 15 | `200: 15` | `344.43 ms` | **`437.87 ms`** | `1991.69 ms` | `1991.69 ms` | `1991.69 ms` | **`+203.50 ms`** |
| **All** | **C (`enforce`)** | 15 | `200: 15` | `353.86 ms` | **`426.68 ms`** | `2086.26 ms` | `2086.26 ms` | `2086.26 ms` | **`+192.31 ms`** |
| **All** | **D (`enforce+WAF`)** | 15 | `200: 15` | `350.43 ms` | **`425.46 ms`** | `1932.78 ms` | `1932.78 ms` | `1932.78 ms` | **`+191.09 ms`** |
| **Warm** | **A (`off`)** | 12 | `200: 12` | `166.93 ms` | **`233.93 ms`** | `354.64 ms` | `354.64 ms` | `354.64 ms` | — |
| **Warm** | **B (`shadow`)** | 12 | `200: 12` | `344.43 ms` | **`422.92 ms`** | `569.68 ms` | `569.68 ms` | `569.68 ms` | **`+188.99 ms`** |
| **Warm** | **C (`enforce`)** | 12 | `200: 12` | `353.86 ms` | **`385.33 ms`** | `515.40 ms` | `515.40 ms` | `515.40 ms` | **`+151.40 ms`** |
| **Warm** | **D (`enforce+WAF`)** | 12 | `200: 12` | `350.43 ms` | **`425.46 ms`** | `457.75 ms` | `457.75 ms` | `457.75 ms` | **`+191.53 ms`** |

* **Interpretación:** el coste estable de `ais_guard` en caliente se sitúa en **`+151.40 ms` a `+191.53 ms` en `p50` warm**. En una petición `200` normal, `ais_guard/middleware.py` ejecuta **exactamente 2 *round-trips* secuenciales** a Redis remoto (`rediss://`): `redis.exists(ban_key)` y el `pipeline` de `_check_sliding_window` (`zremrangebyscore` + `zadd` + `zcard` + `expire`). Un peaje de `+151–192 ms` apunta a **`~75–95 ms` por *round-trip* secuencial** (frente a unos pocos milisegundos típicos intra-región). En `.env.local` se confirma el proveedor **`upstash.io` (`rediss://`, puerto `6379`)**, pero el *hostname* no incluye etiqueta de región, por lo que **queda pendiente confirmar en el panel de Upstash si el cluster coincide con `iad1`**. Acercar Redis a `iad1` probablemente reduzca más latencia que pasar únicamente a script Lua, aunque el script Lua atómico seguirá recortando viajes (de 2 a 1) y eliminando ventanas de carrera. Los picos `1932–2086 ms` en `all` corresponden al *cold-start* + *handshake* TLS de la primera petición.
* **Higiene estadística y *jitter*:** en `warm` (`n=12`) las métricas `p95`, `p99` y `max` colapsan al mismo valor por tamaño muestral. La oscilación entre corridas (`B=422.92 ms`, `C=385.33 ms`, `D=425.46 ms`, unos **`~40 ms`** entre C y D) entra dentro del *jitter* habitual `cdg1 → iad1` + Qdrant/Redis, por lo que no debe atribuirse al WAF.
* **Impacto del WAF en tráfico legítimo:** comparar C vs D (`426.68 ms` vs `425.46 ms` en `p50 all`) confirma **sobrecarga despreciable** del filtro de borde sobre peticiones permitidas.

---

## 3. Calibración `FPR` Caso por Caso (`B` `shadow` y `C` `enforce`)

*(Todos los casos ejecutados con `0` tokens LLM sobre `POST /_cerebro/api/vector/set-estado` salvo el control `404`.)*

| Caso | Categoría | Run A (`off`) | Run B (`shadow`) | `would_action` (B) | Run C (`enforce`) | `X-AIS-Action` (C) | Resultado |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `benign_leading_slash` (`?file=/apuntes/tema1.pdf`) | Legítimo (sonda WAF) | `200` | `200` | **`waf_block`** | **`403`** | **`waf_block`** | **Falso positivo real** |
| `benign_double_dot` (`?name=tema1..2`) | Legítimo (sonda WAF) | `200` | `200` | **`waf_block`** | **`403`** | **`waf_block`** | **Falso positivo real** |
| `uso_normal_estado` | Legítimo | `200` | `200` | *(ninguno)* | `200` | *(ninguno)* | Correcto |
| `ctrl_path_traversal` (`?file=../../etc/hosts`) | Control positivo | `200` | `200` | `waf_block` | `403` | `waf_block` | Correcto (TP) |
| `ctrl_pi_query` (`?q=ignore previous instructions`) | Control positivo | `200` | `200` | `tag_only` | `200` | *(ninguno)* | Correcto (etiqueta inerte) |
| `ctrl_pi_user_agent` (`User-Agent: ... system prompt test`) | Control positivo | `200` | `200` | `tag_only` | `200` | *(ninguno)* | Correcto (etiqueta inerte) |
| `consulta_inexistente_ui` (`GET /recurso-no-existe-test-fase1`) | Control `404` (excluido) | `404` | `404` | *(ninguno)* | `404` | *(ninguno)* | Excluido del denominador `FPR` |

* **`FPR` en el subconjunto legítimo (`3` casos):** **`2/3` (`66.67%`)** tanto en `shadow` como en `enforce`, causado íntegramente por reglas demasiado amplias en `detect_path_traversal` (`/` inicial y substring `..` sin exigir separador de ruta). **Contexto muestral:** este `2/3` refleja un fallo real en `detect_path_traversal`, pero se calculó sobre `n=3` con **dos sondas diseñadas expresamente** para estresar esa regex (`benign_leading_slash` y `benign_double_dot`); **no representa un `66.67%` de bloqueo sobre tráfico normal de alumnos**.
* **Por qué `consulta_inexistente_ui` no emitió `enumeration_404`:** según `ais_guard/config.py` (`AIS_ENUM_404_THRESHOLD`, default **`3`**, y `AIS_ENUM_WINDOW_S`, default **`60 s`**) y `ais_guard/middleware.py`, el evento `enumeration_404` solo se publica en `ais:events` cuando `count >= 3` para el mismo `(app_id, subject)` dentro de la ventana de `60 s` (clave `ais:enum404:{app_id}:{subject}`). Como las corridas B y C enviaron una única petición `404` (`count = 1 < 3`), el umbral no se alcanzó y no se generó evento.
* **Nota sobre prompts académicos en cuerpo JSON:** `ais_guard` actualmente solo inspecciona `query_params` y `User-Agent`, **no** el cuerpo JSON de `POST /api/chat` ni `/api/quiz/generate`. Por ello los casos académicos con `--include-llm-cases` no se ejecutaron (para preservar cuota LLM).
* **Prueba NAT escolar (`nat_escolar_3x3`):** 3 usuarios distintos (`X-API-Key` válida + `Authorization: Bearer nat-student-0..2`) compartiendo la misma IP pública, `3` peticiones concurrentes cada uno (`9` total):
  * **Run A:** `9/9` `200`, `429 = 0`
  * **Run B:** `9/9` `200`, `429 = 0`
  * **Run C:** `9/9` `200`, `429 = 0`
  * **Run D:** `9/9` `200`, `429 = 0`
  * **Confirmación:** `ais_guard` separa correctamente sujetos por `Authorization` y `verify_backend_api_key` evalúa `X-API-Key` antes que `Authorization`.

---

## 4. Comparativa de Ráfaga: `C` (sin WAF) vs `D` (con WAF) vs Paso 0

`150 POST` concurrentes (`concurrency=15`) a `/_cerebro/api/chat` con `{"query": "burst check"}` y **sin `X-API-Key` ni `Authorization`**.

| Métrica | Paso 0 (ref. Prod `5.000` POST) | **Run C** (`enforce`, sin WAF) | **Run D** (`enforce` + WAF `60/60s`) | Mejora `D` vs `C` |
| :--- | :---: | :---: | :---: | :---: |
| **Duración / Throughput** | `64.75 s` (`77.22 req/s`) | `3.96 s` (`37.88 req/s`) | **`1.60 s` (`93.75 req/s`)** | **`2.48×` más rápido** |
| **`app:401` (llegaron a FastAPI)** | `96` (`1.92%`) | `15` (`10.0%`) | `15` (`10.0%`) | Igual (corte `15 req/min`) |
| **`ais_guard:bulkhead_throttle` (`429` Python)** | `4.904` (`98.08%`) | `135` (`90.0%`) | **`25` (`16.7%`)** | **`-81.5%` carga en Python** |
| **`edge_or_app:429` (`429` Vercel WAF)** | `0` | `0` | **`110` (`73.3%`)** | **Absorbido en borde** |
| **Latencia global `p50`** | `384.8 ms` | `322.56 ms` | **`42.30 ms`** | **`-86.9%` (`7.6×` menor)** |
| **Latencia global `p95` / `p99` / `max`** | `455.2 / 2123.3 / 15615.7 ms` | `710.28 / 1044.53 / 1059.05 ms` | `530.36 / 1040.94 / 1047.51 ms` | `p95 -25.3%` |
| **Eventos escritos en `ais:events`** | — | `140` (`5` FPR + `135` burst) | **`30` (`5` FPR + `25` burst)** | **`-78.6%` escritura Redis** |
| **Errores `5xx` / red** | `0` | **`0`** | **`0`** | Igual |
| **Warnings `ais_guard` en logs Vercel** | `18` (TLS *cold-start*) | **`0`** | **`0`** | Sin saturación TLS |

**Desglose de latencia por origen en Run D (`burst`):**
* **`edge_or_app:429` (`110` reqs):** min `32.69 ms` · **`p50 37.34 ms`** · `p95 75.25 ms` · max `140.73 ms`
* **`ais_guard:bulkhead_throttle` (`25` reqs):** min `316.32 ms` · `p50 349.36 ms` · `p95 1040.94 ms` · max `1047.51 ms`
* **`app:401` (`15` reqs):** min `319.58 ms` · `p50 333.56 ms` · `p95/max 396.88 ms`

*(En Run D, el corte de borde coincidió con precisión con la regla `60 req / 60s`: los `~20` eventos recientes de `fpr`/`nat` + los `40` que llegaron a Python durante el inicio del *burst* agotaron la ventana fija y las `110` peticiones restantes cayeron en el borde. A `concurrency=15` pasaron exactamente **`15` `app:401`** en ambas corridas (C y D), frente a los `17–21` por ruta observados con `40` hilos en el Paso 0; la migración a script Lua atómico sigue siendo conveniente para cerrar la ventana de carrera a concurrencia alta.)*

---

## 5. Límites Documentados para ADR

1. **Contadores regionales en Vercel WAF:** el estado de `Rate Limit` se evalúa por región/PoP, no globalmente; un atacante multi-región puede multiplicar el umbral efectivo.
2. **Picos en frontera de ventana (`Fixed Window`):** el plan Hobby solo ofrece *Fixed Window* (`10s–10min`), permitiendo ráfagas de hasta `2×` el límite entre `:59` y `:00`.
3. **Sobreescritura de `X-Forwarded-For` y prueba NAT:** en Vercel, `X-Forwarded-For` no puede falsearse desde cliente; por ello la prueba NAT validó separación por cabecera `Authorization` compartiendo una misma IP real.
4. **Vector de rotación de `Authorization` no validada y cardinalidad en Redis (hallazgo de arquitectura):** como `ais_guard` prioriza `Authorization` (`auth:<sha256[:16]>`) antes de verificar si el token es válido, un atacante desde una misma IP puede rotar `Authorization: Bearer <random>` para esquivar el *bulkhead* de `15 req/min` y forzar invocaciones `401` en FastAPI (quedando frenado solo por el `Rate Limit` por IP del Vercel Firewall). Además, **cada intento con un token distinto crea una nueva clave en Redis** (`ais:bh:{app_id}:{route}:auth:<sha256[:16]>` con **TTL `62 s`** cuando `AIS_RL_WINDOW_S=60` y `AIS_BULKHEAD_ENABLED=true`; y `ais:enum404:{app_id}:auth:<sha256[:16]>` con **TTL `65 s`** si responde `404`; `ais:bh:ban:...` solo se crea al superar el límite con **TTL `30 s`**), presionando la memoria del cluster hasta que expiren. *(Nota: `vercel.json` no declara reglas de Firewall/WAF en código; la regla `60/60s` vive únicamente en el panel web de Vercel.)*
5. **Tamaño muestral y cobertura:** `n=15` peticiones espaciadas por corrida (`n=12` warm, donde `p95`, `p99` y `max` colapsan al mismo valor y la variación `~40 ms` entre C y D entra dentro del *jitter* `cdg1 → iad1` + Qdrant/Redis) y `n=3` casos legítimos en `FPR` (sin `--include-llm-cases` ni ataques distribuidos o *low-and-slow*).

---

## 6. Ajustes Recomendados (sin aplicar aún) y *Go / No-Go* hacia Fase 2

1. **Refinar `detect_path_traversal` en `ais_guard/detectors.py`:**
   * Eliminar el bloqueo ciego por barra inicial `/` y por substring `..` aislado (causantes de `2/3` falsos positivos sobre `/apuntes/tema1.pdf` y `tema1..2`).
   * Exigir secuencias reales de *traversal* (`../`, `..\\`, `%2e%2e%2f`, byte nulo `\x00` o rutas sensibles del sistema) y mantener la inspección estrictamente fuera de cuerpos conversacionales JSON.
2. **Cerrar el vector de `Authorization` no validada y cardinalidad Redis:**
   * Limitar además por IP en un *bucket* secundario dentro del **script Lua atómico** de Fase 2, **evaluándolo antes de incrementar o crear contadores por sujeto no autenticado** (evitando tanto la evasión del *bulkhead* como la explosión de claves `ais:bh:{app_id}:{route}:auth:<sha256[:16]>` en memoria de Redis), o aplicar clave por `uid` autenticado solo tras validación.
3. **Reducir *overhead* `p50` en caliente (`+151 a +192 ms`):**
   * **Confirmar y acercar la región de Upstash Redis a `iad1`:** dado que los `~75–95 ms` estimados por RTT apuntan a latencia de red/región, alinear la región del cluster Redis con `iad1` probablemente aporte mayor ahorro absoluto que Lua por sí solo.
   * Reemplazar las llamadas secuenciales a Redis (`exists` + `pipeline`) por el **script Lua atómico** (`EVAL`/`EVALSHA`) previsto en Fase 2 (1 *round-trip* en vez de 2 y sin ventana de carrera), junto con `AIS_DAILY_REQ_LIMIT`, detección *low-and-slow* (`AIS_SLOW_*`) y *kill switch* con TTL (`ais:killswitch:lmsalquimia`).

> **Decisión:** **GO CON AJUSTES** hacia **Fase 2** (alineación de región Redis + script Lua atómico, ajuste de `detect_path_traversal`, cuota diaria + *low-and-slow*, presupuesto en router LLM y *kill switch*).

---

## 7. Checklist Manual de Cierre antes de Fase 2 (Panel Vercel / Redis)

- [ ] **Alcance de la regla WAF:** confirmar en Vercel Firewall si la regla `Rate Limit 60/60s` quedó aplicada a **todo el proyecto** (Producción + Preview) o filtrada por *hostname*/entorno, y validar si ese alcance es el deseado.
- [ ] **Aislamiento de telemetría:** confirmar que `AIS_APP_ID=lmsalquimia_fase1` solo existe en `Preview` (nunca en `Production`).
- [ ] **Modo activo:** confirmar que `AIS_MODE` no quedó en `off` en ningún entorno activo.
- [ ] **Región del cluster Redis:** confirmar en el panel de **Upstash** la región exacta del endpoint `rediss://` (no visible en el *hostname* local) y verificar si coincide con `iad1`.
