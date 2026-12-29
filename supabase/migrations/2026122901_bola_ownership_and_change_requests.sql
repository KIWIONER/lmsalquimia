-- ==============================================================================
-- Prioridad #2 (BOLA-1 / BOLA-2): Modelo Owner único + Colaborador por propuesta
-- Migración aditiva e idempotente.
-- NOTA: NO aplicar automáticamente en remoto. Ejecutar manualmente tras revisión.
-- ==============================================================================

-- 1. Tabla normalizada de asignaturas (evita acoplar permisos al slug mutable `carpeta`)
CREATE TABLE IF NOT EXISTS nutricionista.asignaturas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL DEFAULT 'default',
    slug TEXT NOT NULL,
    nombre TEXT NOT NULL,
    owner_id UUID NOT NULL REFERENCES auth.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_asignaturas_tenant_owner
    ON nutricionista.asignaturas (tenant_id, owner_id);

-- 2. Columnas aditivas en tablas existentes (compatibles con registros actuales)
ALTER TABLE lmsalquimia.profiles
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default';

CREATE INDEX IF NOT EXISTS idx_profiles_tenant_id
    ON lmsalquimia.profiles (tenant_id);

ALTER TABLE nutricionista.documentos
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id),
    ADD COLUMN IF NOT EXISTS asignatura_id UUID REFERENCES nutricionista.asignaturas(id);

CREATE INDEX IF NOT EXISTS idx_documentos_tenant_owner
    ON nutricionista.documentos (tenant_id, owner_id);

CREATE INDEX IF NOT EXISTS idx_documentos_tenant_asignatura
    ON nutricionista.documentos (tenant_id, asignatura_id);

ALTER TABLE nutricionista.tarjetas
    ADD COLUMN IF NOT EXISTS tenant_id TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id);

CREATE INDEX IF NOT EXISTS idx_tarjetas_tenant_owner
    ON nutricionista.tarjetas (tenant_id, owner_id);

-- 3. Backfill idempotente de asignaturas, owner_id y asignatura_id
DO $$
DECLARE
    v_default_owner_id UUID;
BEGIN
    SELECT p.id
    INTO v_default_owner_id
    FROM lmsalquimia.profiles p
    WHERE p.role = 'admin'
    ORDER BY p.created_at ASC, p.id ASC
    LIMIT 1;

    IF v_default_owner_id IS NULL THEN
        RAISE EXCEPTION 'Backfill BOLA abortado: no existe ningún usuario con role=''admin'' en lmsalquimia.profiles para asignar como owner_id inicial.';
    END IF;

    -- Crear asignaturas faltantes a partir de DISTINCT carpeta en documentos
    INSERT INTO nutricionista.asignaturas (tenant_id, slug, nombre, owner_id)
    SELECT DISTINCT
        d.tenant_id,
        COALESCE(NULLIF(BTRIM(d.carpeta), ''), 'general') AS slug,
        INITCAP(REPLACE(COALESCE(NULLIF(BTRIM(d.carpeta), ''), 'general'), '-', ' ')) AS nombre,
        v_default_owner_id
    FROM nutricionista.documentos d
    ON CONFLICT (tenant_id, slug) DO NOTHING;

    -- Rellenar owner_id y asignatura_id en documentos existentes
    UPDATE nutricionista.documentos d
    SET owner_id = COALESCE(d.owner_id, v_default_owner_id),
        asignatura_id = COALESCE(d.asignatura_id, a.id)
    FROM nutricionista.asignaturas a
    WHERE a.tenant_id = d.tenant_id
      AND a.slug = COALESCE(NULLIF(BTRIM(d.carpeta), ''), 'general')
      AND (d.owner_id IS NULL OR d.asignatura_id IS NULL);

    -- Rellenar owner_id (y alinear tenant_id) en tarjetas heredando del documento padre
    UPDATE nutricionista.tarjetas t
    SET tenant_id = d.tenant_id,
        owner_id = COALESCE(t.owner_id, d.owner_id, v_default_owner_id)
    FROM nutricionista.documentos d
    WHERE d.id = t.documento_id
      AND (t.owner_id IS NULL OR t.tenant_id IS DISTINCT FROM d.tenant_id);

    -- Defensa ante tarjetas huérfanas sin documento padre
    UPDATE nutricionista.tarjetas t
    SET owner_id = v_default_owner_id
    WHERE t.owner_id IS NULL;
END;
$$;

-- 4. Tabla de colaboradores asignados por asignatura (solo lectura + propuestas)
CREATE TABLE IF NOT EXISTS nutricionista.asignatura_collaborators (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL DEFAULT 'default',
    asignatura_id UUID NOT NULL REFERENCES nutricionista.asignaturas(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenant_id, asignatura_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_asignatura_collab_tenant_asignatura
    ON nutricionista.asignatura_collaborators (tenant_id, asignatura_id);

CREATE INDEX IF NOT EXISTS idx_asignatura_collab_user
    ON nutricionista.asignatura_collaborators (tenant_id, user_id);

-- 5. Cola de propuestas de cambios (estilo Pull Request; sin `delete`)
CREATE TABLE IF NOT EXISTS nutricionista.content_change_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id TEXT NOT NULL DEFAULT 'default',
    asignatura_id UUID NOT NULL REFERENCES nutricionista.asignaturas(id) ON DELETE CASCADE,
    requester_id UUID NOT NULL REFERENCES auth.users(id),
    owner_id UUID NOT NULL REFERENCES auth.users(id),
    action TEXT NOT NULL CHECK (action IN ('create', 'update')),
    target_type TEXT NOT NULL CHECK (target_type IN ('document', 'card')),
    target_id UUID NULL,
    proposed_payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    reviewed_by UUID NULL REFERENCES auth.users(id),
    reviewed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_change_request_target_id CHECK (
        (action = 'create' AND target_id IS NULL)
        OR (action = 'update' AND target_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_ccr_tenant_owner
    ON nutricionista.content_change_requests (tenant_id, owner_id);

CREATE INDEX IF NOT EXISTS idx_ccr_tenant_asignatura
    ON nutricionista.content_change_requests (tenant_id, asignatura_id);

CREATE INDEX IF NOT EXISTS idx_ccr_tenant_status
    ON nutricionista.content_change_requests (tenant_id, status);

-- 6. Row Level Security (deny-by-default; escrituras administrativas vía service_role en BFF)
ALTER TABLE nutricionista.asignaturas ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutricionista.asignatura_collaborators ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutricionista.content_change_requests ENABLE ROW LEVEL SECURITY;

-- Nota: asignatura_collaborators NO referencia a asignaturas para evitar recursión RLS (42P17).
DROP POLICY IF EXISTS "asignatura_collaborators_select_self_or_admin" ON nutricionista.asignatura_collaborators;
CREATE POLICY "asignatura_collaborators_select_self_or_admin"
    ON nutricionista.asignatura_collaborators FOR SELECT
    TO authenticated
    USING (
        user_id = auth.uid()
        OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    );

DROP POLICY IF EXISTS "asignaturas_select_owner_collab_or_admin" ON nutricionista.asignaturas;
CREATE POLICY "asignaturas_select_owner_collab_or_admin"
    ON nutricionista.asignaturas FOR SELECT
    TO authenticated
    USING (
        owner_id = auth.uid()
        OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        OR EXISTS (
            SELECT 1
            FROM nutricionista.asignatura_collaborators c
            WHERE c.asignatura_id = nutricionista.asignaturas.id
              AND c.tenant_id = nutricionista.asignaturas.tenant_id
              AND c.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "content_change_requests_select_participant_or_admin" ON nutricionista.content_change_requests;
CREATE POLICY "content_change_requests_select_participant_or_admin"
    ON nutricionista.content_change_requests FOR SELECT
    TO authenticated
    USING (
        requester_id = auth.uid()
        OR owner_id = auth.uid()
        OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    );

DROP POLICY IF EXISTS "content_change_requests_insert_collaborator" ON nutricionista.content_change_requests;
CREATE POLICY "content_change_requests_insert_collaborator"
    ON nutricionista.content_change_requests FOR INSERT
    TO authenticated
    WITH CHECK (
        requester_id = auth.uid()
        AND status = 'pending'
        AND reviewed_by IS NULL
        AND reviewed_at IS NULL
        AND EXISTS (
            SELECT 1
            FROM nutricionista.asignatura_collaborators c
            JOIN nutricionista.asignaturas a
              ON a.id = c.asignatura_id
             AND a.tenant_id = c.tenant_id
            WHERE c.asignatura_id = nutricionista.content_change_requests.asignatura_id
              AND c.tenant_id = nutricionista.content_change_requests.tenant_id
              AND c.user_id = auth.uid()
              AND a.owner_id = nutricionista.content_change_requests.owner_id
        )
    );
