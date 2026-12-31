-- ==============================================================================
-- PR 5B+: Adjuntos descargables en tareas docentes (aislados por tenant_id/task_id)
-- Migración incremental e idempotente (sin cambios destructivos).
-- NOTA: NO aplicar automáticamente en remoto. Revisar antes de ejecutar.
-- ==============================================================================

ALTER TABLE nutricionista.tasks
    ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;
