# Informe de Evaluación de Seguridad AppSec, Cloud e IA — Alquimia LMS

**Evaluador de referencia:** [checklist_de_seguridad_appsec_cloud_e_ia_alquimia_lms.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/checklist-audit/checklist_de_seguridad_appsec_cloud_e_ia_alquimia_lms.md)  
**Fecha de evaluación:** 2026-12-17  
**Alcance:** Análisis estático profundo del código fuente, configuración IaC (Terraform), migraciones SQL/RLS y pipelines CI/CD en `lmsalquimia`.

---

## Resumen Ejecutivo

| Dominio del Checklist                                | Estado General | Hallazgos Críticos / Altos                                                                                                                                                    | Hallazgos Medios / Bajos                                                                                                                                      |
| :--------------------------------------------------- | :------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Identidad, Auth, Sesiones y RBAC**              | ❌ **Crítico** | `/api/admin/datasets` sin autenticación; `demo_teacher` con credenciales hardcoded; Open Redirect en `/auth/callback`                                                         | TTL cookie admin 7d; `ADMIN_JWT_SECRET` acepta 16 chars; sin rate limit en `/api/admin/auth/login`; `!==` y `n8n` residual en `/api/v1/integrations/supabase` |
| **2. Frontera Pública, XSS, CSRF y Endpoints**       |  ❌ **Alto**   | `rehype-raw` sin `rehype-sanitize` (solo elimina `on*`); Path Traversal en `/api/admin/datasets`; `/api/cerebro` sin auth obligatoria                                         | Spoofing `x-forwarded-for` en rate limit; errores detallados en `/api/storage/*` y `/api/jobs/[id]`                                                           |
| **3. Microservicio `cerebro-py`, LLM, RAG y Lambda** | ❌ **Crítico** | `main.py` sin auth M2M (`ALQUIMIA_BACKEND_API_KEY` sin uso); SSRF en `pdf_url` (`/api/pdf/structure*`); CORS abierto a cualquier puerto `localhost`                           | `httpx` sin desactivar redirecciones ni límite de tamaño PDF; filtro `ilike` con interpolación directa en `_fetch_supabase_context`                           |
| **4. Base de Datos y RLS (Supabase)**                |  ❌ **Alto**   | Política `SELECT` en `nutricionista.documentos` y `tarjetas` usa `USING (true)` (expone `borrador` vía API directa de Supabase); fallbacks de `SERVICE_ROLE_KEY` a `ANON_KEY` | URLs Supabase hardcoded como fallback en 4 route handlers                                                                                                     |
| **5. Almacenamiento S3, Subidas y Presigned URLs**   |  ❌ **Alto**   | IDOR horizontal en `/api/storage/view` (cualquier autenticado lee cualquier `.pdf` en prefijos); `/api/admin/upload` sin límite de tamaño ni magic bytes `%PDF-`              | Presigned URLs de 300s (aceptable, mejorable a 60–180s en lectura)                                                                                            |
| **6. Infraestructura AWS, Terraform e IAM**          |  ⚠️ **Medio**  | `SUPABASE_SERVICE_ROLE_KEY` en env vars de Lambda y `terraform.tfstate` local; `https://*.vercel.app` en CORS S3; ECR `MUTABLE`                                               | IAM de mínimo privilegio bien diseñado (sin `*` en `Action`/`Resource`)                                                                                       |
| **7. Cabeceras HTTP, Build y Observabilidad**        |  ❌ **Alto**   | `next.config.mjs` carece de cabeceras de seguridad (CSP, HSTS, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`) y `poweredByHeader: false`              | Sin `maxDuration` explícito en rutas LLM largas                                                                                                               |
| **8. CI/CD, Dependencias y Gobernanza**              |  ⚠️ **Medio**  | Actions fijadas por tag (`@v4`, `@v5`, `@v3`) en lugar de SHA; `npm audit` / `pip-audit` no ejecutables en entorno offline                                                    | `permissions: contents: read` aplicado; suite de tests y evals en `ci.yml`                                                                                    |

---

## Evaluación Detallada por Sección del Checklist

### 1. Identidad, Autenticación, Sesiones y Control de Acceso

#### 1.1 Autenticación Administrativa Fail-Closed ([adminAuth.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/auth/adminAuth.ts))

- ❌ **Entropía de `ADMIN_JWT_SECRET`:** La línea 8 exige `secret.length < 16`, por debajo del mínimo de **32 caracteres** requerido para HS256.
- ✅ **Fail-closed parcial en secret/admin:** `getJwtSecret()` lanza excepción si falta `ADMIN_JWT_SECRET`, y `validateAdminCredentials()` exige `configuredEmail` y `configuredPassword` no vacíos para rol `admin`.
- ❌ **Credenciales hardcoded en `demo_teacher`:** Líneas 75–76 mantienen fallbacks literales `'profesor.demo@alquimia.es'` y `'DemoProfesor2026!'` cuando `ENABLE_DEMO_MODE === 'true'`.
- ❌ **TTL de cookie JWT:** `signAdminToken` (línea 38) y [login/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/auth/login/route.ts#L39) fijan expiración en `7d` (`60 * 60 * 24 * 7`), muy superior al rango operativo recomendado de 8–12 horas. Sí configura `httpOnly: true`, `secure: process.env.NODE_ENV === 'production'`, `sameSite: 'lax'`.
- ✅ **Comparación en tiempo constante:** `safeCompare` (líneas 14–19) verifica longitud de `Buffer` y usa `timingSafeEqual`.

#### 1.2 RBAC y Protección de Rutas de Administración (`/api/admin/*`)

- ❌ **Brecha crítica en [datasets/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/datasets/route.ts):** El handler `GET` **no verifica** `alquimia_admin_session` ni sesión alguna, y [supabase/middleware.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/supabase/middleware.ts#L17) excluye explícitamente `/api/admin`. Cualquier usuario anónimo puede leer el endpoint.
- ⚠️ **RBAC de `demo_teacher`:** En [documents/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts#L45-L65), [tarjetas/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/tarjetas/route.ts#L48-L77), [upload/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/upload/route.ts#L16-L21) y [jobs/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/jobs/route.ts#L170-L190) sí se restringe a `demo-muestra` o se bloquea `upload`. Sin embargo, `datasets/route.ts` no tiene ningún control de rol.
- ❌ **Rate limiting y parseo JSON en [login/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/auth/login/route.ts):** No aplica rate limiting por IP frente a fuerza bruta y `await request.json()` no está aislado para devolver `400` ante JSON malformado (devolverá `500`).

#### 1.3 Flujo OAuth / PKCE de Estudiantes ([auth/callback/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/auth/callback/route.ts) y [middleware.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/middleware.ts))

- ❌ **Open Redirect en `auth/callback`:** Línea 9 toma `const next = searchParams.get('next') ?? '/dashboard'` y línea 15 redirige a `${origin}${next}` sin validar que `next` empiece por `/` y no por `//`, `\` o contenga esquema. Además, línea 4 declara `export const dynamic = 'force-static'`, lo cual es incoherente con un callback dinámico de OAuth con `request.url`.
- ✅ **Validación de token en servidor:** [supabase/middleware.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/supabase/middleware.ts#L45) utiliza `await supabase.auth.getUser()`.
- ❌ **Exclusiones en `middleware.ts`:** La exclusión de `/api/admin` deja desprotegido a `/api/admin/datasets` (confirmando el riesgo señalado en el checklist).

#### 1.4 Webhooks e Integraciones Externas (`/api/v1/integrations/*`)

- ✅ **`n8n/route.ts`:** Retirado correctamente con `410 Gone` ([n8n/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/v1/integrations/n8n/route.ts)).
- ❌ **`supabase/route.ts` ([supabase/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/v1/integrations/supabase/route.ts)):**
  - Línea 14 usa comparación directa `authHeader !== webhookSecret` (vulnerable a timing attacks) en lugar de `timingSafeEqual`.
  - Líneas 22–44 mantienen activo el reenvío a `N8N_PROCESAR_PDF_URL` (con URL hardcoded de fallback `https://cerebro.agencialquimia.com/webhook/cerebro-procesar-pdf`).

---

### 2. Frontera Pública, Validación de Entradas, XSS y CSRF

#### 2.1 Path Traversal en Datasets ([datasets/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/datasets/route.ts))

- ❌ **Sin validación ni normalización segura de ruta:** Líneas 8–11 y 27 toman `asignatura` y `unit` directamente de `searchParams` y construyen `path.join(process.cwd(), "data", "datasets", asignatura, unit)` sin regex Zod ni comprobación de `path.resolve()` contra `BASE_DIR + path.sep`. Permite **Path Traversal** en lectura de archivos JSON/JSONL.

#### 2.2 Control de Abuso y Rate Limiting en Proxy IA ([cerebro/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/cerebro/route.ts))

- ❌ **Consumo de cuota sin sesión obligatoria:** Aunque obtiene `user` de Supabase (líneas 30–32), permite continuar si `user` es `null`, usando `request.headers.get("x-forwarded-for") || "anonymous"` como `rateKey` (línea 34). Un atacante anónimo puede falsificar `x-forwarded-for` o compartir la clave `"anonymous"` para evadir límites o provocar DoS de cuota.
- ⚠️ **Fail-open en Redis ([rateLimiter.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/redis/rateLimiter.ts#L22-L24)):** Si Redis no está configurado o falla, `checkRateLimit` permite todas las peticiones (`allowed: true`).
- ✅ **Validación Zod y parseo JSON:** Líneas 15–26 aíslan `request.json().catch(() => null)` y validan con `parseCerebroRequest` devolviendo `400`.

#### 2.3 Prevención de XSS en Renderizado de Contenido

- ❌ **XSS potencial vía `rehype-raw` ([markdownPlugins.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/markdownPlugins.ts)):** `defaultRehypePlugins` usa `[rehypeRaw, rehypeSanitizeEventHandlers]`. Este plugin personalizado **solo elimina atributos `on*`**, pero **no bloquea** etiquetas peligrosas (`<script>`, `<iframe>`, `<object>`, `<embed>`, `<svg>`) ni esquemas `javascript:` en `href`/`src`. Se usa en `ChatSidebar.tsx`, `LessonCard.tsx` y `DocumentEditor.tsx`. No existe `rehype-sanitize` ni `DOMPurify` en `package.json`.
- ✅ **`CodeBlock.tsx` ([CodeBlock.tsx](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/components/lesson/components/CodeBlock.tsx#L25-L28)):** Escapa `&`, `<`, `>` antes de aplicar `dangerouslySetInnerHTML`.
- ✅ **`normalizeCardContent` ([codeFormatter.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/codeFormatter.ts)):** Envuelve `<script>` y `<style>` en bloques fenced markdown, aunque esto es un preprocesador de formato, no un sanitizador HTML completo.

#### 2.4 Protección de Endpoints Públicos y Mixtos

- ✅ **`/api/lesson/tarjetas` ([lesson/tarjetas/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/lesson/tarjetas/route.ts#L38)):** Filtra de forma incondicional `.eq("estado", "publicado")` antes de consultar `tarjetas`.
- ⚠️ **`/api/health` ([health/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/health/route.ts)):** No expone URLs ni credenciales directamente, aunque sí expone el estado individual de cada dependencia (`supabase`, `redis`, `qdrant`, `cerebro_py`) y `uptime_s` públicamente.
- ✅ **`/api/jobs` y `/api/jobs/[id]` ([jobs/[id]/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/jobs/[id]/route.ts#L56)):** Para estudiantes, consulta usando el cliente SSR con `.eq("user_id", user.id)` (reforzado por RLS). Para admins, usa `service_role`. En `POST /api/jobs`, los detalles de error interno se devuelven en `details: message` (línea 286), lo cual conviene hacer opaco en producción.

---

### 3. Microservicio Python (`cerebro-py`), LLM, RAG y Guardrails

#### 3.1 Autenticación M2M y CORS en FastAPI ([main.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/main.py))

- ❌ **Sin autenticación M2M:** Ningún endpoint (`/api/quiz/generate`, `/api/pdf/structure`, `/api/pdf/structure-4layers`, `/api/vector/index-document`, `/api/chat`, `/api/chat/stream`) valida `ALQUIMIA_BACKEND_API_KEY`.
- ❌ **CORS permisivo:** Líneas 19–33 configuran `allow_origin_regex=r"^http://(localhost|127\.0\.0\.1):\d+$"` con `allow_credentials=True`, `allow_methods=["*"]` y `allow_headers=["*"]` sin distinguir entorno de producción.

#### 3.2 Prevención de SSRF en Ingesta de PDFs ([main.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/main.py#L53-L96))

- ❌ **SSRF directo:** Tanto `/api/pdf/structure` como `/api/pdf/structure-4layers` aceptan cualquier `pdf_url` arbitraria y ejecutan `httpx.AsyncClient(timeout=60.0).get(pdf_url)` sin validar esquema (`https:`), lista blanca de dominios, IPs privadas/link-local (`169.254.169.254`, `127.0.0.1`, etc.) ni desactivar redirecciones.

#### 3.3 Seguridad de Prompt, RAG y Límites de Recursos

- ⚠️ **Prompt Injection ([guardrails.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/services/guardrails.py) y [chat_service.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/services/chat_service.py)):**
  - `guardrails.py` implementa detección por regex (`detect_prompt_injection`) y validación numérica bidireccional (`validate_bidirectional_numerical_integrity`), lo cual es una base sólida.
  - En `health_pdf_pipeline.py`, se aísla el texto fuente en `<documento_fuente>`, pero en `chat_service.py` (líneas 74–77) el `rag_context` y la `query` se concatenan en un mismo `prompt` sin delimitadores XML/estructurados estrictos, y `_fetch_supabase_context` (línea 29) interpola `kw` directamente en el parámetro `ilike.*{kw}*` de PostgREST.
- ❌ **Límites de PDF en Python:** No se valida `Content-Length` ni tamaño máximo de bytes descargados antes de cargar `res.content` en memoria y pasarlo a PyMuPDF.
- ❌ **`/api/vector/index-document`:** Aunque usa doble hash (`content_hash`, `embed_hash`), el endpoint está completamente abierto sin autenticación M2M.

#### 3.4 Worker AWS Lambda ([lambda_handler.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/lambda_handler.py))

- ✅ **Idempotencia:** Líneas 102–105 comprueban `existing.get("status") == "completed"` antes de procesar y actualizan estado incremental (`mark_processing`).
- ✅ **Logging estructurado ([json_logger.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/services/json_logger.py)):** Emite JSON estructurado con `correlation_id` sin volcar payloads completos por defecto.

---

### 4. Base de Datos y Seguridad a Nivel de Fila (Supabase / PostgreSQL)

#### 4.1 Eliminación de Fallbacks Inseguros de Clientes Supabase

- ❌ **URL hardcoded y fallback a `ANON_KEY`:** Observado en:
  - [documents/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts#L14-L15) (y líneas 41–42)
  - [tarjetas/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/tarjetas/route.ts#L6-L7)
  - [upload/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/upload/route.ts#L31-L32)
  - [lesson/tarjetas/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/lesson/tarjetas/route.ts#L17) (este último sí falla cerrado con `500` si falta `serviceRoleKey`, pero mantiene la URL hardcoded como fallback).
- ✅ **Aislamiento en cliente:** `SUPABASE_SERVICE_ROLE_KEY` no aparece importada en componentes `'use client'`.

#### 4.2 Auditoría de Políticas RLS ([2026112503_rls_policies.sql](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/supabase/migrations/2026112503_rls_policies.sql) y [2026112801_teacher_review_workflow.sql](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/supabase/migrations/2026112801_teacher_review_workflow.sql))

- ✅ **RLS habilitado en las 6 tablas:** `public.quiz_attempts`, `public.lms_notifications`, `public.async_jobs`, `nutricionista.documentos`, `nutricionista.tarjetas`, `nutricionista.pasos_completados`.
- ✅ **Aislamiento por `auth.uid() = user_id`:** Correcto en `quiz_attempts`, `lms_notifications`, `async_jobs` y `pasos_completados`. Sin políticas de escritura para `anon`/`authenticated` en `documentos` y `tarjetas`.
- ❌ **Brecha de lectura de borradores vía RLS:** La migración `2026112801_teacher_review_workflow.sql` añadió `estado IN ('borrador', 'publicado')` a `nutricionista.documentos`, pero **no actualizó** las políticas `documentos_select_authenticated` ni `tarjetas_select_authenticated`, que siguen teniendo `USING (true)` para `TO authenticated`. Cualquier estudiante autenticado puede leer documentos en `borrador` y sus tarjetas consultando PostgREST directamente con su JWT.

---

### 5. Almacenamiento S3, Subidas y Presigned URLs

#### 5.1 Validación de Subidas ([upload/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/upload/route.ts))

- ❌ **Sin límite de tamaño ni magic bytes:** Carga `await file.arrayBuffer()` completo en memoria sin comprobar `file.size <= MAX_PDF_BYTES` ni verificar la cabecera binaria `%PDF-`. Confía en `file.type || "application/pdf"` y sanitiza el nombre preservando la extensión original del cliente.

#### 5.2 Autorización en Descarga y Presigned URLs ([presign/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/storage/presign/route.ts) y [view/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/storage/view/route.ts))

- ❌ **IDOR horizontal en `/api/storage/view`:** Valida únicamente que exista sesión (admin o cualquier estudiante Supabase), que la clave no contenga `..` o `\`, que empiece por un prefijo permitido (`uploads/pdfs/`, `generated/certificates/`, `generated/reports/`) y termine en `.pdf`. **No comprueba en Supabase** si el estudiante es propietario del recurso (`user_id` en la ruta o permiso sobre el documento). Un estudiante autenticado puede leer reportes o certificados de otro usuario si conoce o enumera la `s3_key`.
- ✅ **Contratos en `/api/storage/presign` ([jobContracts.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/aws/jobContracts.ts)):** Valida `SafeFileNameSchema` con regex estricto, restringe subidas a `uploads/pdfs`, exige `sizeBytes <= 25 MB` y usa `PRESIGN_EXPIRES_SECONDS = 300`.

---

### 6. Infraestructura AWS, Terraform e IAM (`infra/`)

#### 6.1 Políticas IAM de Mínimo Privilegio ([iam.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/iam.tf))

- ✅ **Cero wildcards (`*`):** Tanto `lambda_worker` como `bff_nextjs` tienen permisos acotados a acciones concretas (`sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:SendMessage`, `s3:GetObject`, `s3:PutObject`) sobre los ARNs y prefijos exactos del proyecto.

#### 6.2 Endurecimiento de S3, SQS y ECR ([main.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/main.tf) y [variables.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/variables.tf))

- ❌ **CORS S3 con comodín amplio:** `var.allowed_origins` incluye `"https://*.vercel.app"`, permitiendo peticiones cross-origin desde cualquier app desplegada en Vercel.
- ✅ **S3 Public Access Block y Cifrado:** Las 4 banderas de bloqueo público están en `true`, cifrado `AES256` en S3 y `sqs_managed_sse_enabled = true` en SQS y DLQ.
- ❌ **ECR Mutable:** `image_tag_mutability = "MUTABLE"` (línea 95) y `lambda_uri` por defecto usa `:latest` (línea 7).
- ✅ **CloudWatch Logs:** Retención configurada a `14` días.

#### 6.3 Gestión de Secretos y Estado de Terraform

- ❌ **Estado local y secretos en texto plano:** Existe `infra/terraform.tfstate` y `infra/terraform.tfstate.backup` en el workspace local (sin backend remoto S3 + KMS configurado en `versions.tf`), y `aws_lambda_function.alquimia_worker` recibe `SUPABASE_SERVICE_ROLE_KEY` directamente en `environment.variables` en lugar de AWS Secrets Manager / SSM `SecureString`.
- ✅ **`.gitignore`:** Excluye `.env`, `.env*.local`, `*.tfstate`, `*.tfstate.*` y `*.tfvars`.

---

### 7. Cabeceras HTTP, Configuración de Build y Observabilidad

- ❌ **Endurecimiento de [next.config.mjs](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/next.config.mjs):**
  - No define `poweredByHeader: false`, `productionBrowserSourceMaps: false` ni `compiler.removeConsole`.
  - No define función `headers()` con `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` ni `Permissions-Policy`.
- ⚠️ **Timeouts (`maxDuration`):** No se observa `export const maxDuration` en `src/app/api/cerebro/route.ts` ni en `src/app/api/jobs/route.ts`.
- ✅ **Logs estructurados ([logger.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/logger.ts)):** Formato JSON con `correlation_id`, sin registro automático de cabeceras `Authorization` o cookies.

---

### 8. CI/CD, Dependencias y Gobernanza Pre-Despliegue

- ⏭️ **Auditoría de dependencias y secret scanning:**
  - `npm audit --omit=dev` falló por ausencia de red en el entorno sandbox (`ENOTFOUND registry.npmjs.org`).
  - `pip-audit` y `gitleaks` no se ejecutaron en este entorno offline. **Acción requerida:** ejecutarlos en local o en CI con conectividad.
- ⚠️ **Hardening de Pipelines ([ci.yml](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/workflows/ci.yml) y [deploy.yml](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/workflows/deploy.yml)):**
  - ✅ `permissions: contents: read` configurado en ambos workflows.
  - ✅ `ci.yml` ejecuta `tsc --noEmit`, Vitest, Next.js build, Pytest, evals deterministas/RAG, Playwright E2E y `terraform fmt -check` + `validate`.
  - ❌ Las GitHub Actions usan tags mutables (`actions/checkout@v4`, `actions/setup-node@v4`, `actions/setup-python@v5`, `hashicorp/setup-terraform@v3`) en lugar de SHA de commit fijados.
- ⏭️ **Separación de Entornos:** Requiere verificación manual en los paneles de Vercel, GitHub Secrets y AWS para confirmar claves distintas entre Production y Preview/Staging y `ENABLE_DEMO_MODE=false` en producción.

---

## Plan de Remediación Priorizado (Hoja de Ruta)

### Prioridad 0 — Crítico (Corregir de inmediato antes de cualquier exposición)

1. **Proteger `/api/admin/datasets`** con `verifyAdminToken` (bloqueando `demo_teacher` si no corresponde) y validación estricta Zod + `path.resolve()` contra `BASE_DIR + path.sep` (elimina lectura no autenticada + Path Traversal).
2. **Asegurar `cerebro-py/main.py`**: añadir dependencia global que valide `ALQUIMIA_BACKEND_API_KEY` con `hmac.compare_digest` (salvo `/health`), restringir CORS por variable de entorno y eliminar SSRF aceptando `s3_key` (o validando esquema `https:`, allowlist e IPs privadas).
3. **Corregir RLS en Supabase**: crear nueva migración que reemplace `USING (true)` en `nutricionista.documentos` por `USING (estado = 'publicado')` y en `nutricionista.tarjetas` por `EXISTS (SELECT 1 FROM nutricionista.documentos d WHERE d.id = documento_id AND d.estado = 'publicado')`.

### Prioridad 1 — Alto (Corregir en el ciclo actual)

4. **Corregir IDOR en `/api/storage/view`**: validar en Supabase que el `user_id` de la sesión coincide con el propietario de la `s3_key` (o es admin) antes de emitir el redirect `307`.
5. **Endurecer `/api/admin/upload`**: validar tamaño máximo (`MAX_PDF_BYTES`), cabecera binaria `%PDF-` y generar clave S3 con UUID del servidor.
6. **Mitigar XSS en Markdown**: instalar `rehype-sanitize` con esquema restrictivo tras `rehype-raw` en `src/lib/markdownPlugins.ts`.
7. **Corregir Open Redirect y OAuth Callback**: validar `next` en `src/app/auth/callback/route.ts` (solo rutas relativas `^\/[^\/\\]`) y eliminar `force-static`.
8. **Eliminar fallbacks inseguros**: quitar URLs Supabase hardcoded y fallbacks de `SERVICE_ROLE_KEY` a `ANON_KEY` en todos los Route Handlers; exigir sesión autenticada en `/api/cerebro` o proteger contra spoofing de `x-forwarded-for`.
9. **Endurecer `adminAuth.ts` y webhooks**: subir `ADMIN_JWT_SECRET` mínimo a 32 chars, bajar TTL a `8h`–`12h`, quitar credenciales hardcoded de `demo_teacher`, añadir rate limit en `/api/admin/auth/login`, usar `timingSafeEqual` en `/api/v1/integrations/supabase` y retirar el reenvío legacy a `n8n`.
10. **Añadir cabeceras HTTP y hardening en `next.config.mjs`**: CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `poweredByHeader: false` y `productionBrowserSourceMaps: false`.

### Prioridad 2 — Medio (Hardening Infra y CI/CD)

11. **Terraform / AWS**: cambiar ECR a `IMMUTABLE`, eliminar `https://*.vercel.app` de `allowed_origins`, migrar `terraform.tfstate` a backend S3 cifrado con bloqueo y mover `SUPABASE_SERVICE_ROLE_KEY` de Lambda a Secrets Manager / SSM `SecureString`.
12. **CI/CD y Auditoría de Supply Chain**: fijar acciones de GitHub por SHA de commit y ejecutar `npm audit --omit=dev`, `pip-audit` y `gitleaks` en entorno con conectividad.
