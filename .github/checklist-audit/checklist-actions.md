Antigravity, vamos a ejecutar la remediación completa de seguridad en `lmsalquimia` en 3 sprints estrictos, basados en la auditoría estática y el escaneo en terminal (ya tenemos `npm audit --omit=dev` en 0 vulnerabilidades, `pip-audit` limpio, Vitest 11/11, Pytest 45/45 con `PYTHONPATH=cerebro-py`, y `terraform fmt/validate` en verde).

Reglas obligatorias para toda la ejecución:

- No rompas contratos públicos existentes ni los tests actuales; actualiza los tests que dependan de comportamientos inseguros eliminados.
- Implementa cambios mínimos, claros y fail-closed.
- Al terminar cada sprint, ejecuta: `npx tsc --noEmit`, `npx vitest run` y `PYTHONPATH=cerebro-py python -m pytest cerebro-py/tests`.
- No hagas commits ni despliegues automáticos; muéstrame el resumen de archivos modificados y el resultado de las pruebas al cerrar cada sprint.

---

### SPRINT 1 — P0 (Críticos: ejecutar primero y verificar)

1. **`src/app/api/admin/datasets/route.ts` (Sin auth + Path Traversal):**
   - Exigir validación de `alquimia_admin_session` al inicio del handler `GET` (devolver `401` si falta o es inválida; bloquear `demo_teacher` con `403`).
   - Validar `asignatura` y `unit` con Zod usando regex estricto (`^[a-zA-Z0-9_-]+$`).
   - Resolver ruta con `path.resolve(BASE_DIR, asignatura, unit)` y verificar que empiece exactamente por `path.resolve(BASE_DIR) + path.sep` antes de leer del disco (devolver `400` si no cumple).

2. **`cerebro-py/main.py` (Sin auth M2M + CORS abierto + SSRF + DoS PDF):**
   - Añadir una dependencia global de FastAPI que exija `X-API-Key` o `Authorization: Bearer` validado con `hmac.compare_digest` contra `ALQUIMIA_BACKEND_API_KEY` en todos los endpoints excepto `/health` (fail-closed si la variable no está configurada fuera de modo test).
   - Actualizar los proxies en Next.js (`src/app/api/cerebro/route.ts`, `src/app/api/admin/documents/route.ts`, etc.) para enviar siempre ese header desde `process.env.ALQUIMIA_BACKEND_API_KEY`.
   - Reemplazar el `allow_origin_regex` de CORS por una lista explícita leída desde variable de entorno (`ALLOWED_ORIGINS`), sin regex abierta a cualquier puerto `localhost` en producción.
   - Mitigar SSRF en `/api/pdf/structure` y `/api/pdf/structure-4layers`: priorizar `s3_key` si aplica; cuando se reciba `pdf_url`, validar esquema `https:`, lista blanca de dominios permitidos, resolver DNS bloqueando IPs privadas/loopback/link-local (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.169.254`), desactivar redirecciones automáticas (`follow_redirects=False`) y verificar límite máximo de tamaño (`MAX_PDF_BYTES`) antes de cargar `res.content` en PyMuPDF.
   - En `cerebro-py/services/chat_service.py`: escapar caracteres especiales de PostgREST (`%`, `*`, `,`, `(`, `)`) antes de interpolar `kw` en `ilike.*{kw}*` en `_fetch_supabase_context`, y delimitar explícitamente `<contexto_rag>` y `<pregunta_usuario>` en el prompt.

3. **Nueva migración RLS en `supabase/migrations/` (Fuga de borradores):**
   - Crear una nueva migración SQL versionada que reemplace las políticas `SELECT` con `USING (true)` en `nutricionista.documentos` y `nutricionista.tarjetas` para que el rol `authenticated` solo pueda leer registros con `estado = 'publicado'` (y en `tarjetas`, validar mediante `EXISTS (SELECT 1 FROM nutricionista.documentos d WHERE d.id = documento_id AND d.estado = 'publicado')`).

---

### SPRINT 2 — P1 (Altos: Frontera Web, XSS, S3, Auth y Cabeceras)

4. **`src/app/api/storage/view/route.ts` (IDOR horizontal):**
   - Además de validar sesión, prefijo y extensión `.pdf`, comprobar en Supabase que el usuario autenticado es propietario del recurso (`user_id` en la ruta o permiso en tabla correspondiente) o tiene sesión `admin` antes de emitir el redirect `307`.

5. **`src/app/api/admin/upload/route.ts` (Validación de subida PDF):**
   - Validar tamaño máximo en bytes (`MAX_PDF_BYTES`, p. ej. 25 MB) antes de procesar el buffer.
   - Validar cabecera binaria (_magic bytes_ `%PDF-`) además de extensión y `Content-Type`.
   - Generar la clave S3 en servidor con UUID/slug sanitizado (no confiar en el nombre del cliente).

6. **`src/lib/markdownPlugins.ts` (XSS con `rehype-raw`):**
   - Instalar `rehype-sanitize` y añadirlo con esquema restrictivo inmediatamente después de `rehypeRaw` en `defaultRehypePlugins` (bloqueando `<script>`, `<iframe>`, `<object>`, `<embed>`, `<svg>` y esquemas `javascript:`).

7. **`src/app/auth/callback/route.ts` (Open Redirect + `force-static`):**
   - Eliminar `export const dynamic = 'force-static';`.
   - Validar que el query param `next` sea exclusivamente una ruta relativa interna (`/^\/[^\/\\]/`), cayendo a `'/dashboard'` en cualquier otro caso.

8. **`src/lib/auth/adminAuth.ts`, `src/app/api/admin/auth/login/route.ts`, UI Demo y Tests:**
   - Subir el mínimo de `ADMIN_JWT_SECRET` de 16 a **32 caracteres**.
   - Reducir el TTL del JWT y cookie `alquimia_admin_session` de `7d` a `8h`.
   - Eliminar los fallbacks hardcoded `'profesor.demo@alquimia.es'` y `'DemoProfesor2026!'` en `src/lib/auth/adminAuth.ts`, `src/app/page.tsx` (líneas 368 y 372) y `src/components/admin/LoginForm.tsx` (líneas 126, 127, 140 y 141). Si `ENABLE_DEMO_MODE === 'true'`, exigir `DEMO_TEACHER_EMAIL` y `DEMO_TEACHER_PASSWORD` explícitas.
   - Actualizar `src/__tests__/adminAuth.test.ts` (líneas 20, 25 y 30) para inyectar `DEMO_TEACHER_EMAIL` / `DEMO_TEACHER_PASSWORD` vía `process.env` en el test.
   - En `src/app/api/admin/auth/login/route.ts`: aislar `request.json()` devolviendo `400` ante JSON inválido y añadir rate limiting por IP (usando la IP confiable de la plataforma o `x-forwarded-for` solo tomando el primer valor sanitizado).

9. **Eliminación de fallbacks inseguros de Supabase y webhook legacy:**
   - En `src/app/api/admin/documents/route.ts` (líneas 15 y 42), `src/app/api/admin/tarjetas/route.ts` (línea 7) y `src/app/api/admin/upload/route.ts` (línea 32): eliminar el fallback a `NEXT_PUBLIC_SUPABASE_ANON_KEY` y fallar cerrado (`500`) si falta `SUPABASE_SERVICE_ROLE_KEY`. Eliminar URLs de Supabase hardcoded.
   - En `src/app/api/v1/integrations/supabase/route.ts`: sustituir `authHeader !== webhookSecret` (línea 14) por `crypto.timingSafeEqual` con validación de longitud, y retirar o proteger la URL legacy hardcoded de `n8n` (línea 24).
   - Revisar `src/store/chatStore.ts` (línea 277) y eliminar/migrar el fallback hardcoded `'https://cerebro.agencialquimia.com/webhook/cerebro-nutricionista'`.

10. **`src/app/api/cerebro/route.ts` y `src/lib/redis/rateLimiter.ts`:**
    - Exigir sesión autenticada (Supabase o cookie de sesión firmada `HttpOnly`) antes de consumir cuota de LLM, o documentar claramente y aplicar un límite estricto fail-closed en memoria si Redis no responde en producción.
    - Declarar `export const maxDuration = 30;` (o acorde al plan) en las rutas largas de LLM/jobs.

11. **`next.config.mjs` (Cabeceras HTTP y hardening):**
    - Añadir `poweredByHeader: false`, `productionBrowserSourceMaps: false` y `compiler: { removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false }`.
    - Configurar `headers()` globales con: `Content-Security-Policy` (sin `'unsafe-eval'` en producción), `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` y `Permissions-Policy`.

---

### SPRINT 3 — P2 (Infraestructura AWS, CI/CD e Higiene de Git)

12. **Terraform (`infra/main.tf` y `infra/variables.tf`):**
    - Cambiar `image_tag_mutability = "MUTABLE"` a `"IMMUTABLE"` en ECR y evitar `:latest` como tag por defecto.
    - Quitar `"https://*.vercel.app"` de `allowed_origins` en CORS de S3, dejando dominios exactos.
    - Documentar y dejar preparada la configuración para migrar `terraform.tfstate` a backend remoto S3 cifrado con bloqueo, y mover `SUPABASE_SERVICE_ROLE_KEY` de Lambda a AWS Secrets Manager o SSM Parameter Store (`SecureString`).

13. **CI/CD e Higiene (`gitleaks`):**
    - En `.github/workflows/deploy.yml`: sustituir la `SUPABASE_ANON_KEY` hardcoded por `${{ secrets.NEXT_PUBLIC_SUPABASE_ANON_KEY }}`.
    - En `.github/workflows/ci.yml` y `deploy.yml`: fijar las GitHub Actions por SHA de commit en lugar de tags mutables (`@v4`, `@v5`, `@v3`).
    - Revisar si `scratch/recovery_ud10.cjs` contiene una `anon_key` o una `service_role` (si ya no se necesita, eliminarlo).
    - Añadir `.gitleaksignore` solo para el falso positivo de `.env.example` (cambiando también el texto placeholder si hace falta) y añadir `npm audit --omit=dev` y `pip-audit` a CI.

Empieza ejecutando **solo el Sprint 1**. Cuando termines y pasen los tests, te confirmo para pasar al Sprint 2.
