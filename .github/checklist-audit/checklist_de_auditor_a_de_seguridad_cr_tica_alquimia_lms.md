# Checklist de Auditoría de Seguridad Crítica — Alquimia LMS

Checklist diseñado para la arquitectura de **Alquimia LMS** (Next.js + Supabase + AWS Lambda/SQS/S3/Terraform + repositorio público en GitHub), ordenado por impacto real frente a auditorías automatizadas y ataques avanzados.

---

## 1. Identidad, Auth y Supabase RLS (Impacto: Crítico)

_Objetivo: que ninguna sesión `authenticated` (incluida la cuenta demo pública) pueda escalar privilegios ni leer/modificar datos ajenos._

- [ ] **Invalidación de sesiones previas de la cuenta demo:** revocar todos los refresh tokens y sesiones activas de `demo.alumno@alquimia.es` emitidos antes del cambio de `app_metadata`.
- [ ] **Cero confianza en `user_metadata`:** verificar en SQL (`pg_policies`) y en código (`src/`, `cerebro-py/`) que ninguna política RLS ni validación de admin lea `user_metadata` (editable por el propio usuario). Usar solo `app_metadata` o verificación server-side.
- [ ] **Auditoría de `UPDATE`, `DELETE` e `INSERT` por tabla:** probar en vivo con el JWT de `demo.alumno@alquimia.es` que **todas** las tablas sensibles devuelven `403` o `0 rows` ante escritura/borrado (no solo `nutricionista.documentos`).
- [ ] **Auditoría de funciones `SECURITY DEFINER`:** listar todas las RPCs con `SECURITY DEFINER` y confirmar que tienen `SET search_path = public, pg_temp;` y validación explícita de `auth.uid()` y rol interno (o revocar `EXECUTE` a `anon`/`authenticated`).
- [ ] **Aislamiento de Storage en Supabase:** verificar políticas de buckets (si existen) para impedir listar, sobrescribir o borrar archivos de otros usuarios.
- [ ] **Aislamiento estricto en consultas de admin:** confirmar que el cliente con `SUPABASE_SERVICE_ROLE_KEY` jamás se instancia ni se filtra en componentes cliente ni en respuestas HTTP de error.

### Consultas SQL rápidas de verificación

```sql
-- 1. Políticas RLS que usen user_metadata (peligroso: el usuario puede editarlo)
SELECT schemaname, tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE COALESCE(qual, '') ILIKE '%user_metadata%'
   OR COALESCE(with_check, '') ILIKE '%user_metadata%';

-- 2. Funciones SECURITY DEFINER expuestas fuera de esquemas del sistema
SELECT n.nspname AS schema,
       p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS args
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.prosecdef = true
  AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'auth', 'storage', 'vault')
ORDER BY 1, 2;
```

---

## 2. API Next.js y Defensa de IA / LLM (Impacto: Crítico — Anti _Denial of Wallet_)

_Objetivo: que nadie pueda usar la cuenta demo para drenar tu saldo de tokens, saturar Lambda/SQS ni explotar el agente._

- [ ] **Rate limiting real (no solo en memoria):** limitar peticiones por `user_id` e IP en `/api/cerebro` y `/api/storage/view` (idealmente con Redis/Upstash o equivalente persistente) devolviendo `429 Too Many Requests`.
- [ ] **Cuota diaria para la cuenta demo:** tope estricto de llamadas/tokens diarios específicos para `demo.alumno@alquimia.es` y límite máximo de longitud del prompt (`max_length` en el esquema Zod).
- [ ] **Validación `.strict()` de entrada:** rechazar cualquier campo inesperado, tipo incorrecto o `Content-Type` distinto de `application/json` antes de invocar al modelo o encolar en SQS.
- [ ] **Guardrails contra _Prompt Injection_ y fuga de datos:**
  - Separar instrucciones de sistema del texto de usuario/documentos recuperados (tratar PDFs y RAG como datos no confiables).
  - Prohibir que el modelo ejecute acciones destructivas o devuelva variables de entorno/prompts de sistema.
  - Filtrar y sanear salidas antes de renderizarlas en el frontend (evitar XSS si el modelo devuelve Markdown/HTML).
- [ ] **Anti-SSRF y anti-_Path Traversal_:** confirmar en `/api/storage/view` que el bucket y el prefijo de ruta se construyen por _allowlist_ estricta en el servidor (nunca aceptando URLs completas o claves S3 arbitrarias con `../` o doble codificación).
- [ ] **Kill-switch de emergencia:** variable de entorno o flag en Supabase/SSM para desactivar en segundos el botón de acceso demo o pausar `/api/cerebro` sin redeployar.

---

## 3. AWS, Lambda, SQS y Terraform (Impacto: Alto)

_Objetivo: minimizar el radio de explosión si un contenedor o clave AWS llega a comprometerse._

- [ ] **Estado de Terraform remoto y cifrado:** migrar `terraform.tfstate` local a un `backend "s3"` con cifrado SSE, versionado y bloqueo de estado (DynamoDB o `use_lockfile = true` nativo en S3) y confirmar que no está en Git.
- [ ] **Revisión de IAM de `bff_nextjs`:** auditar `aws_iam_user_policy.bff_nextjs_policy` para confirmar que solo permite `sqs:SendMessage` sobre el ARN exacto de la cola y `s3:GetObject`/`PutObject` sobre el prefijo necesario (sin `*`).
- [ ] **Límite de concurrencia en Lambda:** definir `reserved_concurrent_executions` razonable en `alquimia-lms-dev-cerebro-worker` para evitar que un pico en SQS dispare miles de ejecuciones simultáneas y tu factura.
- [ ] **Alertas de presupuesto y DLQ:** configurar en AWS Budgets una alarma agresiva (ej. 5 €, 10 €, 20 €) y una alarma en CloudWatch si entran mensajes en `alquimia-lms-dev-async-jobs-dlq` o si suben los errores de Lambda.
- [ ] **Seguridad del contenedor `cerebro-py`:** confirmar que el `Dockerfile.lambda` no incluye `.env`, tests ni archivos innecesarios, y revisar periódicamente CVEs de la imagen base (`public.ecr.aws/lambda/python:3.12`) con ECR image scanning.
- [ ] **S3 CORS y bloqueo público:** verificar que `cors_configuration` en `alquimia-lms-dev-assets-*` solo autoriza tu dominio de producción (y localhost en dev, nunca `*` con credenciales) y que _Block Public Access_ está en `true` en los 4 flags.

---

## 4. Supply Chain y Repositorio Público en GitHub (Impacto: Alto)

_Objetivo: cerrar vectores de ataque a través del código abierto, dependencias y CI/CD._

- [ ] **Verificación de revocación de secretos históricos:** confirmar que los 3 hallazgos históricos de `gitleaks` fueron **rotados/revocados** en su proveedor (Supabase/AWS/LLM). Solo entonces añadir sus fingerprints a `.gitleaksignore`.
- [ ] **Cero alertas abiertas en GitHub Security:** revisar las tres pestañas (**Dependabot alerts**, **Code scanning / CodeQL**, **Secret scanning**) y dejarlas en `0` alertas abiertas críticas/altas.
- [ ] **Branch Protection / Ruleset en `main`:** bloquear pushes directos sin checks en verde, exigir que pasen `CI & Build`, `CI Quality Gate` y `CodeQL` antes de fusionar PRs.
- [ ] **Fijar Actions y actualizar runtimes:** mantener las GitHub Actions fijadas por SHA de commit y planificar la subida de `actions/checkout`, `setup-python` y `setup-node` para eliminar los warnings de Node.js 20.
- [ ] **Archivo `SECURITY.md`:** añadir en la raíz una política breve indicando el canal de reporte privado (_Private vulnerability reporting_), reforzando la postura del repo público.
- [ ] **Lockfiles consistentes:** mantener `package-lock.json` y dependencias Python fijadas con versiones exactas en `cerebro-py/requirements.txt` (idealmente con hashes).

---

## 5. Verificación y Observabilidad Continua (Impacto: Medio-Alto)

_Objetivo: enterarte en minutos si alguien está atacando o probando tu sistema._

- [ ] **Logs estructurados sin PII ni secretos:** revisar en CloudWatch Logs y logs de Next.js que nunca se impriman tokens JWT, cabeceras `Authorization`, contraseñas ni payloads completos con datos sensibles.
- [ ] **Test de humo de regresión de rol demo en CI (o script manual):** comprobar periódicamente que `demo.alumno@alquimia.es` mantiene `is_admin: false` y `role: "student"` en Supabase Auth.
- [ ] **Alertas de anomalías:** vigilar picos de `401`/`403`/`429` en la API y errores `5xx` en producción.

---

## Orden de Ejecución Recomendado

1. **Bloque 1 (SQL/RLS y sesión demo):** `user_metadata`, `SECURITY DEFINER`, `UPDATE`/`DELETE` y revocar sesiones activas previas.
2. **Bloque 2 (`/api/cerebro`):** _rate limiting_, cuota diaria demo, validación Zod `.strict()` y _kill-switch_.
3. **Bloque 3 (AWS/Terraform):** concurrencia reservada en Lambda, alarmas de DLQ/presupuesto y `backend "s3"`.
4. **Bloques 4 y 5 (GitHub y Observabilidad):** `SECURITY.md`, rulesets en `main`, `.gitleaksignore` y logs limpios.
