# ADR-001: Cero LLM en el camino crítico (*hot path*)

- **Estado:** Aceptado (2026-12-29)
- **Contexto:** `lmsalquimia` opera sobre FastAPI *serverless* (Vercel) y Redis remoto (`rediss://`, Upstash). Cada petición HTTP en `/_cerebro/api/*` está sujeta a latencia de red, *cold starts* y economía unitaria de tokens.
- **Decisión:** Ninguna decisión de admisión, *rate limiting*, *bulkhead*, WAF-lite, cuota diaria, *low-and-slow* ni *kill switch* puede invocar un LLM en caliente. Toda la contención en el *hot path* vive en `ais_guard` usando reglas deterministas + script Lua atómico en Redis (`1` RTT con `EVALSHA` y fallback `EVAL` ante `NOSCRIPT`).
- **Evidencia:**
  - En local (Docker `redis:7-alpine`, `n=300` legítimas, `20` warmup): `Mode C` (`ais_full` con Lua) mantiene `p50=4.195 ms` y `p99=9.991 ms` con **`0.0%` FPR** y **`1` RTT** de red por petición (frente a `~2` RTT en `Mode B`), con **0 tokens LLM**.
  - En referencia histórica Vercel Preview + Upstash (F2): pasar de `2` RTT secuenciales a `1` RTT Lua redujo el `min warm` en `~97.64 ms` (`353.86 → 256.22 ms`).
  - Un LLM local (`gemma4:12b`) tarda `~6–7 s` por *única* llamada de triaje; incluirlo en caliente multiplicaría la latencia por `>1000×` y abriría un vector de *Denial of Wallet* trivial.
- **Consecuencias:**
  - (+) Latencia predecible, resiliencia (`AIS_FAIL_OPEN=true`), y cero superficie de *prompt injection* para bloquear/permitir tráfico HTTP.
  - (−) La detección sintáctica en entrada no comprende semántica compleja ni sustituye RBAC/RLS/BOLA en la capa de negocio (Fase 3).
