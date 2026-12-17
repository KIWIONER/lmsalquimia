# Checklist Completo de Seguridad AppSec, Cloud e IA — Alquimia LMS (`lmsalquimia`)

Estándar de auditoría estática, endurecimiento (*hardening*) y verificación operativa adaptado a la arquitectura real del repositorio: **Next.js (App Router) + Supabase (PostgreSQL/Auth/RLS) + Upstash Redis + `cerebro-py` (FastAPI/Lambda) + Qdrant + AWS (S3, SQS, ECR, Terraform)**.

---

## 1. Identidad, Autenticación, Sesiones y Control de Acceso

- [ ] **Autenticación Administrativa Fail-Closed (`src/lib/auth/adminAuth.ts`):**
  - Exigir entropía mínima de **32 caracteres** en `ADMIN_JWT_SECRET` (subir el límite actual de 16).
  - Fallar cerrado (`throw` / `503`) si faltan `ADMIN_JWT_SECRET`, `ADMIN_EMAIL` o `ADMIN_PASSWORD`; eliminar cualquier fallback silencioso.
  - Eliminar credenciales por defecto hardcoded para `demo_teacher`. Si `ENABLE_DEMO_MODE === 'true'`, exigir `DEMO_TEACHER_EMAIL` y `DEMO_TEACHER_PASSWORD` explícitas desde variables de entorno.
  - Reducir el TTL de la cookie JWT `alquimia_admin_session` de **7 días** a un rango operativo más corto (p. ej. **8–12 horas**) con `HttpOnly`, `Secure` en producción y `SameSite: 'lax'` o `'strict'`.
  - Mantener comparación en tiempo constante (`crypto.timingSafeEqual`) verificando que ambos `Buffer` tengan la misma longitud antes de comparar.
- [ ] **RBAC y Protección de Rutas de Administración (`/api/admin/*`):**
  - Confirmar verificación explícita de `alquimia_admin_session` al inicio de **todos** los handlers de `/api/admin/*`, especialmente **`src/app/api/admin/datasets/route.ts`** (actualmente omitido tanto en el handler como en `middleware.ts`).
  - Verificar que `demo_teacher` solo pueda operar sobre `demo-muestra` en `documents` y `tarjetas`, y tenga bloqueadas las acciones destructivas, `upload` y la lectura de `datasets` no autorizados.
  - Validar en `/api/admin/auth/login` rate limiting por IP contra fuerza bruta, parseo JSON aislado (`400`) y respuestas de error opacas sin filtrar nombres de variables internas.
- [ ] **Flujo OAuth / PKCE de Estudiantes (`src/app/auth/callback/route.ts` y `middleware.ts`):**
  - Validar el parámetro `next` para evitar **Open Redirect**: permitir solo rutas relativas internas que comiencen por `/` y **no** por `//`, `\`, ni incluyan esquema (`http:`, `javascript:`).
  - Confirmar que `middleware.ts` usa `supabase.auth.getUser()` (y no solo `getSession()`) para validar la firma del token en servidor.
  - Auditar explícitamente que las exclusiones de `middleware.ts` (`/admin`, `/api/admin`, `/api/v1/integrations`) tengan controles de autenticación equivalentes y obligatorios dentro de cada Route Handler.
- [ ] **Webhooks e Integraciones Externas (`/api/v1/integrations/*`):**
  - En `src/app/api/v1/integrations/supabase/route.ts`, sustituir la comparación directa `!==` por `crypto.timingSafeEqual` al validar `SUPABASE_WEBHOOK_SECRET`.
  - Confirmar si `N8N_PROCESAR_PDF_URL` sigue en uso; si está obsoleto (como `/api/v1/integrations/n8n`), retirar la ruta con `410 Gone` y eliminar la variable.

---

## 2. Frontera Pública, Validación de Entradas, XSS y CSRF

- [ ] **Path Traversal en Datasets (`src/app/api/admin/datasets/route.ts`):**
  - Validar `asignatura` y `unit` con Zod usando regex estricto (p. ej. `^[a-zA-Z0-9_-]+$`) o lista blanca explícita.
  - Resolver la ruta con `path.resolve()` y comprobar que empiece exactamente por `path.resolve(BASE_DIR) + path.sep` antes de acceder al disco.
- [ ] **Control de Abuso y Rate Limiting en Proxy IA (`src/app/api/cerebro/route.ts`):**
  - Evaluar exigir sesión autenticada de Supabase o cookie firmada `HttpOnly` antes de permitir consumo de cuota en Gemini/OpenAI.
  - Mitigar spoofing de `x-forwarded-for`: priorizar la IP confiable inyectada por el proxy/plataforma de borde y usar límites por `user.id` siempre que exista sesión.
  - Verificar validación Zod estricta en el payload entrante y parseo JSON aislado (`400 Bad Request`).
- [ ] **Prevención de XSS en Renderizado de Contenido:**
  - En componentes que usan `react-markdown` + `rehype-raw`, añadir `rehype-sanitize` (con esquema restrictivo) inmediatamente después de `rehype-raw`, o eliminar `rehype-raw` si no es imprescindible.
  - Sanitizar con DOMPurify (o equivalente) el HTML generado o editado con TipTap antes de renderizarlo en `/leccion/[...path]` o `/admin`.
  - Confirmar que cualquier uso de `dangerouslySetInnerHTML` o `<script type="application/ld+json">` escape `<` como `\\u003c`.
- [ ] **Protección de Endpoints Públicos y Mixtos:**
  - En `src/app/api/lesson/tarjetas/route.ts`, confirmar que la consulta con `service_role` aplica de forma incondicional `.eq('estado', 'publicado')` y no permite filtrar borradores por query params.
  - En `src/app/api/health/route.ts`, limitar el detalle expuesto públicamente (evitar filtrar URLs internas, versiones exactas, stack traces o credenciales en caso de fallo de Supabase/Redis/Qdrant/`cerebro-py`).
  - En `src/app/api/jobs` y `src/app/api/jobs/[id]`, verificar que un estudiante solo pueda consultar y crear jobs asociados a su propio `user_id` (sin IDOR por enumeración de `id`).

---

## 3. Microservicio Python (`cerebro-py`), LLM, RAG y Guardrails

- [ ] **Autenticación M2M y CORS en FastAPI (`cerebro-py/main.py`):**
  - Implementar dependencia global de autenticación que valide `ALQUIMIA_BACKEND_API_KEY` mediante `hmac.compare_digest` en todas las rutas salvo `/health`.
  - Eliminar el regex abierto de CORS (`localhost`/`127.0.0.1` en cualquier puerto con `allow_credentials=True`) fuera de desarrollo local explícito; usar lista blanca de orígenes por variable de entorno.
  - Verificar que `cerebro-py` no esté expuesto públicamente sin TLS y capa de autenticación en el entorno de producción.
- [ ] **Prevención de SSRF en Ingesta de PDFs:**
  - En `/api/pdf/structure` y `/api/pdf/structure-4layers`, priorizar recibir solo `s3_key` (descargando desde el bucket autorizado vía SDK/IAM) en lugar de URLs externas arbitrarias.
  - Si se admiten URLs (`pdf_url`), validar esquema `https:`, lista blanca de dominios, resolución DNS bloqueando rangos privados/loopback/link-local (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`), y desactivar redirecciones automáticas no revalidadas.
- [ ] **Seguridad de Prompt, RAG y Límites de Recursos:**
  - Confirmar que el contenido extraído de PDFs y los mensajes de usuario se separan claramente de las instrucciones de sistema (mitigación de *Prompt Injection* directa e indirecta).
  - Aplicar límites de tamaño máximo de PDF, número de páginas y timeout por petición en PyMuPDF y `httpx.AsyncClient` para evitar DoS por consumo de memoria/CPU.
  - Revisar `guardrails.py` para garantizar validación determinista de unidades y valores numéricos antes de persistir o devolver respuestas generadas por LLM.
  - En `/api/vector/index-document`, verificar que el reindexado en Qdrant sea idempotente y esté restringido a invocaciones autenticadas del BFF o worker.
- [ ] **Worker AWS Lambda (`cerebro-py/lambda_handler.py`):**
  - Confirmar manejo seguro de idempotencia por `job_id` en `async_jobs` para evitar reprocesamiento duplicado o condiciones de carrera.
  - Evitar registrar payloads completos, claves o contenido sensible de documentos en CloudWatch Logs (`json_logger.py`).

---

## 4. Base de Datos y Seguridad a Nivel de Fila (Supabase / PostgreSQL)

- [ ] **Eliminación de Fallbacks Inseguros de Clientes Supabase:**
  - Eliminar la URL de Supabase hardcoded en los Route Handlers (`/api/admin/documents`, `/api/admin/tarjetas`, `/api/admin/upload`, `/api/lesson/tarjetas`).
  - Eliminar cualquier fallback de `SUPABASE_SERVICE_ROLE_KEY` hacia `NEXT_PUBLIC_SUPABASE_ANON_KEY`; si falta la clave de servidor, fallar cerrado.
  - Confirmar que `SUPABASE_SERVICE_ROLE_KEY` nunca se importa en componentes cliente (`'use client'`) ni se expone en variables `NEXT_PUBLIC_*`.
- [ ] **Auditoría de Políticas RLS (`supabase/migrations/` y `RLS_MATRIX.md`):**
  - Verificar que RLS esté habilitado (`ENABLE ROW LEVEL SECURITY`) en **todas** las tablas de `public` y `nutricionista`.
  - Confirmar aislamiento estricto por `auth.uid() = user_id` en `quiz_attempts`, `lms_notifications`, `async_jobs` y `nutricionista.pasos_completados`.
  - Confirmar que `nutricionista.documentos` y `nutricionista.tarjetas` no permiten `INSERT`/`UPDATE`/`DELETE` a los roles `anon` ni `authenticated`.
  - Revisar las migraciones recientes (`2026112801_teacher_review_workflow.sql`) para asegurar que los nuevos estados/campos no abran brechas de lectura de borradores a estudiantes.

---

## 5. Almacenamiento S3, Subidas y Presigned URLs

- [ ] **Validación de Subidas (`src/app/api/admin/upload/route.ts`):**
  - Validar límite máximo de tamaño en bytes antes de cargar el archivo en memoria o enviarlo a S3.
  - Validar tanto `Content-Type` como cabecera binaria (*magic bytes* `%PDF-`) y extensión `.pdf`.
  - Generar nombres de clave S3 controlados por servidor (UUID/slug sanitizado) evitando nombres de archivo enviados directamente por el usuario.
- [ ] **Autorización en Descarga y Presigned URLs (`/api/storage/presign` y `/api/storage/view`):**
  - En `/api/storage/view`, comprobar en Supabase que el usuario autenticado tiene permiso sobre el documento o `user_id` asociado a esa `s3_key` (no solo que la ruta esté dentro de un prefijo permitido y termine en `.pdf`), evitando **IDOR** horizontal.
  - Usar expiraciones cortas en las Presigned URLs de `PutObject` y `GetObject` (p. ej. 60–300 segundos para lectura/subida).
  - Rechazar secuencias `..`, barras invertidas `\` o dobles barras en la validación de `s3_key`.

---

## 6. Infraestructura AWS, Terraform e IAM (`infra/`)

- [ ] **Políticas IAM de Mínimo Privilegio (`infra/iam.tf`):**
  - Revisar que `lambda_worker` y `bff_nextjs` solo tengan los permisos mínimos sobre ARNs específicos del bucket `alquimia_assets` y la cola SQS (sin `Action: "*"` ni `Resource: "*"` innecesarios).
  - Verificar que las credenciales IAM usadas por el BFF en producción sean rotables y no tengan permisos de administración sobre AWS.
- [ ] **Endurecimiento de S3, SQS y ECR (`infra/main.tf`):**
  - Restringir `var.allowed_origins` en el CORS de S3 eliminando el comodín amplio `https://*.vercel.app` y declarando únicamente los dominios exactos de producción y staging/preview.
  - Mantener `Public Access Block` activado en las 4 banderas y cifrado en reposo (AES256/KMS) tanto en S3 como en SQS/DLQ.
  - Cambiar `image_tag_mutability` en ECR de `"MUTABLE"` a `"IMMUTABLE"` y desplegar la Lambda fijando tag de commit o digest SHA256.
  - Configurar política de retención definida en CloudWatch Logs para evitar acumulación indefinida de logs y costes.
- [ ] **Gestión de Secretos y Estado de Terraform:**
  - Migrar `infra/terraform.tfstate` local a un backend remoto cifrado en S3 con bloqueo de estado (y cifrado KMS).
  - Mover `SUPABASE_SERVICE_ROLE_KEY` y demás secretos de la configuración de entorno de Lambda en texto plano hacia **AWS Secrets Manager** o **SSM Parameter Store (`SecureString`)**.
  - Confirmar que `.gitignore` excluye `*.tfstate*`, `.env*` (salvo `.env.example`) y cualquier archivo de credenciales locales.

---

## 7. Cabeceras HTTP, Configuración de Build y Observabilidad

- [ ] **Endurecimiento de Next.js (`next.config.mjs`):**
  - `productionBrowserSourceMaps: false` y `poweredByHeader: false`.
  - `compiler.removeConsole` configurado para omitir `console.log` en producción preservando `console.error` y `console.warn`.
  - Cabeceras de seguridad activas en todas las rutas:
    - `Content-Security-Policy` (sin `'unsafe-eval'` en producción; restringir `connect-src`, `frame-src`, `img-src`, `base-uri 'self'` y `form-action 'self'`).
    - `Strict-Transport-Security` (`max-age=63072000; includeSubDomains; preload`) en producción.
    - `X-Frame-Options: DENY` (o `frame-ancestors 'none'` en CSP).
    - `X-Content-Type-Options: nosniff`.
    - `Referrer-Policy: strict-origin-when-cross-origin`.
    - `Permissions-Policy` restrictiva (cámara, micrófono, geolocalización desactivados salvo uso explícito).
- [ ] **Telemetría y Logs Estructurados:**
  - Confirmar que ni `src/lib/` logger ni `cerebro-py/services/json_logger.py` ni Langfuse registran contraseñas, tokens JWT, cookies, API keys ni PII innecesaria.
  - Verificar que las rutas con llamadas largas a LLM/Qdrant declaran `export const maxDuration` acorde al plan de hosting en Vercel/servidor.

---

## 8. CI/CD, Dependencias y Gobernanza Pre-Despliegue

- [ ] **Auditoría de Dependencias y Análisis Estático:**
  - Node.js: ejecutar `npm audit --omit=dev` y revisar alertas críticas/altas.
  - Python: ejecutar `pip-audit` (o equivalente) sobre `cerebro-py/requirements.txt`.
  - Secret scanning en historial de Git (p. ej. `gitleaks`) para confirmar que no se subieron `.env.local`, `tfstate` ni claves API en commits previos.
- [ ] **Hardening de Pipelines (`.github/workflows/ci.yml` y `deploy.yml`):**
  - Aplicar `permissions:` de mínimo privilegio en los workflows de GitHub Actions (`contents: read` por defecto).
  - Usar GitHub Actions fijadas por SHA de commit en lugar de tags mutables en pasos críticos de despliegue.
  - Mantener en verde en cada PR: `tsc --noEmit`, Vitest, Next.js build, Pytest, evals deterministas/RAG, Playwright E2E y `terraform fmt -check` + `terraform validate`.
- [ ] **Separación de Entornos y Variables en Producción:**
  - Confirmar claves independientes y distintas entre **Production** y **Preview/Staging** para:
    - `ADMIN_JWT_SECRET` ($\ge 32$ caracteres)
    - `ADMIN_ACCESS_TOKEN` / `ADMIN_PASSWORD`
    - `ALQUIMIA_BACKEND_API_KEY`
    - `SUPABASE_SERVICE_ROLE_KEY`
    - `SUPABASE_WEBHOOK_SECRET`
  - Verificar que `ENABLE_DEMO_MODE` no esté activado en producción salvo necesidad comercial controlada y con credenciales dedicadas.