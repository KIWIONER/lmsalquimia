# Implementation Plan — Remediación de Deuda Técnica (Alquimia LMS)

> **Fuente base:** [informe-deuda-tecnica.md](./informe-deuda-tecnica.md)  
> **Metodología:** `code-refinement-suite` — **Nivel 3 (Alta Complejidad)** (`PACK_ARCHITECT ➔ PACK_PLANNER ➔ PACK_CODER ➔ PACK_AUDITOR`)  
> **Fecha:** 2026-12-26

---

## 🚦 Clasificación de Complejidad y Alcance

**Nivel asignado:** **Nivel 3 — Arquitectura / Módulo Crítico (Alta Complejidad)**  
**Motivo:** El plan combina endurecimiento de respuestas de error en API Routes críticas, observabilidad en infraestructura AWS/Terraform (`alarm_actions` SNS), incorporación de linters/herramientas de calidad en ambos runtimes (Node + Python), refactorización estructural de un _god component_ de 1.651 líneas ([DocumentEditor.tsx](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/components/admin/DocumentEditor.tsx)) y saneamiento de 105 usos de `any` sin romper contratos existentes.

**Invariantes no negociables:**

1. **Cero regresiones funcionales:** `tsc --noEmit`, `vitest run` (`28/28`) y `pytest` (`49/49`) deben permanecer en verde al cierre de cada fase.
2. **Commits atómicos y sin `git push` automático:** El árbol actual (~45 archivos sin commitear) se consolida primero; nunca se ejecuta `git push` sin confirmación explícita.
3. **Hardening de errores sin fuga de contexto:** Ninguna ruta API debe exponer `error.message` crudo ni stacktraces al cliente; el detalle queda en logs estructurados del servidor con `correlation_id`.
4. **Refactoring incremental con contrato intacto:** `DocumentEditor.tsx` y `PdfCanvasViewer.tsx` se dividen preservando props, comportamiento y flujo de guardado/publicación.

---

## 📐 PACK 1: ARCHITECT — Evaluación ToT y Panel de 3 Expertos

### Árbol de Decisiones (Tree of Thoughts)

| Estrategia                                                         | Ventajas                                                                                                                | Riesgos / Costos                                                                                                                    |   Veredicto    |
| :----------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- | :------------: |
| **A. Big-Bang Refactor** (arreglar todo en una sola rama/commit)   | Un solo ciclo de revisión aparente                                                                                      | Alto riesgo de regresiones en `DocumentEditor.tsx` y API Routes; imposible de revertir por partes; mezcla refactor, tooling e infra | ❌ Descartada  |
| **B. Iterativo por Fases Independientes (3 Iteraciones)**          | Cada fase compila y pasa tests por separado; rollback trivial; separa higiene Git, tooling/infra y refactor estructural | Requiere disciplina de commits atómicos por fase                                                                                    | ✅ **Elegida** |
| **C. Solo Quick Fixes (ignorar `any`, ESLint y `DocumentEditor`)** | Muy rápido en el corto plazo                                                                                            | Mantiene la deuda estructural creciente, sin guardrails automáticos en CI para evitar nuevas regresiones                            | ❌ Descartada  |

### Revisión de los 3 Expertos

- **UX / UI Specialist:** Al dividir [DocumentEditor.tsx](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/components/admin/DocumentEditor.tsx) y [PdfCanvasViewer.tsx](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/components/pdf/PdfCanvasViewer.tsx), evitar cambios visuales accidentales, mantener accesibilidad en botones/modales y garantizar feedback claro con `correlation_id` cuando falle una petición API.
- **Dev Lead:** Priorizar primero `pyproject.toml` (desbloquea `pytest` sin `PYTHONPATH`), limpiar ruido de `stderr` en tests y configurar ESLint + Ruff **antes** de refactorizar `DocumentEditor.tsx` para que los nuevos módulos nazcan limpios y tipados.
- **Security Specialist:** Cerrar cuanto antes la fuga de `details: error.message` en `cerebro/route.ts`, `storage/view/route.ts` y `admin/documents/route.ts`; conectar alarmas CloudWatch (`dlq_visible_messages` y `lambda_worker_errors`) a un topic SNS; separar `pytest` de `requirements.txt` de producción.

---

## 📝 PACK 2: PLANNER — Diseño por Fases (Step-Back + 3 Ciclos de Refinamiento)

### Ciclo de Refinamiento Aplicado

1. **Ciclo 1 (Aislamiento):** Se separó la consolidación del árbol Git actual (Fase 0) del trabajo nuevo para no mezclar diffs de la migración `src/lib/` con este plan.
2. **Ciclo 2 (Orden de dependencias):** Tooling y tests limpios (Fases 1–2) preceden al refactor de tipado y componentes grandes (Fases 3–4), reduciendo fricción y falsos positivos.
3. **Ciclo 3 (Edge cases y pruebas):** Se añadieron comprobaciones para respuestas de error opacas, ejecución real de `pytest` sin variables de entorno manuales y verificación de comportamiento de `DocumentEditor` con mocks y datos reales de Supabase/JSONL.

### Detalle Técnico por Fase

#### Fase 0 — Higiene Git y Consolidación Base

- Revisar `git status` y agrupar los ~45 cambios pendientes en commits atómicos:
  - `refactor(lib): organize src/lib into domain, security and shared`
  - `chore(cleanup): remove legacy n8n endpoint and unused deps`
  - `docs: add docs/README.md and technical debt report`
- Confirmar que el árbol queda limpio antes de iniciar la Fase 1.

#### Fase 1 — Estabilización Rápida, Tests Limpios y Hardening de Errores (Iteración 1)

- **`cerebro-py/pyproject.toml`:** crear configuración declarativa con `[tool.pytest.ini_options]` (`pythonpath = ["."]`, `testpaths = ["tests"]`, `asyncio_default_fixture_loop_scope = "function"`). Como `pyproject.toml` vive dentro de `cerebro-py/`, ejecutar siempre `python -m pytest -c cerebro-py/pyproject.toml -q` desde la raíz (o `cd cerebro-py; python -m pytest -q`) en local y CI para garantizar que `pythonpath = ["."]` se cargue.
- **`vitest.config.ts`:** migrar `__dirname` a `import.meta.dirname` para eliminar el warning de `configLoader: 'native'`.
- **`src/__tests__/security_denial_of_wallet.test.ts`:** mockear `global.fetch` y variables de entorno (`vi.stubEnv('AWS_S3_BUCKET', ...)`) para eliminar los stacktraces `ECONNREFUSED` en `stderr` manteniendo las aserciones de `429`/`503`.
- **Hardening de respuestas de error (sin fuga de `error.message`):**
  - [cerebro/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/cerebro/route.ts#L213-L221): eliminar `details` de la respuesta `503` y registrar con `logger.error` + `correlation_id`.
  - [storage/view/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/storage/view/route.ts#L140-L147): eliminar `details: message` en `500` y devolver mensaje genérico + `correlation_id`.
  - [admin/documents/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts#L33-L35): sustituir `{ error: error.message }` en `500` por mensaje genérico + log estructurado.
- **Sincronización documental:**
  - Actualizar [docs/README.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/docs/README.md#L48-L49) para enlazar `docs/deuda-tecnica/` y retirar la frase _"Sin deuda de código pendiente"_.
  - Actualizar el árbol de `src/lib/` en [CONTEXT.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/CONTEXT.md#L102-L120).
  - Actualizar el comentario obsoleto de `pdf-parse` en `src/components/admin/DocumentEditor.tsx:842`.

#### Fase 2 — Calidad Automatizada, Logging Estructurado e Infraestructura (Iteración 2)

- **ESLint en Next.js / TypeScript:** añadir `eslint.config.mjs` (con `@typescript-eslint` y reglas de React Hooks, `@typescript-eslint/no-explicit-any: "warn"`, `no-console: "warn"`) y actualizar `package.json` (`"typecheck": "tsc --noEmit"`, `"lint": "eslint src"`). **No usar `--max-warnings 0` ni poner esas dos reglas en `error` hasta cerrar la Fase 4**, evitando romper CI durante las Fases 3–4.
- **Ruff en `cerebro-py/`:** configurar `[tool.ruff]` en `cerebro-py/pyproject.toml` y separar dependencias de desarrollo (`pytest`, `pytest-asyncio`) en `cerebro-py/requirements-dev.txt`.
- **Logging estructurado:**
  - Sustituir `console.log`/`warn`/`error` en rutas de servidor (`src/app/api/**` y `src/lib/**`) por `src/lib/shared/logger.ts`.
  - Sustituir los 5 `print()` de producción en `cerebro-py/` por `services/json_logger.py`.
- **Terraform / CloudWatch SNS ([infra/main.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/main.tf#L202-L235)):**
  - Definir `variable "alert_email"` con `default = ""` en `infra/variables.tf`.
  - Declarar `aws_sns_topic` para alertas operativas (`alquimia_alerts`) y proteger la suscripción email (`aws_sns_topic_subscription`) con `count = var.alert_email != "" ? 1 : 0` para no romper `terraform validate` ni entornos sin correo configurado.
  - Conectar `alarm_actions` y `ok_actions` en `dlq_visible_messages` y `lambda_worker_errors`.
  - Validar con `terraform fmt -check` y `terraform validate` (no ejecutar `apply` sin confirmación).

#### Fase 3 — Tipado Estricto en API Routes y Componentes (Iteración 3A)

- Crear helper compartido `getErrorMessage(error: unknown): string` para reemplazar el patrón `catch (error: any)`. **Restricción estricta (Invariante #3):** usar `getErrorMessage` **exclusivamente** para logs internos en servidor (o UI de desarrollo), **nunca** para devolver el string en el JSON de una API Route; al cliente devolver siempre mensaje genérico + `correlation_id`.
- Erradicar `any` de forma priorizada:
  1. API Routes admin: `admin/documents/route.ts`, `admin/tarjetas/route.ts`, `admin/datasets/route.ts`, `admin/upload/route.ts`.
  2. Login y componentes core: `src/app/login/page.tsx`, `ChatSidebar.tsx`, `SidebarHierarchy.tsx`, `AdminProtectedRoute.tsx`.
  3. Modales y editor: `DatasetViewerModal.tsx` (tipar `chatmlPairs`, `ragChunks`, `esRecords`) y `DocumentEditor.tsx`.
- Meta cuantitativa: reducir de **105** `any` a **≤ 10** (y 0 en `src/app/api/**`).

#### Fase 4 — Descomposición de _God Components_ (Iteración 3B)

- **Red de seguridad previa obligatoria:** antes de extraer hooks o subcomponentes de `DocumentEditor.tsx`, añadir/ejecutar un smoke test (Playwright o RTL) que cubra el flujo crítico **cargar → editar → guardar/publicar** para detectar bugs sutiles de estado (`useEffect`, cierres, condiciones de carrera al guardar).
- **`src/components/admin/DocumentEditor.tsx` (1.651 líneas → módulos < 350 líneas):**
  - `hooks/useDocumentEditor.ts` (fetching, agrupación, selección, CRUD).
  - `hooks/useCardActions.ts` (guardado, reordenamiento, revisión/publicación).
  - `components/DocumentListSidebar.tsx` (lista agrupada por carpeta y acciones rápidas).
  - `components/CardPreviewPane.tsx` (modos de preview y renderizado markdown).
  - `components/DocumentEditorToolbar.tsx` (barra de estado/publicación).
  - Reemplazar los 18 `console.*` restantes y eliminar `any`.
- **`src/components/pdf/PdfCanvasViewer.tsx` (830 líneas):**
  - Extraer hook `usePdfDocument.ts` (carga y render de canvas PDF.js) y controles de barra/zoom `PdfToolbar.tsx`.

#### Fase 5 — Auditoría, Verificaciones Cloud y Cierre (`PACK_AUDITOR`)

- Ejecutar suite completa de checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `pytest` (sin `PYTHONPATH` manual) y `ruff check cerebro-py`.
- Ejecutar comprobación de seguridad de respuestas `500`/`503` (sin stacktraces ni `error.message` interno) y revisión de logs.
- Checklist de verificaciones externas pendientes (manual en consolas): `UPSTASH_REDIS_REST_*` en Vercel, alertas CodeQL/Ruleset en GitHub, buckets públicos en Supabase y `terraform apply`.

---

## 🧪 Matriz de Verificación y Edge Cases Críticos

| Escenario / Edge Case                                                                  | Método de prueba                                                                                             | Criterio de aceptación                                                                                                                               |
| :------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Ejecución de `pytest` sin `PYTHONPATH` manual                                          | `python -m pytest -c cerebro-py/pyproject.toml -q` desde la raíz (o `cd cerebro-py; python -m pytest -q`)    | **49 passed, 0 collection errors**, sin `PytestDeprecationWarning`                                                                                   |
| Error interno simulado en `/api/cerebro`, `/api/storage/view` y `/api/admin/documents` | Tests Vitest con `fetch`/S3/Supabase mockeados lanzando excepción con secreto ficticio (`"SECRET_DB_TOKEN"`) | La respuesta JSON **NO** contiene `details` ni `"SECRET_DB_TOKEN"`, incluye mensaje genérico + `correlation_id` y código HTTP correcto (`500`/`503`) |
| Ruido en suite Vitest                                                                  | `npm test`                                                                                                   | **28/28+ tests en verde**, sin `ECONNREFUSED` en `stderr` ni warning de `__dirname`                                                                  |
| ESLint no bloqueante en Fase 2                                                         | `npm run lint`                                                                                               | Sale con código `0` (reglas `no-explicit-any` y `no-console` en `warn`, sin `--max-warnings 0` hasta cierre de Fase 4)                               |
| Tipado estricto en API                                                                 | `git grep -n -E ":\s\*any\b                                                                                  | as\s+any\b" -- src/app/api/`                                                                                                                         | **0 coincidencias en `src/app/api/`** |
| Refactor `DocumentEditor` y `PdfCanvasViewer`                                          | Smoke test previo (Playwright/RTL) + `npm run build`                                                         | Flujo **cargar → editar → guardar/publicar** verificado antes y después; ningún archivo > 400 líneas salvo justificación                             |
| Alarmas Terraform                                                                      | `terraform fmt -check && terraform validate` en `infra/`                                                     | Válido y ambas alarmas vinculadas a `alarm_actions` SNS                                                                                              |
| **Regla de borde (flujos async y datos reales)**                                       | Test de integración existente de `lambda_handler` + test E2E de dataset/PDF real                             | Sin regresiones en persistencia incremental de `async_jobs` ni en variantes bilingües/unidades clínicas del dataset                                  |

---

## 🗺️ Mapa de Trabajo por Fases (Roadmap)

### Fase 0 — Higiene Git y Consolidación Base

- [ ] Revisar `git status` y agrupar los ~45 cambios pendientes en commits atómicos (`refactor(lib)`, `chore(cleanup)`, `docs`)
- [ ] Confirmar árbol de trabajo limpio antes de iniciar cambios nuevos

### Fase 1 — Estabilización Rápida, Tests Limpios y Hardening de Errores

- [ ] Crear `cerebro-py/pyproject.toml` con `pythonpath = ["."]`, `testpaths = ["tests"]` y `asyncio_default_fixture_loop_scope = "function"`
- [ ] Migrar `__dirname` a `import.meta.dirname` en `vitest.config.ts`
- [ ] Mockear `fetch` y `AWS_S3_BUCKET` en `src/__tests__/security_denial_of_wallet.test.ts`
- [ ] Eliminar `details` / `error.message` en respuestas `500`/`503` de `cerebro/route.ts`, `storage/view/route.ts` y `admin/documents/route.ts` (añadir `correlation_id` en log de servidor)
- [ ] Actualizar `docs/README.md`, `CONTEXT.md` (árbol `src/lib/`) y el comentario obsoleto de `pdf-parse` en `DocumentEditor.tsx:842`
- [ ] Verificar: `npm run lint`, `npm test` y `python -m pytest -c cerebro-py/pyproject.toml -q`

### Fase 2 — Calidad Automatizada, Logging Estructurado e Infraestructura

- [ ] Configurar ESLint (`eslint.config.mjs`) con `no-explicit-any` y `no-console` en `warn` (sin `--max-warnings 0` hasta Fase 4) y separar scripts `typecheck` y `lint` en `package.json`
- [ ] Configurar Ruff en `cerebro-py/pyproject.toml` y separar `pytest`/`pytest-asyncio` en `cerebro-py/requirements-dev.txt`
- [ ] Sustituir `console.*` en rutas/libs de servidor por `src/lib/shared/logger.ts`
- [ ] Sustituir los 5 `print()` de producción en `cerebro-py/` por `services/json_logger.py`
- [ ] Definir `variable "alert_email"` (`default = ""`), añadir topic SNS + suscripción con `count = var.alert_email != "" ? 1 : 0` y enlazar `alarm_actions`/`ok_actions` en `infra/main.tf`; validar con `terraform fmt -check` + `terraform validate`

### Fase 3 — Tipado Estricto (`any` → tipos reales)

- [ ] Crear helper compartido `getErrorMessage(error: unknown)` (uso exclusivo en logs internos de servidor o UI dev, nunca en JSON de respuesta API)
- [ ] Eliminar todos los `any` en `src/app/api/**` (`admin/documents`, `admin/tarjetas`, `admin/datasets`, `admin/upload`)
- [ ] Eliminar `any` en `login/page.tsx`, `ChatSidebar.tsx`, `SidebarHierarchy.tsx`, `AdminProtectedRoute.tsx` y `DatasetViewerModal.tsx`
- [ ] Verificar `0` usos de `any` en `src/app/api/**` y `npm run typecheck` limpio

### Fase 4 — Descomposición de _God Components_

- [ ] Añadir/ejecutar smoke test (Playwright o RTL) sobre `DocumentEditor.tsx` cubriendo **cargar → editar → guardar/publicar** antes de extraer hooks
- [ ] Extraer hooks y subcomponentes de `src/components/admin/DocumentEditor.tsx` (objetivo < 350 líneas por archivo, sin `console.*` ni `any`)
- [ ] Extraer hook `usePdfDocument` y barra de controles de `src/components/pdf/PdfCanvasViewer.tsx`
- [ ] Subir `@typescript-eslint/no-explicit-any` y `no-console` si aplica tras la limpieza y verificar `npm run build` + `npm test` (y `npm run test:e2e` si aplica)

### Fase 5 — Auditoría Pre-Despliegue (`PACK_AUDITOR`)

- [ ] Ejecutar suite completa: `typecheck`, `lint`, `vitest`, `build`, `pytest` (sin `PYTHONPATH`), `ruff`
- [ ] Verificar mediante test que ninguna respuesta `500`/`503` filtre información interna
- [ ] Revisar checklist de paneles externos (Vercel Redis, GitHub CodeQL/Ruleset, Supabase Storage, AWS `terraform apply`)
- [ ] Detenerse y solicitar confirmación explícita del usuario antes de cualquier `git push`

---

## ⚙️ Métodos Aplicados (Code Refinement Suite)

- **Clasificación Adaptativa (Nivel 3 — Alta Complejidad):** Se seleccionó el protocolo completo `PACK_ARCHITECT ➔ PACK_PLANNER ➔ PACK_CODER ➔ PACK_AUDITOR` por afectar API Routes, Terraform/AWS, pipelines de calidad en dos runtimes y refactorización estructural de componentes críticos.
- **Tree of Thoughts (`ToT`) + Panel de 3 Expertos (`PACK_ARCHITECT`):** Se compararon 3 enfoques (Big-Bang, Iterativo por fases y Quick Fixes) bajo perspectiva UX/UI, Dev Lead y Security Specialist, optando por ejecución incremental en 3 iteraciones con commits atómicos.
- **Step-Back Prompting + Self-Refinement Loop en 3 Ciclos (`PACK_PLANNER`):** Se abstrajeron primero los invariantes (cero regresiones, cero fugas de error, no mezclar refactor con higiene Git) y se refinó el orden de fases y la matriz de edge cases.
- **Chain of Verification (`CoVe`) + TDD (`PACK_CODER`, en ejecución):** Cada fase contrastará tipos, imports y referencias reales contra el repositorio antes de editar, y añadirá/actualizará tests verificables (`tsc`, `eslint`, `vitest`, `pytest`, `ruff`, `terraform validate`).
- **Red Teaming y Auditoría Pre-Push (`PACK_AUDITOR`, al cierre):** Se validará explícitamente la no fuga de detalles internos en respuestas `500`/`503` (simulación de excepción con secreto ficticio), la integridad de alarmas DLQ/Lambda y el cumplimiento estricto de la regla de no ejecutar `git push` sin autorización del usuario.
