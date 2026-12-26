# Plan de Implementación — Consolidación y Eliminación de Deuda Técnica (Alquimia LMS)

> [!IMPORTANT]
> **Objetivo:** dejar el repositorio limpio, con una sola herramienta canónica por responsabilidad, sin código ni dependencias muertas, y con una estructura defendible de principio a fin.

Este plan se basa en una inspección real del repositorio (no suposiciones). Cada fase es independiente, verificable y deja el proyecto en verde antes de pasar a la siguiente.

---

## Decisiones de arquitectura a consolidar

| Área | Estado actual | Decisión objetivo |
|---|---|---|
| **Estado global (Frontend)** | `zustand` (3 stores) + `@nanostores/react` (0 imports en `src/`) | **Solo `zustand`**; desinstalar `@nanostores/react` |
| **Orquestación legacy** | Restos de `n8n` en 3 archivos | **Eliminar `n8n` por completo**; solo AWS `SQS + Lambda` (`POST /api/jobs`) y `cerebro-py` |
| **Vectorstore (RAG)** | **Dual:** `Qdrant` (`vector_repository.py`, activo en publicación, UI y `/api/health`) vs `Supabase pgvector` (`vectorstore_supabase.py`, usado en `etl_ingest_flow.py`) | **Consolidar en uno solo** *(Recomendación: `Qdrant` como único almacén vectorial o confirmar si prefieres `pgvector`)* |
| **Dependencias Node** | `pdf-parse` en `devDependencies`, pero importado en runtime en `src/app/api/admin/documents/route.ts` | Mover `pdf-parse` a `dependencies` (o retirarlo si `cerebro-py` asume 100% del parseo) |
| **Organización `src/lib/`** | Mezcla módulos de dominio y adaptadores de infraestructura en la raíz | Separar en `src/lib/domain/` y `src/lib/infra/` (o mantener adaptadores agrupados por tecnología) |
| **Documentación** | Dispersa entre `docs/`, `auditorias/`, `.github/checklist-audit/` y `.github/audit/` | Índice único (`docs/README.md`) que declare qué es vigente y qué es archivo histórico |

---

## Fase 1 — Limpieza rápida de dependencias y código muerto (Riesgo muy bajo)

**Objetivo:** eliminar peso muerto y corregir la clasificación de dependencias.

1. **Desinstalar `@nanostores/react`** (verificado: 0 imports en `src/`).
   - Comprobar con `git grep nanostores` que no queda ninguna referencia.
   - Ejecutar `npm uninstall @nanostores/react`.
2. **Corregir `pdf-parse` en [package.json](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/package.json)**:
   - Actualmente está en `devDependencies` (línea 67), pero se importa en runtime en [route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts#L8).
   - **Opción A (conservadora):** moverlo a `dependencies` para garantizar disponibilidad en builds de producción (`--omit=dev`).
   - **Opción B (estricta):** eliminar el fallback Node y delegar el 100% de la extracción PDF a `cerebro-py` / AWS Lambda.
3. **Verificación:** `npm run lint` + `npm test`.

---

## Fase 2 — Retirada total de `n8n` (Riesgo bajo)

**Objetivo:** cerrar definitivamente la migración fuera de `n8n` para reducir superficie de ataque y complejidad mental.

Archivos afectados (verificados):
1. [src/app/api/v1/integrations/n8n/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/v1/integrations/n8n/route.ts) — eliminar el endpoint deprecado (o confirmar si prefieres mantener un `410 Gone` temporal durante una release).
2. [src/app/api/v1/integrations/supabase/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/v1/integrations/supabase/route.ts#L35-L68) — eliminar el bloque que lee `N8N_PROCESAR_PDF_URL` y hace `fetch` hacia n8n; sustituir por respuesta limpia o encolado real a `/api/jobs` (SQS) si ese webhook sigue en uso.
3. [src/store/chatStore.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/store/chatStore.ts#L275) — eliminar el fallback `NEXT_PUBLIC_N8N_CEREBRO_URL` (además, exponer URLs de webhooks internos como `NEXT_PUBLIC_*` es mala práctica).
4. **Limpieza de comentarios y variables:**
   - Revisar referencias residuales en `cerebro-py/services/chat_service.py` (línea 60), `src/app/api/cerebro/route.ts` (línea 163) y `.env.example`.
5. **Verificación:** `git grep -i n8n -- src/ cerebro-py/ .env.example`, `npm run lint`, `npm test` y `pytest`.

---

## Fase 3 — Consolidación de la capa vectorial (Riesgo medio)

**Objetivo:** que exista un único *source of truth* vectorial en todo el stack.

> [!NOTE]
> Hoy **Qdrant** está integrado en publicación (`admin/documents`), `cerebro-py/main.py`, `DocumentEditor.tsx` y `/api/health`, mientras que **`SupabaseVectorRepository`** (`vectorstore_supabase.py`) solo se usa en `cerebro-py/flows/etl_ingest_flow.py` y `cerebro-py/tests/test_vectorstore.py`.

**Camino recomendado (Consolidar en Qdrant):**
1. Adaptar [etl_ingest_flow.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/flows/etl_ingest_flow.py) para escribir en `QdrantVectorRepository` (`services/vector_repository.py`).
2. Actualizar o reemplazar `cerebro-py/tests/test_vectorstore.py` para cubrir `QdrantVectorRepository`.
3. Eliminar `cerebro-py/services/vectorstore_supabase.py` (o moverlo a `legacy/` si necesitas referencia temporal).
4. Documentar explícitamente en `docs/architecture/decisions.md` (ADR) la elección de **Qdrant** para búsqueda híbrida frente a `pgvector` y confirmar el contrato de variables en `.env.example`.

*(Alternativa si prefieres simplificar servicios cloud: consolidar en **Supabase `pgvector`** y retirar Qdrant de `health`, `admin/documents` y `config.py`. Pendiente de tu confirmación.)*

**Verificación:** `pytest` en `cerebro-py/` + comprobación de `/api/health` + test de publicación de documento.

---

## Fase 4 — Reordenamiento limpio de `src/lib/` (Riesgo medio)

**Objetivo:** distinguir de un vistazo la lógica de dominio de los adaptadores de infraestructura.

Propuesta mínima (sin sobre-ingeniería):
```text
src/lib/
├── auth/          # (mantener) adminAuth.ts, redirect.ts
├── aws/           # (mantener) clients.ts, jobContracts.ts
├── redis/         # (mantener) client.ts, rateLimiter.ts
├── supabase/      # (mantener) client.ts, middleware.ts, server.ts
├── schemas/       # (mantener) cerebro.ts
├── domain/        # (mover) books.ts, content.ts, tracking.ts, pdfSync.ts, codeFormatter.ts, markdownPlugins.ts
├── security/      # (mover) safePdfFetch.ts, pdfUploadValidation.ts
└── shared/        # (mover) logger.ts, cerebroClient.ts, supabase.ts (o integrar supabase.ts en supabase/)
```

1. Mover archivos en un único commit dedicado (`refactor: organize src/lib by concern`) usando actualización de imports en `src/` y `src/__tests__/`.
2. Evitar re-exports eternos: actualizar directamente los imports para no mantener dos rutas vivas.
3. **Verificación:** `npm run lint` (`tsc --noEmit`), `npm run build`, `npm test` y `npm run test:e2e` (si el entorno lo permite).

---

## Fase 5 — Índice único de documentación y contratos (Riesgo nulo)

**Objetivo:** que cualquier CTO, revisor o tú mismo en 6 meses sepa en 10 segundos qué está vigente.

1. Crear `docs/README.md` como **mapa maestro de documentación**:
   - Arquitectura vigente y stack consolidado (enlazar [CONTEXT.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/CONTEXT.md) y [decisions.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/docs/architecture/decisions.md)).
   - Estado de auditorías (`auditorias/`, `.github/checklist-audit/`, `.github/audit/`).
   - Planes activos (`docs/plans/`) vs históricos (`docs/archive/`, `docs/estrategia/`).
2. Añadir un bloque **“Stack Consolidado Vigente”** en [CONTEXT.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/CONTEXT.md) y [README.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/README.md) que liste exactamente los servicios activos (Next.js 16 + Zustand + Supabase + Upstash Redis + AWS S3/SQS/ECR/Lambda + `cerebro-py` + Vectorstore elegido).
3. Actualizar `.env.example` para eliminar variables de servicios retirados (`n8n`) y agrupar las activas por bloque (`Frontend/Auth`, `Redis`, `AWS`, `cerebro-py`, `Vectorstore`).

---

## Matriz de verificación final

- [ ] `git grep nanostores` → 0 resultados
- [ ] `git grep -i n8n -- src/ cerebro-py/ .env.example` → 0 referencias activas
- [ ] Un solo vectorstore activo en `src/` y `cerebro-py/`
- [ ] `npm run lint` (`tsc --noEmit`) pasa sin errores
- [ ] `npm run build` compila limpio
- [ ] `npm test` (Vitest) y `pytest` (`cerebro-py/`) pasan en verde
- [ ] `docs/README.md` y `.env.example` reflejan exactamente la realidad del código

---

## Preguntas abiertas antes de ejecutar

1. **Vectorstore definitivo:** ¿Confirmas consolidar en **Qdrant** (ya conectado en UI/health/publicación) y retirar `vectorstore_supabase.py`, o prefieres simplificar servicios consolidando en **Supabase `pgvector`**?
2. **`pdf-parse`:** ¿Prefieres **moverlo a `dependencies`** (mantener fallback Node por seguridad) o **eliminarlo** para que solo `cerebro-py`/Lambda parsee PDFs?
3. **Endpoint `/api/v1/integrations/n8n`:** ¿Lo **eliminamos** directamente o lo mantenemos devolviendo `410 Gone`?
4. **Alcance de la Fase 4 (`src/lib/`):** ¿Quieres ejecutar el reordenamiento en este mismo ciclo o empezar solo por las fases 1, 2, 3 y 5 (menor diff)?
