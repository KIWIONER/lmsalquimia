# Especificación PR 5 — Planificación, Kanban, Calendario y Seguimiento Docente

**Estado:** Aprobada (solo documentación — sin implementación de código en PR 4).  
**Objetivo:** Sustituir las vistas mock (`/calendario`, `/planificacion`, `/historial`, `/admin/calendario`) y añadir seguimiento docente básico manteniendo aislamiento por `tenant_id` y RLS.

---

## 1. Minicuestionario por tarjeta (bloqueo blando)
- Cada tarjeta de una unidad puede asociar **1–3 preguntas** breves de autoevaluación.
- **Bloqueo blando:** el alumno puede avanzar en cuanto **responde todas** las preguntas, aunque falle alguna.
- Al responder se muestra explicación inmediata y opción de **reintento**.
- Flag configurable por unidad/tenant: `require_quiz_to_advance` (por defecto `true` en unidades evaluables, `false` en lectura libre).
- Registro mínimo en `nutricionista.pasos_completados` (`user_id`, `unidad`, `paso_id`, `completed_at`, sin guardar respuestas en texto libre ni PII extra).

## 2. Vista docente (`/admin/alumnos`)
- Panel exclusivo para `teacher` / `admin` aprobado, estrictamente filtrado por `tenant_id` (sin acceso cross-tenant).
- El docente visualiza **solo estado agregado**:
  - Unidades/cuestionarios completados (`X/Y completadas`).
  - Fecha/hora de última actividad.
  - Estado de las tareas asignadas (`pending`, `submitted`, `needs_revision`, `graded`).
- Sin exposición de conversaciones privadas del alumno con el asistente.

## 3. Kanban de estudio (`tasks` / `task_submissions`)
- Soporta dos orígenes:
  - Tareas propias creadas por el alumno.
  - Tareas asignadas por el docente al grupo/alumno.
- Flujo de estados:
  - `pending` → `submitted` → `graded` (o `needs_revision` → `submitted`).
- **Calificación configurable por tarea:**
  - `numeric_10`: nota numérica de `1` a `10`.
  - `pass_fail`: `Aprobado` / `Suspenso`.
- Tarjeta de **comentarios/feedback** del docente visible para el alumno en `graded` y `needs_revision`.

## 4. Calendario unificado (`calendar_events`)
- Única fuente de verdad para:
  - Exámenes.
  - Entregas.
  - Tareas con fecha límite (sincronizadas desde `tasks`).
- Exportación y suscripción real en formato **`.ics` (RFC 5545)**:
  - `UID` estable por evento.
  - `SEQUENCE` incremental en actualizaciones.
  - `METHOD:CANCEL` al eliminar/cancelar un evento.

## 5. Alertas al correo personal (`notification_email`)
- Pensado para centros/academias donde el `email` de acceso es institucional.
- **Doble opt-in simple** al configurar o cambiar `notification_email` (enlace de verificación con token de un solo uso).
- Si no hay `notification_email` verificado, **fallback automático** al correo institucional de la cuenta.
- Las plantillas de correo no incluyen datos sensibles ni respuestas académicas privadas, solo resumen del evento/tarea y enlace al portal.

---

## Criterios de aceptación para PR 5
- Migraciones SQL idempotentes con RLS habilitado (`auth.uid()` y `tenant_id`).
- Cero botones muertos en `/calendario`, `/planificacion`, `/admin/calendario` y `/admin/alumnos`.
- Tests de integración de aislamiento horizontal (alumno A no ve tareas/eventos de alumno B) y vertical (docente solo ve su `tenant_id`).
- Feed `.ics` validado con `UID`, `SEQUENCE` y `METHOD:CANCEL`.
