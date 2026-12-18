# Informe de Auditoría de Seguridad Crítica — Alquimia LMS

**Evaluador de referencia:** [checklist_de_auditor_a_de_seguridad_cr_tica_alquimia_lms.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/checklist-audit/checklist_de_auditor_a_de_seguridad_cr_tica_alquimia_lms.md)  
**Fecha de auditoría:** 2026-12-17  
**Alcance:** Código fuente (`src/`, `cerebro-py/`, `supabase/`, `infra/`), estado en vivo de Supabase, AWS (`eu-west-1`), Vercel y GitHub (`KIWIONER/lmsalquimia`).

---

## Resumen Ejecutivo

| Bloque | Estado | Controles Cumplidos | Brechas / Pendientes Clave |
| :--- | :---: | :--- | :--- |
| **1. Identidad, Auth y Supabase RLS** | ⚠️ **Parcial (Fuerte)** | Sesión demo invalidada (`204`), `app_metadata` degradado a `student`, `INSERT`/`UPDATE`/`DELETE` bloqueados (`403`/`0 rows`), `0` usos de `user_metadata` ni `SECURITY DEFINER` en código/migraciones | 4 buckets de Supabase Storage con `public: true` y `file_size_limit: null`; ejecutar las 2 consultas SQL de verificación en vivo en Supabase SQL Editor |
| **2. API Next.js y Defensa IA / LLM** | ❌ **Brechas Altas** | Auth-first (`401` + `no-store`) en `/api/cerebro`, Zod `.strict()` + `max(2000)`, guardrails y `rehype-sanitize` | Sin Upstash Redis configurado (rate limit solo en memoria); sin cuota diaria específica para cuenta demo; sin *kill-switch*; CodeQL `#3` (`critical`) en `documents/route.ts:110` (`fetch(pdf_url)` en fallback Node) y `#4` (`high`) en `codeFormatter.ts:70` |
| **3. AWS, Lambda, SQS y Terraform** | ⚠️ **Parcial (Bueno)** | `backend "s3"` cifrado y `.tfstate` local eliminado; IAM mínimo privilegio; S3 CORS limpio + Public Access Block 4/4; Budgets 5 USD | Sin `reserved_concurrent_executions` en Lambda; `0` alarmas CloudWatch en DLQ/Lambda; falta `.dockerignore` en `cerebro-py/`; cambio SSM `SecureString` pendiente de subir imagen Docker y `terraform apply` |
| **4. Supply Chain y GitHub Público** | ❌ **Brechas Altas** | Dependabot alerts activado, Secret scanning en `0` abiertas, Actions fijadas por SHA | **4 alertas abiertas en CodeQL** (`2 critical`, `1 high`, `1 medium`); `main` sin *Branch Protection* ni *Rulesets*; falta `SECURITY.md`; `requirements.txt` con `>=` sin fijar versiones exactas; faltan fingerprints históricos en `.gitleaksignore` |
| **5. Verificación y Observabilidad** | ⚠️ **Parcial** | Logs JSON estructurados sin tokens en Next.js y `cerebro-py` | CodeQL `#1` (`medium`) por `str(e)` en `cerebro-py/main.py`; sin test de humo periódico del rol demo; sin alertas de picos `401`/`403`/`429`/`5xx` |

---

## Evaluación Detallada por Bloque

### Bloque 1. Identidad, Auth y Supabase RLS

- ✅ **Invalidación de sesiones previas de `demo.alumno@alquimia.es`:** Ejecutado `POST /auth/v1/logout?scope=global` (`204`).
- ✅ **Cero confianza en `user_metadata`:** `git grep` sobre `supabase/`, `src/` y `cerebro-py/` devuelve **0 coincidencias**. `user_metadata` de `demo.alumno@alquimia.es` solo contiene `{"email_verified":true,"full_name":"Alumno Demo","role":"demo_student"}`.
- ✅ **Auditoría `INSERT`/`UPDATE`/`DELETE` en vivo:** Con JWT de `demo.alumno@alquimia.es`, `nutricionista.documentos` y `nutricionista.tarjetas` devuelven `403` en `INSERT` y `200 []` (0 filas) en `PATCH`/`DELETE` sobre IDs reales; `public.async_jobs` muestra `0` registros ajenos; `/api/admin/documents` devuelve `401`.
- ✅ **Funciones `SECURITY DEFINER`:** `git grep` sobre `supabase/migrations/` devuelve **0** funciones `SECURITY DEFINER` (`check_failed_attempts()` en [2026112502_triggers_and_realtime.sql](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/supabase/migrations/2026112502_triggers_and_realtime.sql) es `SECURITY INVOKER`). *(Pendiente ejecutar las 2 queries SQL en Supabase SQL Editor para confirmar objetos fuera de migraciones).*
- ⚠️ **Aislamiento de Storage en Supabase:** La consulta a `/storage/v1/bucket` detectó **4 buckets** (`nexus-documentos-pesados`, `inmuebles`, `cerebro-nutricionista`, `marketing_assets`), todos con `public: true` y `file_size_limit: null`. Si alguno no es público intencionadamente o es residual, debe restringirse o eliminarse.
- ✅ **Aislamiento de `SUPABASE_SERVICE_ROLE_KEY`:** No aparece en componentes `'use client'` ni en respuestas HTTP de error.

---

### Bloque 2. API Next.js y Defensa de IA / LLM (Anti *Denial of Wallet*)

- ❌ **Rate limiting real (persistente):** `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` **no están configurados** ni en `.env.local` ni en Vercel. [rateLimiter.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/redis/rateLimiter.ts) opera con el fallback en memoria por instancia serverless (fácilmente evadible en Vercel entre *cold starts*). Además, [view/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/storage/view/route.ts) no aplica rate limiting.
- ❌ **Cuota diaria para cuenta demo:** No existe un tope diario diferenciado para `demo.alumno@alquimia.es` (comparte `30` chats/h y `10` quizzes/h en memoria).
- ⚠️ **Validación `.strict()` y `Content-Type`:** [cerebro.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/schemas/cerebro.ts) define `.strict()` y `max(2000)` en `query`/`chatInput`, pero [cerebro/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/cerebro/route.ts) no valida explícitamente la cabecera `Content-Type: application/json` (`415`) antes de `request.json()`.
- ⚠️ **Guardrails Prompt Injection / XSS:** `guardrails.py`, `health_pdf_pipeline.py`, `chat_service.py` y `rehype-sanitize` en [markdownPlugins.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/markdownPlugins.ts) están activos. Sin embargo, CodeQL alerta `#4` (`js/bad-tag-filter`, **high**) señala que [codeFormatter.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/codeFormatter.ts#L70) usa `/<script[^>]*>([\s\S]*?)<\/script>/gi` (no captura `</script >`).
- ❌ **Anti-SSRF en fallback Node y análisis estático:** CodeQL alerta `#3` (`js/request-forgery`, **critical**) detecta que [documents/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts#L110) hace `fetch(pdf_url)` sin validar en el fallback de `pdf-parse`. CodeQL alerta `#2` (`py/full-ssrf`, **critical**) señala [url_security.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/services/url_security.py#L110) por flujo de datos desde `pdf_url`.
- ❌ **Kill-switch de emergencia:** No existe flag (`DISABLE_DEMO_LOGIN` / `PAUSE_CEREBRO_AI`) para desactivar en segundos el botón demo o `/api/cerebro` sin redeployar.

---

### Bloque 3. AWS, Lambda, SQS y Terraform

- ✅ **Estado Terraform remoto y cifrado:** Configurado en [versions.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/versions.tf) (`alquimia-lms-terraform-state-876184158563`, SSE AES256, Versioning, `use_lockfile = true`), `.tfstate` locales eliminados.
- ✅ **IAM `bff_nextjs`:** Sin comodines `*`; acotado a `sqs:SendMessage` en la cola principal y `s3:GetObject`/`PutObject` en los prefijos permitidos.
- ⚠️ **Concurrencia en Lambda:** `sqs_to_lambda` tiene `maximum_concurrency = 5`, pero `aws_lambda_function.alquimia_worker` no define `reserved_concurrent_executions` (`aws lambda get-function-concurrency` vacío).
- ❌ **Alertas de presupuesto y DLQ:** AWS Budgets (5 USD) activo, pero `aws cloudwatch describe-alarms` devuelve **`[]`** (sin alarmas para mensajes en `alquimia-lms-dev-async-jobs-dlq` ni errores de Lambda).
- ⚠️ **Contenedor `cerebro-py` y SSM:** [Dockerfile.lambda](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/Dockerfile.lambda) copia únicamente código fuente necesario (sin `.env` ni `tests/`), pero falta `.dockerignore` en `cerebro-py/`. La migración a SSM `SecureString` ya está en [main.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/main.tf) y [job_repository.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/services/job_repository.py), pendiente de subir nueva imagen a ECR y ejecutar `terraform apply`.
- ✅ **S3 CORS y Public Access Block:** `https://*.vercel.app` eliminado y los 4 flags de bloqueo público en `true`.

---

### Bloque 4. Supply Chain y Repositorio Público en GitHub

- ⚠️ **Secretos históricos y `.gitleaksignore`:** Alerta `#1` de Secret Scanning (`scratch/recovery_ud10.cjs`) está `resolved` (`revoked`), pero [.gitleaksignore](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.gitleaksignore) aún no incluye los 3 fingerprints históricos.
- ❌ **Cero alertas abiertas en GitHub Security:** Secret scanning (`0` abiertas) y Dependabot alerts activado (`0` abiertas), pero **CodeQL tiene 4 alertas abiertas**:
  - `#3` (`js/request-forgery`, **critical**): `src/app/api/admin/documents/route.ts:110`
  - `#2` (`py/full-ssrf`, **critical**): `cerebro-py/services/url_security.py:110`
  - `#4` (`js/bad-tag-filter`, **high**): `src/lib/codeFormatter.ts:70`
  - `#1` (`py/stack-trace-exposure`, **medium**): `cerebro-py/main.py:159`
- ❌ **Branch Protection / Ruleset en `main`:** `main` no está protegida (`404 Branch not protected`, `rulesets: []`).
- ⚠️ **Actions y runtimes:** Actions fijadas por SHA, pero generan warnings de Node.js 20 en CI.
- ❌ **`SECURITY.md`:** No existe en la raíz del repositorio.
- ⚠️ **Lockfiles:** `package-lock.json` presente, pero [requirements.txt](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/requirements.txt) usa `>=` en lugar de versiones fijadas (`==`).

---

### Bloque 5. Verificación y Observabilidad Continua

- ⚠️ **Logs estructurados sin PII ni secretos:** `logger.ts` y `json_logger.py` cumplen en general, salvo la exposición de `str(e)` en respuestas HTTP de `cerebro-py/main.py` (CodeQL `#1`).
- ❌ **Test de humo de rol demo en CI:** No hay job/script que verifique periódicamente `is_admin: false` y `role: "student"` para `demo.alumno@alquimia.es`.
- ❌ **Alertas de anomalías:** Sin alertas configuradas para picos `401`/`403`/`429`/`5xx`.

---

## Plan de Acción Priorizado para Cerrar al 100%

1. **Inmediato (CodeQL + CI):**
   - Corregir las 4 alertas abiertas de CodeQL (`documents/route.ts:110`, `url_security.py:110`, `codeFormatter.ts:70` y `cerebro-py/main.py:159`).
   - Hacer `commit` + `push` del fix de `tsconfig.json` y los tests para dejar `deploy.yml` y `ci.yml` en verde.
2. **Anti *Denial of Wallet* (Bloque 2):**
   - Configurar Upstash Redis real en Vercel (`UPSTASH_REDIS_REST_URL`/`TOKEN`), añadir cuota diaria estricta para `demo.alumno@alquimia.es`, rate limit en `/api/storage/view`, validación de `Content-Type` (`415`) y *kill-switch*.
3. **AWS + GitHub (Bloques 3, 4 y 5):**
   - Añadir `reserved_concurrent_executions` en Lambda, alarma CloudWatch para DLQ/errores y `.dockerignore` en `cerebro-py/`.
   - Añadir `SECURITY.md`, fijar versiones `==` en `cerebro-py/requirements.txt`, activar Ruleset en `main` en GitHub y revisar los 4 buckets públicos de Supabase Storage.
