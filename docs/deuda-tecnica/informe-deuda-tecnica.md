# Informe de Deuda Técnica — Alquimia LMS

**Fecha:** 2026-12-26  
**Alcance:** Análisis empírico del estado actual del repositorio (`src/`, `cerebro-py/`, `infra/`, `docs/`, `package.json`, `.github/workflows/` y árbol Git).  
**Referencia previa:** [informe-auditoria-critica.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/checklist-audit/informe-auditoria-critica.md) (2026-12-23) y [consolidacion-deuda-tecnica-implementation-plan.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/docs/plans/consolidacion-deuda-tecnica-implementation-plan.md).

---

## 1. Resumen Ejecutivo

El proyecto ha progresado mucho en **consolidación arquitectónica y seguridad** respecto al informe del 2026-12-17: `@nanostores/react`, `n8n`, `vectorstore_supabase.py` y `pdf-parse` ya se han retirado del árbol de trabajo, `next.config.mjs` ya incluye cabeceras HTTP de seguridad (CSP, HSTS, `X-Frame-Options`, `nosniff`), `infra/main.tf` ya usa ECR `IMMUTABLE`, backend remoto S3 y SSM `SecureString`, y la suite de TypeScript/Vitest pasa en verde.

Sin embargo, **no es exacto afirmar que no quede deuda técnica** (como indica actualmente [docs/README.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/docs/README.md#L48-L49)). Persisten **deudas reales de mantenibilidad, tipado, testing, observabilidad, configuración y control de versiones**.

### Estado rápido de verificaciones

| Check / Métrica | Resultado | Diagnóstico |
| :--- | :---: | :--- |
| `tsc --noEmit` (`npm run lint`) | **OK (0 errores)** | El comando `lint` **solo** ejecuta `tsc --noEmit`; no hay ESLint ni linter de estilo. |
| `vitest run` (`npm test`) | **8/8 suites · 28/28 tests** | Pasa, pero con ruido en `stderr` (`ECONNREFUSED` a `127.0.0.1:8155` y `AWS_S3_BUCKET` no mockeados) y warning de `__dirname` en `vitest.config.ts`. |
| `pytest cerebro-py/tests` | **49 passed con `PYTHONPATH=cerebro-py`** (falla sin él) | 11 errores de `ModuleNotFoundError` si se ejecuta directamente (`python -m pytest`). Falta `pyproject.toml`/`pytest.ini` con `pythonpath = ["."]`. Warning de `pytest-asyncio` y `sacremoses`. |
| Usos de `any` en `src/` (sin `__tests__`) | **105 ocurrencias** | Concentrados en `admin/documents`, `admin/tarjetas`, `DocumentEditor.tsx`, `DatasetViewerModal.tsx` y handlers `catch (error: any)`. |
| Archivo más grande (`DocumentEditor.tsx`) | **1.651 líneas** | *God component* claro; duplica al segundo archivo más grande (`PdfCanvasViewer.tsx`, 830 líneas). |
| `console.log/warn/error` en `src/` (sin tests) | **44 ocurrencias** | 18 de ellas solo en `DocumentEditor.tsx`, pese a existir logger estructurado en `src/lib/shared/logger.ts`. |
| `print()` en `cerebro-py/` (código prod) | **5 ocurrencias** | Deberían usar `json_logger.py`. |
| `TODO`/`FIXME`/`HACK`/`@ts-ignore`/`eslint-disable` | **0 reales** | Las 2 únicas coincidencias fueron la palabra española `"TODO"`/`"TODOS"` en comentarios. |
| Referencias residuales a `n8n` / `nanostores` / `vectorstore_supabase` | **0 activas** | Solo 1 comentario desactualizado en `DocumentEditor.tsx:842` mencionando `pdf-parse`. |
| Cambios sin commitear en Git | **~45 archivos** | Refactor completo de `src/lib/` + retirada de `n8n` + docs pendientes de consolidar en commit(s). |

---

## 2. Desglose de Deuda Técnica por Prioridad

### 🔴 Prioridad Alta (Impacto directo en mantenibilidad, estabilidad u operación)

1. **Cambios masivos sin commitear (higiene Git / riesgo de regresión)**
   - El árbol de trabajo tiene ~45 archivos modificados, eliminados y sin seguimiento (refactor `src/lib/*` → `domain/` + `security/` + `shared/`, borrado de `src/app/api/v1/integrations/n8n/route.ts`, `audit/`, `docs/README.md`, `package.json`, `package-lock.json`, tests y componentes).
   - **Acción:** Separar y confirmar en commits atómicos (`refactor(lib)`, `chore(cleanup)`, `docs`) tras verificar `npm run build` y `pytest`.

2. **Ausencia de Linter, Formatter y Configuración de Calidad**
   - No existen configs de **ESLint**, **Prettier**, **Ruff**, **Mypy** ni `.editorconfig` en la raíz ni en `cerebro-py/`.
   - El script `"lint": "tsc --noEmit"` en [package.json](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/package.json#L13) oculta la falta de linting real (reglas React Hooks, imports no usados, `no-explicit-any`, `no-console`, accesibilidad).
   - **Acción:** Añadir ESLint flat config (Next.js + TypeScript) para frontend/API y `pyproject.toml` con `ruff` + `pytest` (`pythonpath`) para `cerebro-py`.

3. **Falta de `pyproject.toml` / `pytest.ini` en `cerebro-py/`**
   - Ejecutar `python -m pytest cerebro-py/tests` falla con `11 errors` de importación (`ModuleNotFoundError: main / schemas / evals / services / lambda_handler`). Solo funciona si el desarrollador recuerda prefijar `PYTHONPATH=cerebro-py`.
   - Además, `pytest-asyncio` emite `PytestDeprecationWarning` por `asyncio_default_fixture_loop_scope` no configurado.
   - **Acción:** Crear `cerebro-py/pyproject.toml` definiendo `pythonpath = ["."]`, `testpaths = ["tests"]` y `asyncio_default_fixture_loop_scope = "function"`.

4. **Exposición de `details: error.message` en respuestas HTTP de error**
   - [cerebro/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/cerebro/route.ts#L213-L221) devuelve `details` con `error.message` en `503`.
   - [storage/view/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/storage/view/route.ts#L140-L147) devuelve `details: message` en `500`.
   - [admin/documents/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts#L33-L35) devuelve `error.message` directo al cliente en `500`.
   - **Acción:** Registrar el detalle únicamente en servidor (`logger.error` con `correlation_id`) y devolver mensajes genéricos + `correlation_id` al cliente.

5. **Observabilidad incompleta en AWS (alarmas sin notificación)**
   - En [infra/main.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/main.tf#L202-L235), `dlq_visible_messages` y `lambda_worker_errors` **no definen `alarm_actions` (SNS)**. Las alarmas pueden cambiar a estado `ALARM` sin avisar a nadie.
   - **Acción:** Crear un topic SNS con suscripción (email/Slack webhook) y enlazarlo a `alarm_actions` y `ok_actions`.

---

### 🟡 Prioridad Media (Complejidad estructural, tipado y tests)

6. ***God Components* y concentración de complejidad**
   Los 6 archivos de producción más grandes concentran una proporción muy alta de lógica mixta (UI + estado + red + negocio):

   | Líneas | Archivo | Deuda principal |
   | :---: | :--- | :--- |
   | **1.651** | `src/components/admin/DocumentEditor.tsx` | Mezcla fetching, agrupación, preview, edición TipTap, modales, 18 `console.*` y múltiples `any`. |
   | **830** | `src/components/pdf/PdfCanvasViewer.tsx` | Renderizado PDF.js, zoom, sincronización y eventos en un solo archivo. |
   | **636** | `cerebro-py/ais_guard/worker.py` | Worker defensivo monolítico; candidato a separar análisis, muestreo y persistencia. |
   | **414** | `src/components/quiz/QuizEngine.tsx` | Lógica de evaluación, temporización y renderizado juntos. |
   | **392** | `cerebro-py/ais_guard/middleware.py` | Middleware de Hot Path con lógica extensa. |
   | **366** | `src/app/page.tsx` | Página principal con exceso de contenido/estructura inline. |

   - **Acción:** Descomponer `DocumentEditor.tsx` en prioridad (hooks `useDocuments`/`useDocumentCards`, componentes de barra lateral, preview y modales) y luego `PdfCanvasViewer.tsx`.

7. **Deuda de tipado estricto en TypeScript (`105` usos de `any`)**
   - Puntos críticos detectados:
     - `src/app/api/admin/documents/route.ts` (líneas 33, 79, 101, 110, 145, 244, 298)
     - `src/app/api/admin/tarjetas/route.ts` (líneas 35, 103, 168, 183)
     - `src/app/api/admin/datasets/route.ts` (línea 157) y `upload/route.ts` (línea 106)
     - `src/components/admin/DatasetViewerModal.tsx` (líneas 139–199)
     - `src/components/admin/DocumentEditor.tsx` (múltiples `any` en parámetros y estado)
     - `src/components/ChatSidebar.tsx`, `SidebarHierarchy.tsx`, `AdminProtectedRoute.tsx`
   - **Acción:** Usar `catch (error: unknown)` + helper compartido de manejo de errores, y tipar payloads de Supabase, `cards`, `chatmlPairs` y `ragChunks` desde interfaces/esquemas Zod.

8. **Uso inconsistente del logger estructurado**
   - `src/` mantiene **44** llamadas directas a `console.log`/`warn`/`error` (18 en `DocumentEditor.tsx`, 3 en `QuizEngine.tsx`, 3 en `rateLimiter.ts`, 2 en `jobs/route.ts`, `supabase/route.ts`, `upload/route.ts`, `PdfCanvasViewer.tsx`).
   - `cerebro-py/` mantiene **5** llamadas a `print()` en código de producción.
   - **Acción:** Reemplazar llamadas de servidor por `src/lib/shared/logger.ts` y en Python por `services/json_logger.py`.

9. **Tests unitarios con ruido y warning de configuración futura**
   - En [security_denial_of_wallet.test.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/__tests__/security_denial_of_wallet.test.ts), los tests disparan `fetch` real contra `127.0.0.1:8155` (`ECONNREFUSED`) y fallan internamente por falta de `AWS_S3_BUCKET`, generando ~40 KB de stacktraces en `stderr` aunque los asserts pasen.
   - `vitest.config.ts:12:25` usa `__dirname`, que Vite advierte como no soportado por `configLoader: 'native'` (usar `import.meta.dirname`).
   - **Acción:** Mockear `fetch` y env vars (`vi.stubEnv`) en `security_denial_of_wallet.test.ts` y migrar `__dirname` → `import.meta.dirname`.

---

### 🟢 Prioridad Baja (Documentación, limpieza menor y dependencias)

10. **Inconsistencias y afirmaciones obsoletas en documentación**
    - [docs/README.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/docs/README.md#L48-L49) afirma *"Sin deuda de código pendiente"*, lo cual no refleja la realidad de `DocumentEditor.tsx`, `105` `any`, falta de ESLint/Ruff ni `pyproject.toml`.
    - [CONTEXT.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/CONTEXT.md#L102-L120) mantiene el árbol antiguo de `src/lib/` sin reflejar `domain/`, `security/` y `shared/`.
    - El comentario en `src/components/admin/DocumentEditor.tsx:842` sigue mencionando `pdf-parse` aunque ya fue retirado.
    - Existen 4 carpetas/archivos de auditoría solapados (`audit/`, `auditorias/`, `.github/checklist-audit/`, con `.github/audit/AUDIT.md` movido/borrado). Conviene unificar el estado en `docs/README.md` y archivar informes superados (p. ej. el del 2026-12-17 ya mitigado en gran parte).

11. **Dependencia residual de `devDependencies` / entorno**
    - En `cerebro-py/requirements.txt`, `pytest` y `pytest-asyncio` están mezclados junto a dependencias de runtime de producción (`fastapi`, `pymupdf`, `redis`). Conviene separarlos en `requirements-dev.txt` (o grupos opcionales en `pyproject.toml`) para aligerar imágenes de despliegue.
    - Confirmar en entorno con red la ejecución periódica de `npm audit --omit=dev` y `pip-audit` (ambos integrados en CI, no verificables offline).

12. **Verificaciones manuales pendientes en la nube (de auditoría previa)**
    - Confirmar `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` en Vercel (para evitar fallback en memoria por instancia en producción).
    - Verificar alertas CodeQL/Dependabot/Ruleset en GitHub, los 4 buckets públicos de Storage en Supabase y `terraform apply` en AWS.

---

## 3. Plan de Acción Sugerido (3 Iteraciones Cortas)

| Iteración | Objetivo | Tareas clave | Esfuerzo estimado |
| :---: | :--- | :--- | :---: |
| **1 — Estabilizar y cerrar el ciclo actual** | Repo limpio y checks sin fricción | Commitear el refactor en curso; añadir `cerebro-py/pyproject.toml`; arreglar `vitest.config.ts` y mocks en `security_denial_of_wallet.test.ts`; ocultar `details` en errores `500`/`503`; actualizar `docs/README.md` y comentario `pdf-parse`. | Bajo (2–4 h) |
| **2 — Calidad automatizada e Infra** | Prevenir nueva deuda | Añadir ESLint + Ruff en local y CI; separar `requirements-dev.txt`; añadir SNS `alarm_actions` en Terraform; migrar `console.*`/`print()` de backend a loggers estructurados. | Medio (1 día) |
| **3 — Refactor estructural y tipado** | Reducir riesgo de cambio | Trocear `DocumentEditor.tsx` (1.651 → <300 líneas por módulo); eliminar los `105` usos de `any` empezando por API Routes (`admin/*`); revisar `PdfCanvasViewer.tsx`. | Medio–Alto (2–3 días) |
