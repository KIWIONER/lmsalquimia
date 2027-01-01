-- ==============================================================================
-- PR 5B: Kanban de estudio, Calendario unificado (.ics) y notification_email
-- Migración incremental e idempotente (sin cambios destructivos).
-- NOTA: NO aplicar automáticamente en remoto. Revisar antes de ejecutar.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Tabla nutricionista.tasks (tareas propias del alumno o asignadas por docente)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS nutricionista.tasks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL,
    created_by UUID NOT NULL,
    assigned_to UUID NULL,
    subject_slug TEXT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('student', 'teacher')),
    title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
    description TEXT NULL,
    due_at TIMESTAMPTZ NULL,
    grading_mode TEXT NULL CHECK (
        grading_mode IS NULL OR grading_mode IN ('numeric_10', 'pass_fail')
    ),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'in_progress', 'submitted', 'graded', 'needs_revision')
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT tasks_teacher_grading_mode_ck CHECK (
        (origin = 'student' AND grading_mode IS NULL) OR (origin = 'teacher')
    )
);

CREATE INDEX IF NOT EXISTS idx_tasks_tenant_status
    ON nutricionista.tasks (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_assigned_to
    ON nutricionista.tasks (tenant_id, assigned_to);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_created_by
    ON nutricionista.tasks (tenant_id, created_by);

-- ------------------------------------------------------------------------------
-- 2. Tabla nutricionista.task_submissions (entregas y corrección docente)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS nutricionista.task_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id UUID NOT NULL REFERENCES nutricionista.tasks(id) ON DELETE CASCADE,
    student_id UUID NOT NULL,
    tenant_id TEXT NOT NULL,
    submission_text TEXT NULL,
    submission_url TEXT NULL,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    grade_numeric INTEGER NULL CHECK (
        grade_numeric IS NULL OR (grade_numeric >= 1 AND grade_numeric <= 10)
    ),
    grade_pass_fail TEXT NULL CHECK (
        grade_pass_fail IS NULL OR grade_pass_fail IN ('passed', 'failed')
    ),
    teacher_feedback TEXT NULL,
    graded_by UUID NULL,
    graded_at TIMESTAMPTZ NULL,
    CONSTRAINT task_submissions_unique_task_student UNIQUE (task_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_task_submissions_tenant_student
    ON nutricionista.task_submissions (tenant_id, student_id);

-- ------------------------------------------------------------------------------
-- 3. Tabla nutricionista.calendar_events (fuente única para calendario y .ics)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS nutricionista.calendar_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL,
    created_by UUID NOT NULL,
    title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
    description TEXT NULL,
    event_type TEXT NOT NULL DEFAULT 'study' CHECK (
        event_type IN ('exam', 'deadline', 'class', 'study')
    ),
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NULL,
    task_id UUID NULL REFERENCES nutricionista.tasks(id) ON DELETE SET NULL,
    ics_uid TEXT NOT NULL UNIQUE,
    ics_sequence INTEGER NOT NULL DEFAULT 0 CHECK (ics_sequence >= 0),
    is_cancelled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_calendar_events_tenant_starts
    ON nutricionista.calendar_events (tenant_id, starts_at);

-- ------------------------------------------------------------------------------
-- 4. Preferencias de notificación por correo personal (doble opt-in)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lmsalquimia.user_notification_preferences (
    user_id UUID PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    notification_email TEXT NULL,
    notification_email_verified_at TIMESTAMPTZ NULL,
    verification_token_hash TEXT NULL,
    verification_expires_at TIMESTAMPTZ NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 5. Habilitar RLS y Grants explícitos
-- ------------------------------------------------------------------------------
ALTER TABLE nutricionista.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutricionista.task_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutricionista.calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lmsalquimia.user_notification_preferences ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON
    nutricionista.tasks,
    nutricionista.task_submissions,
    nutricionista.calendar_events
TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON
    lmsalquimia.user_notification_preferences
TO service_role;

GRANT SELECT, INSERT, UPDATE ON nutricionista.tasks TO authenticated;
GRANT SELECT, INSERT, UPDATE ON nutricionista.task_submissions TO authenticated;
GRANT SELECT ON nutricionista.calendar_events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON lmsalquimia.user_notification_preferences TO authenticated;

-- Helper local para detectar teacher/admin aprobado en JWT (defense in depth).
CREATE OR REPLACE FUNCTION lmsalquimia.is_approved_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT (
        (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        OR (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'teacher'
            AND COALESCE((auth.jwt() -> 'app_metadata' ->> 'approved')::BOOLEAN, FALSE) = TRUE
        )
    );
$$;

REVOKE ALL ON FUNCTION lmsalquimia.is_approved_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lmsalquimia.is_approved_staff() TO authenticated, service_role;

-- Policies: nutricionista.tasks
DROP POLICY IF EXISTS "tasks_select_tenant_scoped" ON nutricionista.tasks;
CREATE POLICY "tasks_select_tenant_scoped"
    ON nutricionista.tasks FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            lmsalquimia.is_approved_staff()
            OR created_by = auth.uid()
            OR assigned_to = auth.uid()
            OR (origin = 'teacher' AND assigned_to IS NULL)
        )
    );

DROP POLICY IF EXISTS "tasks_insert_tenant_scoped" ON nutricionista.tasks;
CREATE POLICY "tasks_insert_tenant_scoped"
    ON nutricionista.tasks FOR INSERT
    TO authenticated
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND created_by = auth.uid()
        AND (
            (origin = 'student' AND assigned_to = auth.uid() AND grading_mode IS NULL)
            OR (origin = 'teacher' AND lmsalquimia.is_approved_staff())
        )
    );

DROP POLICY IF EXISTS "tasks_update_tenant_scoped" ON nutricionista.tasks;
CREATE POLICY "tasks_update_tenant_scoped"
    ON nutricionista.tasks FOR UPDATE
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            lmsalquimia.is_approved_staff()
            OR created_by = auth.uid()
            OR assigned_to = auth.uid()
        )
    )
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            lmsalquimia.is_approved_staff()
            OR created_by = auth.uid()
            OR assigned_to = auth.uid()
        )
    );

-- Policies: nutricionista.task_submissions
DROP POLICY IF EXISTS "task_submissions_select_tenant_scoped" ON nutricionista.task_submissions;
CREATE POLICY "task_submissions_select_tenant_scoped"
    ON nutricionista.task_submissions FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (lmsalquimia.is_approved_staff() OR student_id = auth.uid())
    );

DROP POLICY IF EXISTS "task_submissions_insert_own" ON nutricionista.task_submissions;
CREATE POLICY "task_submissions_insert_own"
    ON nutricionista.task_submissions FOR INSERT
    TO authenticated
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND student_id = auth.uid()
    );

DROP POLICY IF EXISTS "task_submissions_update_staff_or_own" ON nutricionista.task_submissions;
CREATE POLICY "task_submissions_update_staff_or_own"
    ON nutricionista.task_submissions FOR UPDATE
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (lmsalquimia.is_approved_staff() OR student_id = auth.uid())
    )
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (lmsalquimia.is_approved_staff() OR student_id = auth.uid())
    );

-- Policies: nutricionista.calendar_events
DROP POLICY IF EXISTS "calendar_events_select_tenant_scoped" ON nutricionista.calendar_events;
CREATE POLICY "calendar_events_select_tenant_scoped"
    ON nutricionista.calendar_events FOR SELECT
    TO authenticated
    USING (tenant_id = lmsalquimia.current_user_tenant_id());

DROP POLICY IF EXISTS "calendar_events_staff_write" ON nutricionista.calendar_events;
CREATE POLICY "calendar_events_staff_write"
    ON nutricionista.calendar_events FOR ALL
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND lmsalquimia.is_approved_staff()
    )
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND lmsalquimia.is_approved_staff()
    );

-- Policies: lmsalquimia.user_notification_preferences
DROP POLICY IF EXISTS "notification_prefs_own" ON lmsalquimia.user_notification_preferences;
CREATE POLICY "notification_prefs_own"
    ON lmsalquimia.user_notification_preferences FOR ALL
    TO authenticated
    USING (user_id = auth.uid() AND tenant_id = lmsalquimia.current_user_tenant_id())
    WITH CHECK (user_id = auth.uid() AND tenant_id = lmsalquimia.current_user_tenant_id());
