# Informe de Auditoría de Seguridad Crítica — Alquimia LMS

**Evaluador de referencia:** [checklist_de_auditor_a_de_seguridad_cr_tica_alquimia_lms.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/checklist-audit/checklist_de_auditor_a_de_seguridad_cr_tica_alquimia_lms.md)  
**Fecha de auditoría:** 2026-12-23 (actualización post-commits `bdde15b`..`3600b4e`)  
**Alcance:** Verificación estática del repositorio (`src/`, `cerebro-py/`, `supabase/`, `infra/`, `.github/workflows/`) y suite de tests local. *(Controles en vivo de Supabase/AWS/Vercel/GitHub requieren comprobación manual fuera del sandbox).*

---

## Verificaciones Automatizadas Ejecutadas

| Check | Resultado |
| :--- | :---: |
| `npx tsc --noEmit` | **OK** (`0` errores) |
| `npx vitest run` | **8/8 suites · 28/28 tests** |
| `PYTHONPATH=cerebro-py python -m pytest cerebro-py/tests -q` | **49 passed**, 1 warning (`sacremoses`) |
| `git grep user_metadata` (`src/`, `cerebro-py/`, `supabase/`) | **0 coincidencias** |
| `git grep SECURITY DEFINER` (`supabase/`) | **0 coincidencias** |
| `git grep SUPABASE_SERVICE_ROLE_KEY` (`src/components/`, `src/store/`, `src/hooks/`) | **0 coincidencias** |
| `git grep str(e)` (`cerebro-py/main.py`) | **0 coincidencias** |

---

## Resumen Ejecutivo por Bloque

| Bloque | Estado en Repo | Controles Cumplidos | Pendientes / Verificación en Vivo |
| :--- | :---: | :--- | :--- |
| **1. Identidad, Auth y Supabase RLS** | **Fuerte (verificar en vivo)** | `0` usos de `user_metadata` ni `SECURITY DEFINER`; migración [2026121701_rls_draft_isolation.sql](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/supabase/migrations/2026121701_rls_draft_isolation.sql) restringe `SELECT` a `estado = 'publicado'`; `SUPABASE_SERVICE_ROLE_KEY` ausente en código cliente | Ejecutar las 2 queries SQL en Supabase SQL Editor; revisar los 4 buckets públicos de Storage reportados el 2026-12-17; confirmar revocación de sesiones previas de `demo.alumno@alquimia.es` |
| **2. API Next.js y Defensa IA / LLM** | **Parcial (Fuerte)** | Auth-first (`401` + `no-store`), `Content-Type: application/json` (`415`), Zod `.strict()`, kill-switches (`PAUSE_CEREBRO_AI`, `DISABLE_DEMO_LOGIN`), cuota `demo_daily`, rate limit en `/api/storage/view`, SSRF mitigado en [url_security.py](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/services/url_security.py), `fetch(pdf_url)` eliminado en [documents/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/admin/documents/route.ts), filtro `<script>` eliminado en [codeFormatter.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/lib/domain/codeFormatter.ts) | `UPSTASH_REDIS_REST_URL`/`TOKEN` **no están en `.env.local`** (fallback en memoria por instancia); confirmar si están en Vercel; evitar devolver `details` con `error.message` en respuestas `503`/`500` de `cerebro/route.ts` y `storage/view/route.ts` |
| **3. AWS, Lambda, SQS y Terraform** | **Fuerte (verificar apply)** | `backend "s3"` con `use_lockfile = true` en [versions.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/versions.tf); `reserved_concurrent_executions = var.lambda_reserved_concurrency` (`-1`, con SQS `maximum_concurrency = 5`); alarmas CloudWatch `dlq_visible_messages` y `lambda_worker_errors` en [main.tf](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/infra/main.tf); [Dockerfile.lambda](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/Dockerfile.lambda) + `.dockerignore` limpios; SSM `SecureString` configurado | Confirmar `terraform apply` e imagen Docker actualizada en ECR; las alarmas CloudWatch aún no tienen `alarm_actions` (SNS) para notificar por correo/Slack |
| **4. Supply Chain y GitHub Público** | **Fuerte (verificar panel GH)** | [SECURITY.md](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/SECURITY.md) creado; [.gitleaksignore](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.gitleaksignore) con los 3 fingerprints históricos revocados; [requirements.txt](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/cerebro-py/requirements.txt) fijado con `==`; Actions fijadas por SHA en [ci.yml](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/.github/workflows/ci.yml) y `deploy.yml`; `npm audit --omit=dev --audit-level=high` y `pip-audit` integrados en CI | Verificar en GitHub Security que las alertas CodeQL (`#1`–`#4`), Dependabot y Secret scanning estén en `0` abiertas; activar Branch Protection / Ruleset en `main` |
| **5. Verificación y Observabilidad** | **Parcial** | `str(e)` eliminado en `cerebro-py/main.py`; `ais_guard` integrado en `AIS_MODE=shadow`; alarmas DLQ/Lambda declaradas en Terraform | Falta test de humo periódico del rol `demo.alumno@alquimia.es` (`is_admin: false`, `role: "student"`); faltan notificaciones SNS / alertas de picos `401`/`403`/`429`/`5xx` |

---

## Próximas Acciones Recomendadas

1. **Redis persistente en producción:** confirmar que `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` estén configurados en Vercel (no solo fallback en memoria).
2. **Hardening menor de respuestas de error:** quitar `details: message` en las respuestas `503`/`500` de [cerebro/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/cerebro/route.ts#L213-L221) y [view/route.ts](file:///c:/Users/balsa/.gemini/antigravity/scratch/lmsalquimia/src/app/api/storage/view/route.ts#L139-L147).
3. **Verificación externa (paneles cloud):**
   - **GitHub:** confirmar `0` alertas abiertas en CodeQL y activar Ruleset en `main`.
   - **Supabase:** ejecutar las 2 queries SQL de verificación y revisar los 4 buckets de Storage públicos.
   - **AWS:** confirmar `terraform apply` y añadir `alarm_actions` (SNS) a las alarmas de DLQ y errores de Lambda.
4. **Observabilidad continua:** añadir script/job de humo periódico para verificar el rol de `demo.alumno@alquimia.es`.
