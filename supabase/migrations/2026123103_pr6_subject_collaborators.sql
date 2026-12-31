-- ==============================================================================
-- PR 6: Separación de rol de centro (profiles.role) vs. rol por asignatura
-- Tabla: nutricionista.subject_members (FK directa a nutricionista.asignaturas)
-- Migración aditiva e idempotente (sin cambios destructivos).
-- NOTA: NO aplicar automáticamente en remoto. Revisar antes de ejecutar.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS nutricionista.subject_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL,
    subject_id UUID NOT NULL REFERENCES nutricionista.asignaturas(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    subject_role TEXT NOT NULL CHECK (subject_role IN ('editor', 'collaborator')),
    can_edit_drafts BOOLEAN NOT NULL DEFAULT FALSE,
    can_manage_tasks BOOLEAN NOT NULL DEFAULT FALSE,
    can_view_progress BOOLEAN NOT NULL DEFAULT FALSE,
    created_by UUID NULL REFERENCES auth.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT subject_members_unique_subject_user UNIQUE (subject_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_subject_members_tenant_subject
    ON nutricionista.subject_members (tenant_id, subject_id);

CREATE INDEX IF NOT EXISTS idx_subject_members_tenant_user
    ON nutricionista.subject_members (tenant_id, user_id);

-- Backfill idempotente del editor titular (owner_id) desde nutricionista.asignaturas
INSERT INTO nutricionista.subject_members (
    tenant_id,
    subject_id,
    user_id,
    subject_role,
    can_edit_drafts,
    can_manage_tasks,
    can_view_progress,
    created_by
)
SELECT
    a.tenant_id,
    a.id,
    a.owner_id,
    'editor',
    TRUE,
    TRUE,
    TRUE,
    a.owner_id
FROM nutricionista.asignaturas a
WHERE a.owner_id IS NOT NULL
ON CONFLICT (subject_id, user_id) DO NOTHING;

-- Habilitar RLS y grants explícitos
ALTER TABLE nutricionista.subject_members ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON nutricionista.subject_members TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON nutricionista.subject_members TO authenticated;

-- Helper para verificar si auth.uid() es editor titular (o owner_id) de la asignatura en su tenant
CREATE OR REPLACE FUNCTION nutricionista.is_subject_editor(p_subject_id UUID, p_tenant_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM nutricionista.asignaturas a
        WHERE a.id = p_subject_id
          AND a.tenant_id = p_tenant_id
          AND a.owner_id = auth.uid()
    )
    OR EXISTS (
        SELECT 1
        FROM nutricionista.subject_members sm
        WHERE sm.subject_id = p_subject_id
          AND sm.tenant_id = p_tenant_id
          AND sm.user_id = auth.uid()
          AND sm.subject_role = 'editor'
    );
$$;

REVOKE ALL ON FUNCTION nutricionista.is_subject_editor(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION nutricionista.is_subject_editor(UUID, TEXT) TO authenticated, service_role;

-- Policies RLS (default-deny; estrictas por tenant_id y rol)
DROP POLICY IF EXISTS "subject_members_select_scoped" ON nutricionista.subject_members;
CREATE POLICY "subject_members_select_scoped"
    ON nutricionista.subject_members FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            user_id = auth.uid()
            OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR nutricionista.is_subject_editor(subject_id, tenant_id)
        )
    );

DROP POLICY IF EXISTS "subject_members_insert_editor_or_admin" ON nutricionista.subject_members;
CREATE POLICY "subject_members_insert_editor_or_admin"
    ON nutricionista.subject_members FOR INSERT
    TO authenticated
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND subject_role = 'collaborator'
        AND (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR nutricionista.is_subject_editor(subject_id, tenant_id)
        )
    );

DROP POLICY IF EXISTS "subject_members_update_editor_or_admin" ON nutricionista.subject_members;
CREATE POLICY "subject_members_update_editor_or_admin"
    ON nutricionista.subject_members FOR UPDATE
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND user_id <> auth.uid()
        AND subject_role = 'collaborator'
        AND (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR nutricionista.is_subject_editor(subject_id, tenant_id)
        )
    )
    WITH CHECK (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND subject_role = 'collaborator'
        AND (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR nutricionista.is_subject_editor(subject_id, tenant_id)
        )
    );

DROP POLICY IF EXISTS "subject_members_delete_editor_or_admin" ON nutricionista.subject_members;
CREATE POLICY "subject_members_delete_editor_or_admin"
    ON nutricionista.subject_members FOR DELETE
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND subject_role = 'collaborator'
        AND (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR nutricionista.is_subject_editor(subject_id, tenant_id)
        )
    );
