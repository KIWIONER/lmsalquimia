# Alquimia LMS

[![CI Quality Gate](https://github.com/KIWIONER/lmsalquimia/actions/workflows/ci.yml/badge.svg)](https://github.com/KIWIONER/lmsalquimia/actions/workflows/ci.yml)
![Next.js 16](https://img.shields.io/badge/Next.js-16-black)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB)
![Supabase](https://img.shields.io/badge/Supabase-Auth%20%26%20RLS-3ECF8E)
![AWS Terraform](https://img.shields.io/badge/AWS-SQS%20%7C%20S3%20%7C%20Lambda-FF9900)
![Qdrant](https://img.shields.io/badge/Qdrant-Hybrid%20RAG-DC244C)

**Plataforma EdTech Interactiva de Ciencias de la Salud y Ciencias Exactas** (Medicina, Nutrición y Dietética como vertical piloto, Química, Bioquímica y Física) impulsada por micro-learning por tarjetas, visor PDF sincronizado, evaluaciones adaptativas, planificación Kanban/Calendario (`.ics`) y una arquitectura híbrida observable con tolerancia cero a alucinaciones numéricas o clínicas.

> **Documento Maestro:** [`CONTEXT.md`](./CONTEXT.md) · **Decisiones y Trade-offs:** [`docs/architecture/decisions.md`](./docs/architecture/decisions.md)

---

## 1. Problema que Resuelve y Dominio

En formación científica y sanitaria, un chatbot genérico sobre PDFs es insuficiente e inseguro: un error en unidades (`mg` vs. `µg`, `kcal`, `mol/L`, `UI`) o en dosis clínicas invalida el aprendizaje. **Alquimia LMS** combina:
- **Micro-learning activo:** tarjetas estructuradas, subrayado, visor PDF sincronizado y tutoría proactiva disparada por trigger SQL ante bloqueos del alumno.
- **Gestión académica integrada:** tablero **Kanban** de tareas con entregas, adjuntos en S3 y calificación (`numeric_10` / `pass_fail`), **Calendario** mensual/semanal/lista con exportación `.ics`, gestión de colaboradores por asignatura, solicitudes de acceso y autenticación dual (`alumno` / `profesor`).
- **Rigor determinista y contratos estrictos:** validación fail-closed con **Zod** (BFF) y **Pydantic v2** (`extra="forbid"`, `tenant_id` obligatorio y límites de tamaño/items en los endpoints de PDF, chat, quiz y vector), guardrails de integridad numérica (`guardrails.py`) y una suite bloqueante de **28 Evals** en CI.
- **Arquitectura desacoplada y modular:** ingesta de PDFs y cargas pesadas fuera del hilo HTTP mediante **S3 Presigned URLs + SQS/DLQ + AWS Lambda Python** declarados en Terraform, con `cerebro-py` organizado en `APIRouter` modulares (`routers/`) y repositorio vectorial dividido por responsabilidad.

---

## 2. Arquitectura Completa

```mermaid
flowchart TB
    subgraph Client ["Presentación — Next.js 16 App Router + React 19"]
        UI["Dashboard · Micro-Tarjetas · Visor PDF Sync · Evaluación\nKanban Modular · Calendario (.ics) · Admin TipTap · Perfil · Auth Dual"]
    end

    subgraph EdgeBFF ["BFF & Seguridad — Next.js Route Handlers + Zod + @supabase/ssr"]
        API["API Routes\n/api/cerebro · /api/jobs · /api/storage/* · /api/tasks/*\n/api/calendar/* · /api/admin/* · /api/profile/* · /api/access-requests · /api/health"]
        LOGGER["Logger Estructurado (createRequestLogger)\nJSON + correlation_id"]
        REDIS[("Redis — Upstash\nCaché + Rate Limit + Cuotas LLM")]
    end

    subgraph CerebroPy ["Microservicio IA — cerebro-py (FastAPI + Pydantic v2 estricto)"]
        AIS_HOT["AISGuardMiddleware (Hot Path)\nBulkhead + Fail-Open + X-Trace-Id"]
        ROUTERS["APIRouters Modulares (M2M X-API-Key)\nhealth · chat · quiz · pdf · vector"]
    end

    subgraph DataLayer ["Datos, Auth & Realtime — Supabase"]
        AUTH["Supabase Auth SSR + RBAC\n(student · teacher · admin)"]
        DB[("PostgreSQL (esquema lmsalquimia · 100% RLS)\nMigraciones · Triggers · async_jobs · vistas compat.")]
    end

    subgraph AsyncAWS ["Procesamiento Asíncrono — AWS eu-west-1 + Terraform (infra/)"]
        S3[("Amazon S3\nPresigned URLs: PDFs / Adjuntos / Datasets")]
        SQS["AWS SQS + DLQ\nCola desacoplada + reintentos"]
        LAMBDA["AWS Lambda (Python · ECR 1024 MB)\nWorker cerebro-py (4 capas)"]
    end

    subgraph AIOps ["IA Observable, RAG Híbrido & AIS Cold Path"]
        QDRANT[("Qdrant v2 (alquimia_ciencia_v2)\nBGE-M3 1024d + sparse_terms · Doble-Hash\nvector_scoring · qdrant_vector_repository")]
        ROUTER["LLM Router + Guardrails Numéricos\n+ LLMBudgetManager"]
        AIS_COLD["AIS Guard Worker (Cold Path)\nMuestreo frugal + HITL (auto_apply: false)"]
        LANGFUSE["Langfuse + JSON Logs\nLatencia, Tokens, Coste, correlation_id"]
    end

    UI -->|HTTPS| API
    UI -->|Auth SSR & Realtime| AUTH
    AUTH --> DB
    API --> LOGGER
    API -->|Rate Limit & Cache| REDIS
    API -->|Presigned URL| S3
    API -->|Encola Job 202| SQS
    API -->|M2M X-API-Key + DTO estricto| AIS_HOT
    AIS_HOT --> ROUTERS
    AIS_HOT -.->|Eventos + Lua hot path| REDIS
    AIS_COLD -.->|Consumo asíncrono + DLQ| REDIS
    ROUTERS --> ROUTER
    ROUTERS -->|Indexación / Mutaciones| QDRANT
    ROUTERS -->|Cuotas atómicas| REDIS
    SQS -->|Batch + DLQ| LAMBDA
    LAMBDA -->|Lee/Guarda PDFs| S3
    LAMBDA -->|Indexa Chunks| QDRANT
    LAMBDA -->|Actualiza estado| DB
    LAMBDA --> ROUTER
    ROUTER -->|Retrieval Híbrido fail-closed| QDRANT
    ROUTER -->|Trazas & Métricas| LANGFUSE
```

---

## 3. Métricas Reales (*Antes vs. Después*)

Comparativa trazable entre la línea base capturada en Fase 0 ([`baseline-metrics.md`](./docs/estrategia/fase-0-saneamiento-baseline/baseline-metrics.md)) y el estado actual verificado:

| Dimensión | Antes (Fase 0 — Baseline) | Después (Estado Actual Verificado) | Fuente / Evidencia |
| :--- | :--- | :--- | :--- |
| **Ejecución de tareas pesadas** | 100% síncrona (corte HTTP 8s en `cerebro-py`, 15s en `n8n` legacy) | Asíncrona `202 Accepted` desplegada en **AWS `eu-west-1`** (S3 + SQS/DLQ + Lambda ECR `1024 MB`): **5/5 (100%)**, enqueue `p50 = 132 ms`, E2E warm `p50 = 3,07 s` / `p95 = 3,15 s`, cold start `7,22 s` | [`auditorias/2026-11-28-benchmark-aws-cloud.md`](./auditorias/2026-11-28-benchmark-aws-cloud.md) · [`infra/main.tf`](./infra/main.tf) |
| **Capa vectorial (RAG)** | `0%` persistencia (`_memory_store` en memoria) | **Qdrant v2** (`alquimia_ciencia_v2`, 1024d Cosine + `sparse_terms`), idempotencia doble-hash, versionado optimista CAS y arquitectura dividida en `vector_scoring.py`, `in_memory_vector_repository.py` y `qdrant_vector_repository.py` | [`vector_repository.py`](./cerebro-py/services/vector_repository.py) · [`hash_manager.py`](./cerebro-py/services/hash_manager.py) |
| **Contratos API y Seguridad** | Endpoints con `payload: dict`, sin RLS, cliente legacy `@/lib/shared/supabase` | `100%` tablas con RLS, RBAC (`admin`/`teacher`/`student`), **16/16 controles auditados en vivo**, DTOs Pydantic estrictos (`extra="forbid"`, `tenant_id` obligatorio fail-closed) y cliente único `@supabase/ssr` | [`schemas/vector.py`](./cerebro-py/schemas/vector.py) · [`supabase/RLS_MATRIX.md`](./supabase/RLS_MATRIX.md) · [`auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md`](./auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md) |
| **Modularidad del código** | `main.py` (783 lín.), `vector_repository.py` (1.007 lín.), `KanbanBoard.tsx` (826 lín.), `CalendarWorkspace.tsx` (766 lín.) | `main.py` (**81 lín.** + 6 routers en `routers/`), `vector_repository.py` (**46 lín.** fachada + 3 módulos), `KanbanBoard.tsx` (**444 lín.** + 5 submódulos), `CalendarWorkspace.tsx` (**383 lín.** + 6 submódulos) | [`cerebro-py/routers/`](./cerebro-py/routers/) · [`src/components/kanban/`](./src/components/kanban/) · [`src/components/calendar/`](./src/components/calendar/) |
| **Suite de Evals e Integridad** | `0%` Evals automatizados | **28/28** en gate de contratos + **10/10** en evals RAG (`Context Recall = 1.00`, `Numerical Grounding = 1.00`, `Adv Catch = 1.00`) | [`last_report.json`](./cerebro-py/evals/last_report.json) · [`2026-11-28-rag-semantic-evals.md`](./auditorias/2026-11-28-rag-semantic-evals.md) |
| **Testing, Lint & CI/CD** | 0 tests JS/E2E; CI básico; warnings ESLint | **Vitest (39 suites · 184/184)** + **Pytest (224 passed, 15 skipped)** + **ESLint (0 errors, 0 warnings)** + **TypeScript (0 errors)** + **Playwright** + Terraform check | [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) |
| **Observabilidad y Salud** | `0%` trazas; sin `/api/health` | `/api/health`, `/health/ais` (M2M, estado Redis/stream/DLQ), logs JSON con `correlation_id` (`createRequestLogger`) y **Langfuse** instrumentado | [`src/app/api/health/route.ts`](./src/app/api/health/route.ts) · [`cerebro-py/routers/health.py`](./cerebro-py/routers/health.py) · [`observability.py`](./cerebro-py/services/observability.py) |

> **Nota de transparencia:** Las métricas de **AWS `eu-west-1`** (`5/5` jobs reales `SQS ➔ Lambda ECR 1024 MB ➔ S3 ➔ Supabase async_jobs` con persistencia incremental `pending ➔ processing ➔ completed`) se ejecutaron el `2026-11-28` con [`scripts/benchmark_aws_e2e.mjs`](./scripts/benchmark_aws_e2e.mjs). Al pasar Lambda de `512 MB` (donde CloudWatch detectó `496/512 MB` y timeout a `60 s`) a `1024 MB`, la latencia warm bajó a **`3,07 s` (`p50`)**. Los 15 tests omitidos en Pytest corresponden a pruebas de integración que requieren una instancia real de Redis.

---

## 4. Estructura Modular Principal

- **Frontend y BFF (`src/`):**
  - `src/app/api/`: Route Handlers protegidos con sesión SSR, RBAC/BOLA y validación Zod (`/api/cerebro`, `/api/jobs`, `/api/storage/*`, `/api/tasks/*`, `/api/calendar/*`, `/api/admin/*`, `/api/profile/*`, `/api/access-requests`, `/api/subjects/[subjectId]/collaborators`, `/api/health`).
  - `src/components/kanban/`: `KanbanBoard.tsx`, `KanbanTaskCard.tsx`, `KanbanCreateModal.tsx`, `KanbanSubmitModal.tsx`, `KanbanGradeModal.tsx`, `kanbanTypes.ts`.
  - `src/components/calendar/`: `CalendarWorkspace.tsx`, `CalendarMonthView.tsx`, `CalendarWeekView.tsx`, `CalendarListView.tsx`, `CalendarDayDetail.tsx`, `CalendarEventModal.tsx`, `calendarMeta.ts`.
  - `src/components/lesson/`: visor de micro-tarjetas, subrayado, mini-quizzes por tarjeta y visor PDF sincronizado.
  - `src/lib/supabase/`: cliente único `@supabase/ssr` (`client.ts` y `server.ts`; el cliente legacy `@/lib/shared/supabase` ha sido eliminado).
- **Backend IA (`cerebro-py/`):**
  - `main.py`: entrypoint FastAPI (81 líneas) con `lifespan`, `AISGuardMiddleware`, `CORSMiddleware` y registro de routers.
  - `routers/`: `deps.py`, `health.py`, `quiz.py`, `pdf.py`, `vector.py`, `chat.py`.
  - `schemas/`: DTOs Pydantic v2 estrictos (`chat.py`, `quiz.py`, `vector.py`, `dataset.py`, `llm.py`, `async_job.py`).
  - `services/`: `vector_repository.py` (fachada), `vector_scoring.py`, `in_memory_vector_repository.py`, `qdrant_vector_repository.py`, `chat_service.py`, `quiz_service.py`, `health_pdf_pipeline.py`, `llm_router.py`, `llm_budget.py`, `guardrails.py`, `observability.py`, etc.
  - `ais_guard/`: middleware hot path, detectores, scripts Lua y worker asíncrono cold path.

---

## 5. Decisiones de Arquitectura y Trade-offs (ADRs)

Resumen de las 6 decisiones documentadas en detalle en [`docs/architecture/decisions.md`](./docs/architecture/decisions.md):

| ADR | Decisión Elegida | Alternativa Descartada | Trade-off Asumido |
| :--- | :--- | :--- | :--- |
| **ADR-001** | **AWS SQS + DLQ + Lambda** | API Routes síncronas / `n8n` | Mayor complejidad de estado (`async_jobs` + polling/Realtime) |
| **ADR-002** | **Híbrido (Next.js + Supabase + AWS)** | 100% AWS o 100% Supabase | Dos planos de credenciales (RLS vs. IAM) y latencia entre nubes |
| **ADR-003** | **Redis + LLM Router + Langfuse** | Llamada directa a un único LLM | Dependencia de servicios externos (mitigada con degradación elegante) |
| **ADR-004** | **Guardrails + Zod/Pydantic + 28 Evals** | Solo Prompt Engineering | Mayor fricción al cambiar formatos de salida (exige actualizar contratos/evals) |
| **ADR-005** | **S3 Presigned URLs** | Proxy binario en Next.js | Configuración de CORS y lifecycle rules en S3 (`uploads/tmp/`) |
| **ADR-006** | **Qdrant (RAG Híbrido)** | `pgvector` en Supabase | Servicio adicional y sincronización idempotente mediante doble hash |

---

## 6. Evidencias Verificables

| Interfaz de Evaluación Adaptativa (`/evaluacion`) | Quality Gate Automatizado (CI + Evals) |
| :---: | :---: |
| ![UI Alquimia LMS](docs/assets/ui-evaluacion.png) | ![CI & Evals Gate](docs/assets/ci-evals-gate.png) |

| Salud del Sistema (`GET /api/health`) e Infraestructura Terraform (`infra/*.tf`) |
| :---: |
| ![Health & Infra](docs/assets/health-and-infra.png) |

---

## 7. Quickstart Reproducible

### Requisitos
- **Node.js** `>= 22.12.0`
- **Python** `>= 3.12`
- *(Opcional para cloud)* Credenciales de Supabase, Upstash Redis, Qdrant, AWS y Langfuse en `.env.local` (ver [`.env.example`](./.env.example)).

### 1. Instalación y arranque en local
```bash
cp .env.example .env.local
npm ci
npm run setup:py
npm run dev:all
```
- **Frontend y BFF (Next.js):** `http://localhost:3100`
- **Motor Python (`cerebro-py`):** `http://127.0.0.1:8155/health`

### 2. Validación completa (mismos checks que CI)
```bash
# TypeScript + ESLint (0 errors, 0 warnings) + Vitest + Build Next.js
npm run typecheck
npm run lint
npm test
npm run build

# Tests unitarios Python + Gate determinista de Evals (28 casos)
PYTHONPATH=cerebro-py pytest cerebro-py/tests/ -q
PYTHONPATH=cerebro-py python -m evals.run_evals --mode deterministic

# Tests E2E Playwright (usa PORT alternativo si 3100 ya está ocupado)
npm run test:e2e

# Validación Terraform (desde infra/)
cd infra && terraform fmt -check && terraform init -backend=false && terraform validate
```

---

## 8. Roadmap de Ingeniería (Fases 0–4 + Deuda Técnica)

| Fase | Enfoque Principal | Estado | Documentación |
| :--- | :--- | :--- | :--- |
| **Fase 0** | Saneamiento legacy, deprecación `n8n`, CI Quick Win y línea base cuantitativa | Completada | [Estrategia](docs/estrategia/fase-0-saneamiento-baseline/fase-0-saneamiento-baseline.md) · [Plan](docs/estrategia/fase-0-saneamiento-baseline/implementation-plan.md) · [Baseline](docs/estrategia/fase-0-saneamiento-baseline/baseline-metrics.md) |
| **Fase 1** | Backend Asíncrono en AWS (S3 Presigned + SQS/DLQ + Lambda ECR) + Terraform | Desplegada en AWS (`eu-west-1`) | [Benchmark AWS](auditorias/2026-11-28-benchmark-aws-cloud.md) · [Plan](docs/estrategia/fase-1-backend-asincrono-aws-terraform/fase-1-implementation-plan.md) |
| **Fase 2** | IA Observable y Evaluable (Pipeline 4 Capas + Guardrail Numérico + Qdrant RAG v2 + 28 Evals) | Completada y verificada | [Plan Pipeline Salud](docs/plans/pipeline-ingesta-salud-fiable-implementation-plan.md) · [Plan](docs/estrategia/fase-2-ingenieria-ia-observable-evaluable/fase-2-implementation-plan.md) |
| **Fase 3** | Seguridad, Datos y Calidad (RLS 100% + RBAC + Auth dual + Kanban/Calendario + Auditoría en vivo) | Completada y auditada | [Auditoría Seguridad](auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md) · [Plan](docs/estrategia/fase-3-seguridad-datos-calidad-produccion/fase-3-implementation-plan.md) |
| **Fase 4** | Presentación CTO-Ready (`README.md`, 6 ADRs y evidencias cloud) | Completada | [ADRs](docs/architecture/decisions.md) · [Plan](docs/estrategia/fase-4-presentacion-ingenieria-cto/fase-4-implementation-plan.md) |
| **Deuda Técnica (PR-TD-1..4)** | DTOs Pydantic estrictos, eliminación cliente Supabase legacy, 0 warnings ESLint, modularización de `main.py`, `vector_repository.py`, `KanbanBoard` y `CalendarWorkspace`, y consolidación al esquema único `lmsalquimia` (`DB_SCHEMA` + FKs `ON DELETE SET NULL` + vistas de compatibilidad) | Completada | [`cerebro-py/routers/`](./cerebro-py/routers/) · [`cerebro-py/schemas/vector.py`](./cerebro-py/schemas/vector.py) · [`2027010101_pr_td_4_schema_consolidation.sql`](./supabase/migrations/2027010101_pr_td_4_schema_consolidation.sql) |

---

## 9. Defensa Activa de API (`ais_guard` en `cerebro-py`)

Para endurecer la superficie expuesta de `cerebro-py` sin acoplar lógica defensiva a los módulos de negocio (`quiz`, `pdf`, `vector`, `chat`), se integró el paquete desacoplado **`ais_guard/`**.

### Arquitectura y objetivo (Hot Path + Cold Path)

El objetivo es mitigar abuso automatizado en APIs, enumeración (`3×404`), abuso de concurrencia, agotamiento de cuota LLM e intentos de *prompt injection* manteniendo intacto el código funcional del LMS. La ejecución se divide en dos rutas independientes:

- **Hot Path (`AISGuardMiddleware` en FastAPI):** inspección ligera por petición antes de llegar a los routers protegidos, con estado efímero y scripts Lua en Redis y degradación segura ante fallos de infraestructura.
- **Cold Path asíncrono (`AISGuardWorker` multi-app):** agrupa los eventos registrados por `(app_id, vector)`, aplica muestreo frugal (**1–3 eventos** por grupo) y sanitización previa antes de proponer mitigaciones. Opera siempre con `auto_apply: false` (revisión **HITL** obligatoria): ninguna regla se activa en producción sin aprobación humana.

### Decisiones de ingeniería aplicadas en `cerebro-py/main.py`

- **Orden de middlewares (`AISGuardMiddleware` antes que `CORSMiddleware`):** garantiza que el cliente web reciba cabeceras CORS válidas incluso cuando la petición recibe un `429` o `503`.
- **Alta disponibilidad (*fail-open*):** toda operación contra Redis está protegida con `try/except`, timeout corto (`AIS_REDIS_TIMEOUT_MS=50`) e import diferido (*lazy*), de modo que la ausencia o caída de Redis nunca interrumpe la API.
- **Aislamiento fino (*bulkhead*):** se reemplaza el *kill switch* global por un bloqueo temporal acotado a la tupla `(app_id, route, subject)` para contener el abuso sin degradar el servicio al resto de usuarios o rutas.
- **Observabilidad dedicada:** `GET /health/ais` (protegido con `X-API-Key`) expone estado de ping Redis, longitud del stream y DLQ sin consumir LLM.
- **Rutas excluidas:** `/health`, `/docs` y `/openapi.json` se configuran vía `AIS_EXCLUDED_PATHS` para saltarse el middleware sin tocar Redis.

### Configuración de entorno (ejemplo)

Variables de entorno de referencia para habilitar `ais_guard` (sin secretos ni valores reales de `.env`):

```env
AIS_APP_ID=lmsalquimia
AIS_MODE=shadow
AIS_REDIS_URL=redis://<host>:<port>
AIS_REDIS_TIMEOUT_MS=50
AIS_FAIL_OPEN=true
AIS_EXCLUDED_PATHS=/health,/docs,/openapi.json
AIS_BULKHEAD_ENABLED=true
```

### Validación y estado actual

- **Tests automatizados:** suite completa de backend `cerebro-py` en **224 passed, 15 skipped** (incluyendo tests de `ais_guard`, cuotas Lua, trazabilidad `X-Trace-Id`, aislamiento BOLA y contratos estrictos).
- **Estado actual:** desplegado en modo **`shadow`** (observabilidad sin bloquear tráfico), con validación operativa vía `GET /health/ais`.
