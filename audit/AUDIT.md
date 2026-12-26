# Informe Exhaustivo del Proyecto Alquimia LMS
## Evaluación de 360° mediante el Método de los 3 Expertos

> [!NOTE]
> Este documento analiza el estado real de **Alquimia LMS** (Plataforma EdTech Interactiva de Ciencias de la Salud y Ciencias Exactas) mediante el **Método de los 3 Expertos**: Arquitectura Full-Stack y Cloud, Pedagogía EdTech/UX, e IA/RAG Observable y Seguridad. Sincronizado con [`README.md`](../../README.md), [`CONTEXT.md`](../../CONTEXT.md) y [`docs/architecture/decisions.md`](../../docs/architecture/decisions.md) (**Corte de auditoría:** diciembre de 2026 — Post-Fase 4 + `ais_guard`).

---

## 🏛️ 1. Diagnóstico General del Proyecto

**Alquimia LMS** combina un frontend y BFF moderno basado en **Next.js 16 (App Router) + React 19 + TypeScript estricto** con **Supabase** (Auth SSR, PostgreSQL con RLS y Realtime), procesamiento asíncrono en **AWS** (**S3 Presigned URLs + SQS/DLQ + Lambda ECR** gestionados con Terraform en [`infra/`](../../infra/main.tf)), y un microservicio Python (**`cerebro-py`**) con **RAG híbrido en Qdrant**, guardrails deterministas y la nueva capa desacoplada de **Defensa Activa de API (`ais_guard/`)**.

> **Saneamiento de referencias legacy:** El stack inicial (**Astro 6**, **Nano Stores**, webhooks **`n8n`**, el usuario harcodeado **`estudiante-demo`** y la ausencia de Auth/RLS o *rate limiting*) ha sido **retirado o resuelto** en las Fases 0–3 y se refleja en el historial de resolución de la Sección 3.

```mermaid
flowchart TB
    A["Estudiante / Docente"] -->|HTTPS| B["Next.js 16 App Router + React 19 (BFF + Zod)"]
    B -->|Auth SSR & Realtime| C["Supabase Auth + PostgreSQL (RLS 100% + Triggers)"]
    B -->|Cache & Rate Limit| R[("Upstash Redis")]
    B -->|Presigned URL| S3[("Amazon S3")]
    B -->|Encola Job 202| SQS["AWS SQS + DLQ"]
    SQS --> L["AWS Lambda (cerebro-py)"]
    B -->|Proxy M2M API Key| G["cerebro-py + AISGuardMiddleware (shadow)"]
    G -->|Hot Path: fail-open / bulkhead| G2[("Redis ais:events")]
    G --> Q["Qdrant (RAG Híbrido Densa + Dispersa)"]
    G --> LLM["LLM Router (Gemini -> OpenAI) + Guardrails + Langfuse"]
    L --> S3
    L --> Q
    L --> C
    C -->|Trigger 3 Fallos| N["Supabase Realtime Notifications"]
    N -->|Intervención Tutoral| A
```

---

## 👥 2. Evaluación por el Método de los 3 Expertos

---

### 👨‍💻 EXPERTO 1: Arquitectura de Software, Cloud y Seguridad
**Rol:** *Senior Software Architect & Lead Full-Stack Engineer*

#### 1. Stack Tecnológico y Estructura Actual
- **Core Framework:** **Next.js 16 (App Router)** + **React 19** + **TypeScript estricto** + **Tailwind CSS v4** (reemplazando el antiguo stack Astro 6 + Nano Stores).
- **Gestión de Estado:** **Zustand 5** centralizado en [`src/store/`](../../src/store/chatStore.ts) (`chatStore.ts`, `quizStore.ts`, `uiStore.ts`), eliminando la dualidad Astro/Nano Stores.
- **Capa BFF y Contratos:** Route Handlers en `src/app/api/` (`/api/cerebro`, `/api/jobs`, `/api/storage/presign`, `/api/health`) validados con **Zod**, *rate limiting* y caché en **Upstash Redis**.
- **Procesamiento Asíncrono (AWS + Terraform):** Tareas pesadas desacopladas del hilo HTTP mediante **S3 Presigned URLs + SQS/DLQ + AWS Lambda (`1024 MB`, `eu-west-1`)** devolviendo `202 Accepted` y persistiendo estado en `public.async_jobs` (ADR-001, ADR-005). Benchmark verificado: **5/5 (100%)**, enqueue `p50 = 132 ms`, E2E warm `p50 = 3,07 s` / `p95 = 3,15 s`.
- **Base de Datos y Realtime (Supabase):** Esquemas `public` y `nutricionista` con **100% de tablas protegidas por RLS**, migraciones versionadas en `supabase/migrations/`, RBAC (`admin` / `demo_teacher` / alumno) y trigger PL/pgSQL `check_failed_attempts()` sobre `lms_notifications` con `supabase_realtime`.

#### 2. Estado de Deuda Técnica y Controles Previos

| Dimensión | Estado Actual | Evidencia / Referencia |
| :--- | :--- | :--- |
| **Frontend legacy (Astro / Nano Stores)** | **Resuelto** — Migrado a Next.js 16 App Router + Zustand. | [`README.md`](../../README.md) · [`CONTEXT.md`](../../CONTEXT.md) |
| **Orquestación legacy (`n8n`)** | **Resuelto** — Eliminado endpoint `/api/v1/integrations/n8n` y fallback `NEXT_PUBLIC_N8N_CEREBRO_URL`. | [`CONTEXT.md`](../../CONTEXT.md) · ADR-001 |
| **`user_id` simulado (`estudiante-demo`)** | **Resuelto** — Reemplazado por Supabase Auth SSR (`@supabase/ssr`) y RBAC. | [`supabase/RLS_MATRIX.md`](../../supabase/RLS_MATRIX.md) |
| **Ausencia de RLS** | **Resuelto** — `100%` de tablas con RLS habilitado y auditoría en vivo **16/16 controles** (`0` PII). | [`auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md`](../../auditorias/2026-11-28-auditoria-seguridad-y-funcionamiento.md) |
| **Ausencia de *rate limiting* y caché** | **Resuelto** — Upstash Redis integrado en el BFF + defensa activa `ais_guard` en `cerebro-py`. | ADR-003 · ADR-007 |
| **Autenticación M2M en `cerebro-py`** | **Resuelto y rotado** — `verify_backend_api_key` (*fail-closed* con `hmac.compare_digest`). `ALQUIMIA_BACKEND_API_KEY` rotada (sin almacenar valores en el repo). | [`cerebro-py/main.py`](../../cerebro-py/main.py) |

---

### 🎓 EXPERTO 2: Pedagogía EdTech, Diseño de Producto y UX/UI
**Rol:** *Director de Innovación Pedagógica & Lead UX/UI Designer*

#### 1. Experiencia de Aprendizaje Adaptativo
- **Micro-Learning por Tarjetas y Visor PDF Sincronizado:** Descomposición de bibliografía científica en tarjetas estructuradas sincronizadas con PDF.js para reducir fatiga cognitiva en Nutrición, Bioquímica y Medicina.
- **Tutoría Proactiva por Fallos Repetidos:** El trigger de 3 fallos consecutivos dispara notificaciones en tiempo real hacia el alumno/tutor.
- **Modos Práctica vs. Examen y Editor Docente:** Soporte para *rationale* inmediato, simulación de examen y editor **TipTap** en `/admin`.
- **Planificación Temporal:** Vistas de cronograma Gantt (`/planificacion`) y calendario académico (`/calendario`).

#### 2. Observaciones UX Activas
> [!TIP]
> La identidad narrativa del **"Profesor Alquimia"** anclada a citas literales (`[[REFS:...]]`) y rigor numérico (`mg`/`µg`/`kcal`/`mol/L`) diferencia claramente al producto frente a chatbots genéricos.

> [!NOTE]
> Mantener la supervisión de UX en `streaming` SSE (`/api/chat/stream`) cuando `ais_guard` pase de `shadow` a `enforce`, asegurando que los bloqueos `429`/`503` conserven cabeceras CORS y muestren mensajes claros al estudiante.

---

### 🤖 EXPERTO 3: Inteligencia Artificial, RAG Híbrido y Observabilidad
**Rol:** *AI System Architect & MLOps Engineer*

#### 1. Arquitectura IA Observable y Evaluable
- **RAG Híbrido en Qdrant:** Persistencia vectorial real con búsqueda densa + dispersa, filtros de payload (`rama_cientifica`, `asignatura`, `unidad`, `pagina_inicio`) e idempotencia por **doble hash** (`content_hash` + `embed_hash`), sustituyendo el antiguo `_memory_store` en memoria (ADR-006).
- **Pipeline de Ingesta 4 Capas:** Endpoint `/api/pdf/structure-4layers` en `cerebro-py` con extracción vía PyMuPDF y validaciones estructuradas.
- **LLM Router y Observabilidad:** Proveedor primario **Gemini** con fallback automático a **OpenAI**, trazas de latencia, tokens reales y coste estimado en **Langfuse**, más logs JSON estructurados con `correlation_id` (ADR-003).
- **Guardrails Deterministas y Evals:** Validación de entrada/salida con **Pydantic v2** / **Zod**, `detect_prompt_injection` y `validate_numerical_integrity` en [`guardrails.py`](../../cerebro-py/services/guardrails.py). Gate automatizado con **28/28** evals de contratos y **10/10** evals semánticos RAG (`Context Recall = 1.00`, `Numerical Grounding = 1.00`, `Adv Catch = 1.00`).

#### 2. Calidad y Suite de Tests Verificada
- **Frontend / BFF:** Vitest (**8 suites · 28/28**) + Playwright (**3/3**).
- **Backend Python (`cerebro-py`):** Pytest (**49/49**) + paquete defensivo **`ais_guard`** (**29/29**).

---

## 🛡️ 3. Defensa Activa de API (`ais_guard` en `cerebro-py`)

Integración del paquete desacoplado [`cerebro-py/ais_guard/`](../../cerebro-py/ais_guard/) en [`cerebro-py/main.py`](../../cerebro-py/main.py) para proteger la superficie expuesta de la API (abuso automatizado, enumeración `3×404`, concurrencia e intentos de *prompt injection*) sin acoplar lógica defensiva a los módulos de negocio (`quiz_generator`, `pdf_structure`, `chat_streaming`). Referencia arquitectónica: **ADR-007** en [`docs/architecture/decisions.md`](../../docs/architecture/decisions.md).

### Arquitectura de Dos Caminos

| Componente | Responsabilidad | Decisiones de Diseño |
| :--- | :--- | :--- |
| **Hot Path (`AISGuardMiddleware`)** | Inspección ligera por petición antes de llegar a los endpoints protegidos. | Registrado **antes** que `CORSMiddleware` en `cerebro-py/main.py` para garantizar cabeceras CORS válidas incluso en respuestas `429`/`503`. |
| **Resiliencia (*fail-open*)** | Evita que una incidencia de Redis tumbe el LMS. | Operaciones Redis protegidas con `try/except`, *timeout* corto (**`AIS_REDIS_TIMEOUT_MS=50`**) e import diferido (*lazy*). |
| **Aislamiento (*bulkhead*)** | Contención precisa sin *kill switch* global. | Bloqueo temporal acotado a la tupla **`(app_id, route, subject)`**. |
| **Rutas excluidas** | Rutas operativas sin inspección ni acceso a Redis. | Configuradas vía **`AIS_EXCLUDED_PATHS`** (`/health`, `/docs`, `/openapi.json`). |
| **Cold Path (`AISGuardWorker`)** | Análisis asíncrono multi-app sobre eventos registrados. | Agrupa eventos por `(app_id, vector)`, aplica **muestreo frugal de 1–3 eventos** y sanitización previa. Opera siempre con **`auto_apply: false`** (**HITL** obligatorio: ninguna regla se activa sin aprobación humana). |

### Estado Actual, Validación y Rotación de Credenciales
- **Modo desplegado:** **`AIS_MODE=shadow`** — periodo de observación de **1–2 semanas** sin bloquear tráfico, orientado a medir falsos positivos antes de evaluar la transición a `enforce`.
- **Tests automatizados:** **29/29 tests pasando** en `ais_guard` (22 heredados del laboratorio base + 7 específicos de `ais_guard`).
- **Smoke tests locales verificados:**
  - `GET /health` → **`200 OK`**
  - `POST /api/chat/stream` → **`200 OK`**, `text/event-stream` (**SSE sin buffering**) y cabeceras **CORS intactas**.
- **Rotación de secreto M2M:** Se dejó constancia de la rotación de **`ALQUIMIA_BACKEND_API_KEY`** (sin registrar ningún valor, clave ni token real en el repositorio).

---

## 📊 4. Cuadro Comparativo de Hallazgos y Evolución

| Dominio | Hallazgo Histórico (Pre-Fase 0) | Estado Actual (Post-Fase 4 + `ais_guard`) |
| :--- | :--- | :--- |
| **Arquitectura & Backend** | Astro 6, webhook síncrono `n8n`, `user_id` simulado (`estudiante-demo`). | **Resuelto:** Next.js 16 + BFF Zod + AWS SQS/DLQ/Lambda + Auth SSR y RLS **100%**. |
| **Rate Limiting & Seguridad API** | Sin *rate limiting* ni capa defensiva en `cerebro-py`. | **Resuelto / En observación:** Upstash Redis en BFF + M2M `ALQUIMIA_BACKEND_API_KEY` rotada + `ais_guard` en **`AIS_MODE=shadow`**. |
| **IA, RAG & Guardrails** | `_memory_store` en memoria y solo *prompt engineering*. | **Resuelto:** Qdrant RAG híbrido + doble hash + `guardrails.py` + LLM Router + Langfuse + Evals en CI. |
| **UX & Pedagogía EdTech** | Riesgo de *timeout* en IA y falta de feedback en operaciones largas. | **Mitigado:** *Streaming* SSE sin buffering + jobs asíncronos `202 Accepted` con estado persistido en `async_jobs`. |

---

## 🔜 5. Hallazgos Pendientes (Próximo Corte de Auditoría)

1. **Revisión de telemetría en `ais:events`:** Analizar los eventos acumulados tras las **1–2 semanas** de observación en `AIS_MODE=shadow` para cuantificar falsos positivos y patrones reales de abuso.
2. **Evaluación selectiva de `enforce`:** Decidir qué endpoints concretos (por ejemplo, rutas sensibles como `/api/chat/stream`, `/api/pdf/structure`, `/api/quiz/generate`) pasan de `shadow` a `enforce` bajo aprobación HITL.
3. **Sincronización de `.env.example`:** Confirmar que [`.env.example`](../../.env.example) incluye todas las variables de configuración `AIS_*` (`AIS_APP_ID`, `AIS_MODE`, `AIS_REDIS_URL`, `AIS_REDIS_TIMEOUT_MS`, `AIS_FAIL_OPEN`, `AIS_EXCLUDED_PATHS`, `AIS_BULKHEAD_ENABLED`) con valores de ejemplo y **sin secretos**.

---

## 📌 Conclusión General

**Alquimia LMS** ha completado la transición desde un prototipo inicial síncrono (Astro + `n8n`) hacia una **plataforma híbrida de nivel producción** (Next.js 16 + Supabase Auth/RLS + AWS SQS/S3/Lambda en Terraform + Qdrant RAG híbrido + Evals automatizados). Con la integración desacoplada de **`ais_guard/`** en modo **`shadow`** y la rotación de `ALQUIMIA_BACKEND_API_KEY`, la plataforma incorpora defensa activa observable manteniendo la estabilidad del *streaming* SSE y las garantías de *fail-open* antes del próximo corte de auditoría.
