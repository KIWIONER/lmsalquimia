# Alquimia LMS

[![CI Quality Gate](https://github.com/KIWIONER/lmsalquimia/actions/workflows/ci.yml/badge.svg)](https://github.com/KIWIONER/lmsalquimia/actions/workflows/ci.yml)
![Next.js 16](https://img.shields.io/badge/Next.js-16-black)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB)
![Supabase](https://img.shields.io/badge/Supabase-Auth%20%26%20RLS-3ECF8E)
![AWS Terraform](https://img.shields.io/badge/AWS-SQS%20%7C%20S3%20%7C%20Lambda-FF9900)
![Qdrant](https://img.shields.io/badge/Qdrant-Hybrid%20RAG-DC244C)

**Plataforma EdTech Interactiva de Ciencias de la Salud y Ciencias Exactas** (Medicina, Nutrición y Dietética como vertical piloto, Química, Bioquímica y Física) impulsada por micro-learning por tarjetas, visor PDF sincronizado, evaluaciones adaptativas y una arquitectura híbrida observable con tolerancia cero a alucinaciones numéricas o clínicas.

> **Documento Maestro:** [`CONTEXT.md`](./CONTEXT.md) · **Decisiones y Trade-offs:** [`docs/architecture/decisions.md`](./docs/architecture/decisions.md)

---

## 1. Problema que Resuelve y Dominio

En formación científica y sanitaria, un chatbot genérico sobre PDFs es insuficiente e inseguro: un error en unidades (`mg` vs. `µg`, `kcal`, `mol/L`, `UI`) o en dosis clínicas invalida el aprendizaje. **Alquimia LMS** combina:
- **Micro-learning activo:** tarjetas estructuradas, subrayado, visor PDF sincronizado y tutoría proactiva disparada por trigger SQL ante bloqueos del alumno.
- **Rigor determinista:** validación estricta de contratos (**Zod** + **Pydantic v2**), guardrails de integridad numérica (`guardrails.py`) y una suite bloqueante de **28 Evals** en CI.
- **Arquitectura desacoplada:** ingesta de PDFs y cargas pesadas fuera del hilo HTTP mediante **S3 Presigned URLs + SQS/DLQ + AWS Lambda Python** declarados en Terraform.

---

## 2. Arquitectura Completa

```mermaid
flowchart TB
    subgraph Client ["Presentación — Next.js 16 App Router + React 19"]
        UI["Dashboard / Micro-Tarjetas / Visor PDF Sync / Evaluación / Admin TipTap"]
    end

    subgraph EdgeBFF ["BFF & Seguridad — Next.js Route Handlers + Zod"]
        API["API Routes (/api/cerebro, /api/jobs, /api/storage/presign, /api/health)"]
        REDIS[("Redis — Upstash\nCaché + Rate Limiting")]
    end

    subgraph DataLayer ["Datos, Auth & Realtime — Supabase"]
        AUTH["Supabase Auth SSR + RLS (100% tablas)"]
        DB[("PostgreSQL\nMigraciones Versionadas + Triggers + async_jobs")]
    end

    subgraph AsyncAWS ["Procesamiento Asíncrono — AWS + Terraform (infra/)"]
        S3[("Amazon S3\nPresigned URLs: PDFs / Informes")]
        SQS["AWS SQS + DLQ\nCola desacoplada + reintentos"]
        LAMBDA["AWS Lambda (Python)\nWorker cerebro-py"]
    end

    subgraph AIOps ["IA Observable, RAG Híbrido & Evals"]
        QDRANT[("Qdrant Vector DB\nBúsqueda Híbrida (Densa + Dispersa)\nDoble-Hash Idempotente")]
        ROUTER["LLM Router (Gemini -> OpenAI Fallback)\n+ Guardrails Numéricos"]
        LANGFUSE["Langfuse + JSON Logs\nLatencia, Tokens, Coste, correlation_id"]
    end

    UI -->|HTTPS| API
    UI -->|Auth SSR & Realtime| AUTH
    AUTH --> DB
    API -->|Rate Limit & Cache| REDIS
    API -->|Presigned URL| S3
    API -->|Encola Job 202| SQS
    SQS -->|Batch + DLQ| LAMBDA
    LAMBDA -->|Lee/Guarda PDFs| S3
    LAMBDA -->|Indexa Chunks| QDRANT
    LAMBDA -->|Actualiza estado| DB
    LAMBDA --> ROUTER
    API -->|Consultas rápidas| ROUTER
    ROUTER -->|Retrieval Híbrido| QDRANT
    ROUTER -->|Trazas & Métricas| LANGFUSE
```

---

## 3. Métricas Reales (*Antes vs. Después*)

Comparativa trazable entre la línea base capturada en Fase 0 ([`baseline-metrics.md`](./docs/estrategia/fase-0-saneamiento-baseline/baseline-metrics.md)) y el estado verificado tras completar las Fases 1–3:

| Dimensión | Antes (Fase 0 — Baseline) | Después (Fases 1–3 Verificadas) | Fuente / Evidencia |
| :--- | :--- | :--- | :--- |
| **Ejecución de tareas pesadas** | 100% síncrona (corte HTTP 8s en `cerebro-py`, 15s en `n8n` legacy) | Asíncrona `202 Accepted` desplegada en **AWS `eu-west-1`** (S3 + SQS/DLQ + Lambda ECR `1024 MB`): **5/5 (100%)**, enqueue `p50 = 132 ms`, E2E warm `p50 = 3,07 s` / `p95 = 3,15 s`, cold start `7,22 s` | [`auditorias/2026-11-28-benchmark-aws-cloud.md`](./auditorias/2026-11-28-benchmark-aws-cloud.md) · [`infra/main.tf`](./infra/main.tf) |
| **Capa vectorial (RAG)** | `0%` persistencia (`_memory_store` en memoria) | **Qdrant** búsqueda híbrida (densa + dispersa) e idempotencia doble-hash | [`vector_repository.py`](./cerebro-py/services/vector_repository.py) · [`hash_manager.py`](./cerebro-py/services/hash_manager.py) |
| **Seguridad de datos (RLS)** | Sin `ENABLE ROW LEVEL SECURITY` en `schema.sql` | `100%` tablas (`public` y `nutricionista`) con RLS, RBAC (`admin`/`demo_teacher`/alumno) y **16/16 controles auditados en vivo** (`0` PII) | [`auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md`](./auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md) · [`supabase/RLS_MATRIX.md`](./supabase/RLS_MATRIX.md) |
| **Suite de Evals e Integridad** | `0%` Evals automatizados | **28/28** en gate de contratos + **10/10** en evals RAG (`Context Recall = 1.00`, `Numerical Grounding = 1.00`, `Adv Catch = 1.00`) | [`last_report.json`](./cerebro-py/evals/last_report.json) · [`2026-11-28-rag-semantic-evals.md`](./auditorias/2026-11-28-rag-semantic-evals.md) |
| **Testing & CI/CD** | 0 tests JS/E2E; CI básico | **Vitest (8 suites · 28/28)** + **Pytest (49/49)** + **Playwright (3/3)** + Terraform check | [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) |
| **Observabilidad y Salud** | `0%` trazas; sin `/api/health`; coste estimado por `chars / 4` | `/api/health` (`200 OK` en vivo), logs JSON con `correlation_id` y **Langfuse** instrumentado | [`src/app/api/health/route.ts`](./src/app/api/health/route.ts) · [`observability.py`](./cerebro-py/services/observability.py) |

> **Nota de transparencia:** Las métricas de **AWS `eu-west-1`** (`5/5` jobs reales `SQS ➔ Lambda ECR 1024 MB ➔ S3 ➔ Supabase async_jobs` con persistencia incremental `pending ➔ processing ➔ completed`) se ejecutaron el `2026-11-28` con [`scripts/benchmark_aws_e2e.mjs`](./scripts/benchmark_aws_e2e.mjs). Al pasar Lambda de `512 MB` (donde CloudWatch detectó `496/512 MB` y timeout a `60 s`) a `1024 MB`, la latencia warm bajó a **`3,07 s` (`p50`)**. Redis y Langfuse degradan de forma segura en local cuando no hay credenciales cloud configuradas.

---

## 4. Decisiones de Arquitectura y Trade-offs (ADRs)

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

## 5. Evidencias Verificables

| Interfaz de Evaluación Adaptativa (`/evaluacion`) | Quality Gate Automatizado (CI + Evals) |
| :---: | :---: |
| ![UI Alquimia LMS](docs/assets/ui-evaluacion.png) | ![CI & Evals Gate](docs/assets/ci-evals-gate.png) |

| Salud del Sistema (`GET /api/health`) e Infraestructura Terraform (`infra/*.tf`) |
| :---: |
| ![Health & Infra](docs/assets/health-and-infra.png) |

---

## 6. Quickstart Reproducible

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
# TypeScript + Vitest + Build Next.js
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

## 7. Roadmap de Ingeniería (Fases 0–4)

| Fase | Enfoque Principal | Estado | Documentación |
| :--- | :--- | :--- | :--- |
| **Fase 0** | Saneamiento legacy, deprecación `n8n`, CI Quick Win y línea base cuantitativa | Completada | [Estrategia](docs/estrategia/fase-0-saneamiento-baseline/fase-0-saneamiento-baseline.md) · [Plan](docs/estrategia/fase-0-saneamiento-baseline/implementation-plan.md) · [Baseline](docs/estrategia/fase-0-saneamiento-baseline/baseline-metrics.md) |
| **Fase 1** | Backend Asíncrono en AWS (S3 Presigned + SQS/DLQ + Lambda ECR) + Terraform | Desplegada en AWS (`eu-west-1`) | [Benchmark AWS](auditorias/2026-11-28-benchmark-aws-cloud.md) · [Plan](docs/estrategia/fase-1-backend-asincrono-aws-terraform/fase-1-implementation-plan.md) |
| **Fase 2** | IA Observable y Evaluable (Pipeline 4 Capas + Guardrail Numérico + Qdrant RAG + 28 Evals) | Completada y verificada (`49/49` Pytest) | [Plan Pipeline Salud](docs/plans/pipeline-ingesta-salud-fiable-implementation-plan.md) · [Plan](docs/estrategia/fase-2-ingenieria-ia-observable-evaluable/fase-2-implementation-plan.md) |
| **Fase 3** | Seguridad, Datos y Calidad (RLS 100% + RBAC + Modo Demo + Auditoría 16/16 en vivo) | Completada y auditada | [Auditoría Seguridad](auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md) · [Plan](docs/estrategia/fase-3-seguridad-datos-calidad-produccion/fase-3-implementation-plan.md) |
| **Fase 4** | Presentación CTO-Ready (`README.md` definitivo, 6 ADRs y evidencias cloud) | Completada | [ADRs](docs/architecture/decisions.md) · [Plan](docs/estrategia/fase-4-presentacion-ingenieria-cto/fase-4-implementation-plan.md) |

---

## 8. Defensa Activa de API (`ais_guard` en `cerebro-py`)

Para endurecer la superficie expuesta de `cerebro-py` sin acoplar lógica defensiva a los módulos de negocio (`quiz_generator`, `pdf_structure`, `chat_streaming`), se integró el paquete desacoplado **`ais_guard/`**.

### Arquitectura y objetivo (Hot Path + Cold Path)

El objetivo es mitigar abuso automatizado en APIs, enumeración (`3×404`), abuso de concurrencia e intentos de *prompt injection* manteniendo intacto el código funcional del LMS. La ejecución se divide en dos rutas independientes:

- **Hot Path (`AISGuardMiddleware` en FastAPI):** inspección ligera por petición antes de llegar a los endpoints protegidos, con estado efímero en Redis y degradación segura ante fallos de infraestructura.
- **Cold Path asíncrono (`AISGuardWorker` multi-app):** agrupa los eventos registrados por `(app_id, vector)`, aplica muestreo frugal (**1–3 eventos** por grupo) y sanitización previa antes de proponer mitigaciones. Opera siempre con `auto_apply: false` (revisión **HITL** obligatoria): ninguna regla se activa en producción sin aprobación humana.

### Decisiones de ingeniería aplicadas en `cerebro-py/main.py`

- **Orden de middlewares (`AISGuardMiddleware` antes que `CORSMiddleware`):** garantiza que el cliente web reciba cabeceras CORS válidas incluso cuando la petición recibe un `429` o `503`.
- **Alta disponibilidad (*fail-open*):** toda operación contra Redis está protegida con `try/except`, timeout corto (`AIS_REDIS_TIMEOUT_MS=50`) e import diferido (*lazy*), de modo que la ausencia o caída de Redis nunca interrumpe la API.
- **Aislamiento fino (*bulkhead*):** se reemplaza el *kill switch* global por un bloqueo temporal acotado a la tupla `(app_id, route, subject)` para contener el abuso sin degradar el servicio al resto de usuarios o rutas.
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

- **Tests automatizados:** paquete `ais_guard` verificado con **29/29 tests pasando** (22 heredados del laboratorio original + 7 específicos de `ais_guard`).
- **Smoke tests en local:** `GET /health` (`200 OK`) y `POST /api/chat/stream` (`200 OK`) manteniendo `text/event-stream` (SSE sin buffering) y cabeceras CORS intactas.
- **Estado actual:** desplegado en modo **`shadow`** (observabilidad sin bloquear tráfico). El plan es recopilar métricas durante 1–2 semanas, depurar falsos positivos y, solo tras esa validación, evaluar el paso de endpoints sensibles a `enforce` o su reutilización en otros proyectos.
