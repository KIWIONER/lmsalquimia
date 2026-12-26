# 🧠 CONTEXT.md — Documento Maestro y Estrella Polar de Alquimia LMS

> **Plataforma EdTech Interactiva de Ciencias de la Salud y Ciencias Exactas (Medicina, Nutrición, Química, Bioquímica y Física) impulsada por IA Observable, RAG Híbrido (Qdrant), Micro-Learning y Arquitectura Híbrida (Next.js + Supabase + AWS)**
> _Fuente única de verdad para desarrolladores, revisores técnicos y agentes IA._

---

## 1. Identidad, Propósito y Visión del Producto

### ¿Qué es Alquimia LMS?

**Alquimia LMS** es una plataforma educativa interactiva diseñada para el estudio riguroso de **ciencias aplicadas y ciencias de la salud** —abarcando **Medicina, Nutrición y Dietética (vertical piloto actual), Química, Bioquímica, Física** y disciplinas científicas afines.

A diferencia de un chat genérico con IA sobre apuntes, el dominio científico exige **cero tolerancia a alucinaciones numéricas, de unidades o de dosificación** (`mg`, `µg`, `kcal`, `mol/L`, `m/s²`, constantes físicas/clínicas) y una pedagogía activa orientada a la retención real:

- **Micro-learning por tarjetas interactivas** con subrayado, resúmenes estructurados y sincronización con libros/PDFs de referencia.
- **Tutoría IA proactiva ("Profesor Alquimia")** anclada a evidencia bibliográfica (`[[REFS:...]]`) y disparada ante bloqueos reales del alumno (p. ej. trigger SQL tras 3 fallos consecutivos).
- **Evaluación adaptativa** con validación de esquemas estrictos y guardrails de integridad numérica/científica.

### Doble Objetivo del Proyecto

1. **Objetivo de Producto (EdTech Científico):** Construir una plataforma fiable, rápida y afinada para el estudio de ramas científicas y médicas, capaz de ingerir bibliografía pesada (PDFs técnicos), estructurarla en micro-lecciones y evaluar con precisión verificable.
2. **Objetivo de Ingeniería (Arquitectura Nivel Producción / Mid 45k€):** Evolucionar el sistema desde un prototipo síncrono hacia una **plataforma distribuida, asíncrona, observable, segura y testeada** con infraestructura declarada como código (Terraform en AWS), control estricto de costes de IA y calidad automatizada en CI/CD.

---

## 2. Arquitectura: Estado Actual (_As-Is_) vs. Estado Objetivo (_To-Be_)

### Estado Actual (_As-Is_)

- **Frontend & BFF:** Next.js 16 (App Router) + React 19 + TypeScript estricto + Tailwind CSS v4 + Zustand + TipTap (editor docente) + PDF.js (visor sincronizado).
- **Datos, Auth y Realtime:** Supabase (Auth SSR con `@supabase/ssr` y middleware, PostgreSQL con esquemas `public` y `nutricionista`, triggers PL/pgSQL y Realtime).
- **Motor IA / ETL (`cerebro-py`):** Microservicio Python (FastAPI + Pydantic v2 + PyMuPDF + `pytest`) con extracción de PDFs, generación de quizzes, flujo ETL (`flows/etl_ingest_flow.py`), repositorio vectorial **Qdrant** (`services/vector_repository.py`), guardrail de integridad numérica clínica (`services/guardrails.py`) y middleware defensivo desacoplado **`ais_guard/`** integrado antes de `CORSMiddleware` en `AIS_MODE=shadow`, con *fail-open* (`AIS_REDIS_TIMEOUT_MS=50`), *bulkhead* por `(app_id, route, subject)` y `AIS_EXCLUDED_PATHS`.
- **Orquestación asíncrona:** AWS **S3** (presigned URLs) + **SQS/DLQ** + **ECR/Lambda** (worker `cerebro-py`).
- **Estado de `n8n`:** **RETIRADO.** El endpoint legacy `/api/v1/integrations/n8n`, el reenvío desde `/api/v1/integrations/supabase` y el fallback `NEXT_PUBLIC_N8N_CEREBRO_URL` han sido eliminados en favor de código propio versionado, observable y testeable.

### Arquitectura Objetivo (_To-Be_ — Fin de Fase 4)

```mermaid
flowchart TB
    subgraph Client ["Capa de Presentación — Next.js 16 App Router + React 19"]
        UI["Dashboard / Micro-Tarjetas / Visor PDF Sync / Evaluación / Admin TipTap"]
    end

    subgraph EdgeBFF ["API & Seguridad — Next.js Route Handlers + Zod"]
        API["API Routes (/api/cerebro, /api/storage/presign, /api/health)"]
        REDIS[("Redis — Upstash\nCaché + Rate Limiting")]
    end

    subgraph DataLayer ["Datos, Auth & Realtime — Supabase"]
        AUTH["Supabase Auth SSR + RLS Auditado"]
        DB[("PostgreSQL\nMigraciones Versionadas + Triggers + async_jobs")]
    end

    subgraph AsyncAWS ["Procesamiento Asíncrono — AWS + Terraform (IaC)"]
        S3[("Amazon S3\nPresigned URLs: PDFs / Informes / Certificados")]
        SQS["AWS SQS + DLQ\nCola desacoplada con reintentos"]
        LAMBDA["AWS Lambda (Python)\nWorker cerebro-py (PDFs, ETL, Quizzes/Itinerarios largos)"]
    end

    subgraph AIOps ["Capa de IA Observable, RAG Híbrido & Evaluable"]
        QDRANT[("Qdrant Vector DB\nBúsqueda Híbrida (Densa + Dispersa)\nFiltros: Rama / Asignatura / Página")]
        ROUTER["LLM Router (Pydantic + Fallback Multi-Proveedor)\n+ Guardrails Científicos/Numéricos"]
        LANGFUSE["Langfuse / OpenTelemetry\nLatencia p95, Coste/Alumno, Tasa de Error"]
    end

    UI -->|HTTPS| API
    UI -->|Auth SSR & Realtime| AUTH
    AUTH --> DB
    API -->|Rate Limit & Cache| REDIS
    API -->|Presigned URL| S3
    API -->|Encola Job 202| SQS
    SQS -->|Batch + DLQ| LAMBDA
    LAMBDA -->|Lee/Guarda PDFs| S3
    LAMBDA -->|Indexa Chunks Doble-Hash| QDRANT
    LAMBDA -->|Actualiza estado| DB
    LAMBDA --> ROUTER
    API -->|Consultas rápidas| ROUTER
    ROUTER -->|Retrieval Híbrido| QDRANT
    ROUTER -->|Trazas & Métricas| LANGFUSE
```

---

## 3. Principios Arquitectónicos e Invariantes No Negociables

1. **Rigor Científico y Guardrails Deterministas:** Toda salida de IA que incluya cifras, dosis o unidades científicas debe validarse mediante contratos estrictos (**Zod** en TypeScript / **Pydantic** en Python) y guardrails deterministas (`guardrails.py`) respaldados por una suite automatizada de Evals.
2. **Desacoplamiento de Cargas Pesadas:** Ningún procesamiento de PDFs, ingesta ETL o generación de itinerarios/evaluaciones extensas puede bloquear una ruta HTTP síncrona de Next.js. Toda tarea larga pasa por **S3 + SQS/DLQ + Lambda Python**.
3. **Retirada Total de `n8n`:** Toda orquestación de IA y procesamiento de datos debe vivir en código versionado en Git, testeable con `pytest`/`vitest` y observable con trazas estructuradas (sin lógica crítica oculta en flujos no-code externos).
4. **Seguridad por Defecto (Zero Trust en Datos):** 100% de las tablas de Supabase con **Row Level Security (RLS)** habilitado y migraciones versionadas en `supabase/migrations/`. IAM en AWS bajo **mínimo privilegio** (sin comodines `*`).
5. **Infraestructura Reproducible y FinOps Disciplinado:** Toda la infraestructura AWS se declara en **Terraform (`infra/`)** con un objetivo de coste operativo de **0–2 €/mes (AWS Free Tier)** y alertas de presupuesto.
6. **Observabilidad y Decisiones Basadas en Datos:** No se optimiza a ciegas. Cada fase se contrasta contra la línea base cuantitativa de la Fase 0 (latencia p95, tasa de error/timeout, coste por alumno y score de Evals).
7. **Separación de Persistencia (Relacional vs. Vectorial):** **Supabase (PostgreSQL)** gestiona identidad (Auth SSR), permisos (RLS), estado relacional y Realtime; **Qdrant** gestiona la recuperación semántica/híbrida de bibliografía científica (vectores densos + dispersos + filtros de payload por rama/asignatura/página) con indexación idempotente por doble hash.
8. **Defensa Activa Desacoplada en API:** La protección perimetral de `cerebro-py` se mantiene separada del dominio en `ais_guard/`, dividiendo la ejecución en **Hot Path** (`AISGuardMiddleware` ligero en FastAPI con *fail-open* y *bulkhead*) y **Cold Path** (`AISGuardWorker` asíncrono multi-app con muestreo frugal de 1–3 eventos y `auto_apply: false` / revisión **HITL** obligatoria antes de activar reglas).

---

## 4. Mapa Real del Repositorio

```text
lmsalquimia/
├── src/
│   ├── app/                        # Next.js 16 App Router (páginas + API Routes)
│   │   ├── admin/                  # Panel docente (TipTap, calendario, gestión)
│   │   ├── api/                    # Route Handlers (cerebro, admin/*, v1/integrations/*)
│   │   ├── biblioteca/             # Explorador de bibliografía y recursos
│   │   ├── calendario/             # Calendario académico
│   │   ├── dashboard/              # Centro de mando del estudiante
│   │   ├── evaluacion/             # Motor de cuestionarios adaptativos
│   │   ├── historial/              # Historial de estudio y consultas
│   │   ├── leccion/[...path]/      # Visor dinámico de lecciones por micro-tarjetas
│   │   ├── login/ & auth/callback/ # Autenticación Supabase SSR
│   │   └── planificacion/          # Cronograma Gantt de estudio
│   ├── components/                 # UI modular (lesson/, pdf/, quiz/, admin/)
│   ├── lib/                        # Capa modular organizada por dominio y transversales
│   │   ├── auth/                   # Autenticación admin y utilidades de sesión
│   │   ├── domain/                 # books, codeFormatter, content, markdownPlugins, pdfSync, tracking
│   │   ├── security/               # pdfUploadValidation, safePdfFetch
│   │   ├── shared/                 # cerebroClient, logger, supabase
│   │   └── supabase/               # Clientes SSR (client/server)
│   ├── store/                      # Estado global Zustand (chatStore, quizStore, uiStore)
│   └── types/                      # Tipos TypeScript de base de datos
├── cerebro-py/                     # Microservicio / Core Python (FastAPI + Pydantic + PyMuPDF)
│   ├── ais_guard/                  # Middleware y worker defensivo desacoplado (Hot + Cold Path)
│   ├── flows/                      # Pipelines ETL (etl_ingest_flow.py)
│   ├── schemas/                    # Contratos Pydantic (quiz.py, dataset.py)
│   ├── services/                   # PDF extractor/cleaner, chunker, quiz, chat, guardrails.py
│   └── tests/                      # Suite unitaria Pytest
├── supabase/                       # Esquema SQL (evolucionará a supabase/migrations/ + RLS)
├── docs/
│   ├── architecture/               # [Fase 4] Registro de Decisiones Técnicas (decisions.md)
│   ├── assets/                     # [Fase 4] Capturas verificables (UI, CI/Evals, Health/Infra)
│   └── estrategia/                 # Guías de arquitectura e Implementation Plans (Fases 0–4)
├── .github/workflows/              # Pipelines CI/CD en GitHub Actions
├── infra/                          # [Fase 1] Terraform AWS (S3, SQS, DLQ, Lambda, IAM)
├── scripts/                        # [Fase 0+] Scripts de benchmark baseline y utilidades
├── ai_prompt.md                    # System prompt del Profesor Alquimia
├── AGENTS.md                       # Reglas obligatorias del proyecto (incluye control Git)
└── CONTEXT.md                      # Este documento maestro
```

---

## 5. Hoja de Ruta Estratégica (Fases 0–4)

| Fase       | Enfoque Principal                                                                                                                                              | Estado                              | Documentación                                                                                                                                                                                                                                                      |
| :--------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fase 0** | Saneamiento legacy (Astro), Baseline cuantitativo, `.env.example`, CI Quick Win y `README.md` v1                                                               | **Completada**                      | [Estrategia](docs/estrategia/fase-0-saneamiento-baseline/fase-0-saneamiento-baseline.md) · [Implementation Plan](docs/estrategia/fase-0-saneamiento-baseline/implementation-plan.md) · [Baseline](docs/estrategia/fase-0-saneamiento-baseline/baseline-metrics.md) |
| **Fase 1** | Backend Asíncrono en AWS (S3 Presigned + SQS/DLQ + Lambda Python) + Terraform + IAM mínimo privilegio                                                          | **Desplegada en AWS (`eu-west-1`)** | [Benchmark AWS](auditorias/2026-11-28-benchmark-aws-cloud.md) · [Implementation Plan](docs/estrategia/fase-1-backend-asincrono-aws-terraform/fase-1-implementation-plan.md)                                                                                        |
| **Fase 2** | Ingeniería de IA Observable y Evaluable (Zod/Pydantic + Fallback Multi-LLM + **Qdrant RAG Híbrido** + Pipeline 4 Capas + Guardrails + 28 Evals + 10 Evals RAG) | **Completada (`45/45` Pytest)**     | [Pipeline Salud](docs/plans/pipeline-ingesta-salud-fiable-implementation-plan.md) · [Evals RAG](auditorias/2026-11-28-rag-semantic-evals.md)                                                                                                                       |
| **Fase 3** | Seguridad, Datos y Calidad de Producción (RLS 100% + RBAC + Modo Demo + `/api/health` `200 OK`)                                                                | **Completada y auditada (16/16)**   | [Auditoría Seguridad](auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md) · [Implementation Plan](docs/estrategia/fase-3-seguridad-datos-calidad-produccion/fase-3-implementation-plan.md)                                                              |
| **Fase 4** | Presentación de Ingeniería CTO-Ready (`README.md` definitivo, ADRs de Trade-offs y evidencias cloud)                                                           | **Completada**                      | [Estrategia](docs/estrategia/fase-4-presentacion-ingenieria-cto/fase-4-presentacion-ingenieria-cto.md) · [ADRs](docs/architecture/decisions.md)                                                                                                                    |
| **Defensa Activa API (Post-Fase 4)** | Integración de `ais_guard/` en `cerebro-py` (*Hot Path* + *Cold Path*, *fail-open*, *bulkhead*, `AIS_MODE=shadow`) y rotación de API key local | **En observación (`shadow`) — `29/29` tests y smoke tests OK** | [README §8 — Defensa Activa de API](README.md#8-defensa-activa-de-api-ais_guard-en-cerebro-py) |

---

## 6. Convenciones de Trabajo y Reglas de Agentes

- **Metodología de desarrollo:** Todo Implementation Plan y ejecución de código sigue la skill [`skills/code-refinement-suite/SKILL.md`](skills/code-refinement-suite/SKILL.md) (clasificación adaptativa de complejidad, Plan con Roadmap de checkboxes y verificación fáctica antes de cerrar).
- **Control de versiones (Regla mandatoria en `AGENTS.md`):** **NUNCA ejecutar `git push` automáticamente.** Siempre presentar resumen de cambios y resultados de pruebas y solicitar confirmación explícita del usuario.
- **Mantenimiento de este documento:** Al finalizar cada fase, actualizar la tabla de la Sección 5 y sincronizar el estado _As-Is_ para que `CONTEXT.md` nunca vuelva a quedarse desfasado.
