# Documentación — Alquimia LMS

> **Índice único de documentación.** Usa este archivo como punto de entrada para distinguir qué documentos reflejan el estado vigente del proyecto y cuáles son archivo histórico.

---

## Stack Consolidado Vigente

| Capa | Herramienta canónica | Notas |
|---|---|---|
| **Frontend & BFF** | Next.js 16 (App Router) + React 19 + TypeScript + Tailwind v4 | SSR, Route Handlers, `middleware.ts` |
| **Estado global (UI)** | **Zustand** | `@nanostores/react` retirado (sin uso real) |
| **Datos, Auth & Realtime** | **Supabase** (`@supabase/ssr`, PostgreSQL, RLS, Triggers, Realtime) | Migraciones en `supabase/migrations/` |
| **Caché & Rate Limiting** | **Upstash Redis** | Degradación elegante si no está configurado |
| **Storage & Async Jobs** | **AWS S3** (AES256, Presigned URLs) + **SQS/DLQ** + **ECR/Lambda** | Declarado como código en `infra/` (Terraform) |
| **Motor IA / ETL** | **`cerebro-py`** (FastAPI + Pydantic v2 + PyMuPDF) | `n8n` retirado por completo |
| **Vectorstore (RAG)** | **Qdrant** (`cerebro-py/services/vector_repository.py`) | Búsqueda híbrida densa + dispersa; `vectorstore_supabase.py` retirado |
| **Testing & Calidad** | Vitest (`src/__tests__/`), Playwright (`e2e/`), pytest (`cerebro-py/tests/`) + `evals/` | Gate de calidad en CI |

---

## Documentos Vigentes

- **Visión y arquitectura maestra:** [CONTEXT.md](../CONTEXT.md)
- **Decisiones de arquitectura (ADRs):** [architecture/decisions.md](./architecture/decisions.md)
- **Infraestructura AWS / Terraform:** [infra/README.md](../infra/README.md)
- **Matriz RLS de seguridad SQL:** [supabase/RLS_MATRIX.md](../supabase/RLS_MATRIX.md)
- **Política de seguridad:** [SECURITY.md](../SECURITY.md)
- **Planes de trabajo activos (`docs/deuda-tecnica/` y `docs/plans/`):**
  - [implementation-plan-deuda-tecnica.md](./deuda-tecnica/implementation-plan-deuda-tecnica.md) *(En ejecución)*
  - [informe-deuda-tecnica.md](./deuda-tecnica/informe-deuda-tecnica.md)
  - [consolidacion-deuda-tecnica-implementation-plan.md](./deuda-tecnica/consolidacion-deuda-tecnica-implementation-plan.md) *(Fases 1–5 aplicadas)*
  - [pipeline-ingesta-salud-fiable-implementation-plan.md](./plans/pipeline-ingesta-salud-fiable-implementation-plan.md)
  - [salto-9-5-cloud-rag-evals-implementation-plan.md](./plans/salto-9-5-cloud-rag-evals-implementation-plan.md)

## Auditorías e Informes

- [auditorias/](../auditorias/) — Informes puntuales (seguridad, benchmark AWS, evals RAG).
- [.github/checklist-audit/](../.github/checklist-audit/) — Checklists e informes de auditoría de seguridad crítica.
- [audit/AUDIT.md](../audit/AUDIT.md) — Registro consolidado de auditoría.

## Archivo Histórico / Referencia de Fases

- [estrategia/README.md](./estrategia/README.md) — Hoja de ruta por fases (0–4).
- `docs/archive/` — Planes antiguos conservados únicamente como histórico.

---

## Deuda técnica conocida (en remediación)

- Ver diagnóstico completo y plan de remediación en [docs/deuda-tecnica/](./deuda-tecnica/informe-deuda-tecnica.md).
- **Evolución de producto futura:** métricas de tráfico real, pruebas de carga y alertas automatizadas sobre DLQ / latencia `p95`.
