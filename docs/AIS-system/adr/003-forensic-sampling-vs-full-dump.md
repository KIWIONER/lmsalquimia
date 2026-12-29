# ADR-003: Muestreo forense frugal (`1–3` por grupo) frente a volcado completo

- **Estado:** Aceptado (2026-12-29)
- **Contexto:** Enviar cada evento bruto de `ais:events` a un LLM durante una ráfaga volumétrica o un ataque *enumeration* dispara el coste de tokens y diluye la atención del modelo (*attention dilution*).
- **Decisión:** `group_and_sample()` agrupa eventos por `(app_id, vector, route)`, calcula primero estadísticas exactas del grupo completo (`total_events`, `distinct_subjects`, `distinct_ips`, `shared_nat_suspected`, `group_trace_ids`) y selecciona entre **`1` y `3` muestras diversas** priorizando: (1) intentos de *prompt injection*, (2) eventos de alta señal (`waf_block`, `bulkhead_throttle`, `403/429/503`), (3) sujetos y firmas distintas.
- **Evidencia (`benchmarks/results/results_fase5_abc.json`, `Mode C`, `sample_size=2`):**
  - Batch real generado en el benchmark: **`40` eventos en `5` grupos → `9` muestras analizadas** (`31` omitidas).
  - Tokens estimados *naive*: **`7444`** vs. muestreo: **`1550`** → **ahorro global del `79.18%`**.
  - Desglose por tipo de grupo: ráfaga `volumetric_burst` (`25` eventos → `2` muestras, **`92.0%`** reducción); `path_traversal` y `prompt_injection_suspected` (`5 → 2`, **`60.0%`**); `enumeration_404` (`4 → 2`, **`50.0%`**); singleton (`1 → 1`, **`0.0%`**).
  - Coste local del worker determinista: **`31.25 ms` CPU**, **`30.387 ms` wall**, **`153.2 KB`** pico heap (`tracemalloc`).
- **Consecuencias:**
  - (+) Recorte drástico de tokens (`~79%` en tráfico mixto y `>90%` en ráfagas) sin perder conteos exactos de impacto ni evidencia clave.
  - (−) En incidentes *singleton* (`total_events=1`), el ahorro es **`0.0%`**, y si un grupo excede `3` muestras con payloads radicalmente distintos, el operador humano debe consultar el stream `ais:events` o `group_trace_ids` para inspección profunda.
