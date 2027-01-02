-- ==============================================================================
-- PR-TD-4 (Fase 1): Consolidación aditiva de esquemas nutricionista -> lmsalquimia
--                   y normalización de FKs hacia auth.users(id).
--
-- Qué hace esta migración (en una única transacción, sin downtime):
--   1. Ajusta a ON DELETE SET NULL las FKs de auditoría/propiedad que tenían
--      ON DELETE NO ACTION:
--        - lmsalquimia.access_requests.reviewed_by
--        - nutricionista.content_change_requests.reviewed_by
--        - nutricionista.subject_members.created_by
--        - nutricionista.documentos.owner_id
--        - nutricionista.tarjetas.owner_id
--        - nutricionista.content_change_requests.requester_id (ahora NULLable)
--        - nutricionista.content_change_requests.owner_id     (ahora NULLable)
--      Mantiene nutricionista.asignaturas.owner_id protegido (NO ACTION/RESTRICT).
--   2. Mueve las tablas físicas de nutricionista -> lmsalquimia en orden seguro
--      (padres antes que hijos), incluyendo `tracking` solo si existe.
--   3. Crea vistas actualizables de compatibilidad en nutricionista.* con
--      `WITH (security_invoker = true)` para no saltarse RLS.
--   4. Mueve/duplica las funciones `replace_document_cards` e `is_subject_editor`
--      a `lmsalquimia.*` y deja wrappers delegando en `nutricionista.*`.
--   5. Reaplica GRANTs a `service_role` y `authenticated` y asegura que
--      `lmsalquimia.documentos` esté en la publicación `supabase_realtime`.
--
-- Rollback: supabase/rollbacks/pr_td_4_phase1_rollback.sql
-- NOTA: NO aplicar automáticamente en remoto. Revisar y probar en preview antes.
-- ==============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS lmsalquimia;
CREATE SCHEMA IF NOT EXISTS nutricionista;

GRANT USAGE ON SCHEMA lmsalquimia TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA nutricionista TO anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 1. Normalización de FKs hacia auth.users(id) -> ON DELETE SET NULL
--    (deja intacta asignaturas.owner_id como NO ACTION/RESTRICT)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.set_fk_on_delete_set_null(
    p_schema TEXT,
    p_table TEXT,
    p_column TEXT,
    p_drop_not_null BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_target_schema TEXT;
    v_relid OID;
    v_attnum SMALLINT;
    v_attnotnull BOOLEAN;
    v_conname TEXT;
    v_constraint_name TEXT := format('fk_%s_%s_auth_users', p_table, p_column);
BEGIN
    -- Idempotencia real: buscar primero la tabla física ('r'/'p') en lmsalquimia
    -- (por si una ejecución previa ya movió la tabla y dejó una vista en nutricionista).
    SELECT n.nspname, c.oid
    INTO v_target_schema, v_relid
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'lmsalquimia'
      AND c.relname = p_table
      AND c.relkind IN ('r', 'p');

    IF v_relid IS NULL AND p_schema <> 'lmsalquimia' THEN
        SELECT n.nspname, c.oid
        INTO v_target_schema, v_relid
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = p_schema
          AND c.relname = p_table
          AND c.relkind IN ('r', 'p');
    END IF;

    -- Ignorar si no existe o si es una vista ('v')
    IF v_relid IS NULL THEN
        RETURN;
    END IF;

    SELECT a.attnum, a.attnotnull
    INTO v_attnum, v_attnotnull
    FROM pg_attribute a
    WHERE a.attrelid = v_relid
      AND a.attname = p_column
      AND NOT a.attisdropped;

    IF v_attnum IS NULL THEN
        RETURN;
    END IF;

    IF p_drop_not_null AND v_attnotnull THEN
        EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I DROP NOT NULL', v_target_schema, p_table, p_column);
    END IF;

    -- Si ya existe una FK a auth.users(id) con ON DELETE SET NULL ('n'), no recrear
    IF EXISTS (
        SELECT 1
        FROM pg_constraint c
        WHERE c.conrelid = v_relid
          AND c.contype = 'f'
          AND c.confrelid = to_regclass('auth.users')
          AND c.conkey = ARRAY[v_attnum]
          AND c.confdeltype = 'n'
    ) THEN
        RETURN;
    END IF;

    FOR v_conname IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = v_relid
          AND c.contype = 'f'
          AND c.confrelid = to_regclass('auth.users')
          AND c.conkey = ARRAY[v_attnum]
    LOOP
        EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', v_target_schema, p_table, v_conname);
    END LOOP;

    EXECUTE format(
        'ALTER TABLE %I.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES auth.users(id) ON DELETE SET NULL',
        v_target_schema,
        p_table,
        v_constraint_name,
        p_column
    );
END;
$$;

SELECT pg_temp.set_fk_on_delete_set_null('lmsalquimia', 'access_requests', 'reviewed_by', FALSE);
SELECT pg_temp.set_fk_on_delete_set_null('nutricionista', 'content_change_requests', 'reviewed_by', FALSE);
SELECT pg_temp.set_fk_on_delete_set_null('nutricionista', 'subject_members', 'created_by', FALSE);
SELECT pg_temp.set_fk_on_delete_set_null('nutricionista', 'documentos', 'owner_id', FALSE);
SELECT pg_temp.set_fk_on_delete_set_null('nutricionista', 'tarjetas', 'owner_id', FALSE);
SELECT pg_temp.set_fk_on_delete_set_null('nutricionista', 'content_change_requests', 'requester_id', TRUE);
SELECT pg_temp.set_fk_on_delete_set_null('nutricionista', 'content_change_requests', 'owner_id', TRUE);

-- ------------------------------------------------------------------------------
-- 2. Mover tablas físicas de nutricionista -> lmsalquimia (orden seguro)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_tbl TEXT;
    v_relkind CHAR;
    v_tables TEXT[] := ARRAY[
        'asignaturas',
        'asignatura_collaborators',
        'subject_members',
        'documentos',
        'tarjetas',
        'pasos_completados',
        'content_change_requests',
        'tasks',
        'task_submissions',
        'calendar_events',
        'tracking'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables
    LOOP
        SELECT c.relkind
        INTO v_relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'nutricionista'
          AND c.relname = v_tbl;

        -- Solo mover si existe como tabla física ('r' o 'p') y aún no existe en lmsalquimia
        IF v_relkind IN ('r', 'p')
           AND to_regclass(format('lmsalquimia.%I', v_tbl)) IS NULL THEN
            EXECUTE format('ALTER TABLE nutricionista.%I SET SCHEMA lmsalquimia', v_tbl);
        END IF;
    END LOOP;
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. Funciones canónicas en lmsalquimia + wrappers de compatibilidad en nutricionista
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION lmsalquimia.is_subject_editor(p_subject_id UUID, p_tenant_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM lmsalquimia.asignaturas a
        WHERE a.id = p_subject_id
          AND a.tenant_id = p_tenant_id
          AND a.owner_id = auth.uid()
    )
    OR EXISTS (
        SELECT 1
        FROM lmsalquimia.subject_members sm
        WHERE sm.subject_id = p_subject_id
          AND sm.tenant_id = p_tenant_id
          AND sm.user_id = auth.uid()
          AND sm.subject_role = 'editor'
    );
$$;

REVOKE ALL ON FUNCTION lmsalquimia.is_subject_editor(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lmsalquimia.is_subject_editor(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION nutricionista.is_subject_editor(p_subject_id UUID, p_tenant_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT lmsalquimia.is_subject_editor(p_subject_id, p_tenant_id);
$$;

REVOKE ALL ON FUNCTION nutricionista.is_subject_editor(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION nutricionista.is_subject_editor(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION lmsalquimia.replace_document_cards(
    p_documento_id UUID,
    p_cards JSONB
)
RETURNS TABLE (
    id UUID,
    documento_id UUID,
    titulo TEXT,
    contenido TEXT,
    orden INTEGER,
    needs_review BOOLEAN,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_elem JSONB;
    v_idx INTEGER := 0;
    v_titulo TEXT;
    v_contenido TEXT;
    v_orden_num NUMERIC;
    v_orden INTEGER;
    v_needs_review BOOLEAN;
BEGIN
    IF p_documento_id IS NULL THEN
        RAISE EXCEPTION 'p_documento_id es requerido'
            USING ERRCODE = '22004';
    END IF;

    PERFORM 1
    FROM lmsalquimia.documentos d
    WHERE d.id = p_documento_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Documento no encontrado: %', p_documento_id
            USING ERRCODE = 'P0002';
    END IF;

    IF p_cards IS NULL OR pg_catalog.jsonb_typeof(p_cards) <> 'array' THEN
        RAISE EXCEPTION 'p_cards debe ser un array JSON'
            USING ERRCODE = '22023';
    END IF;

    FOR v_elem IN
        SELECT elem
        FROM pg_catalog.jsonb_array_elements(p_cards) AS t(elem)
    LOOP
        IF pg_catalog.jsonb_typeof(v_elem) <> 'object' THEN
            RAISE EXCEPTION 'El elemento % de p_cards debe ser un objeto JSON', v_idx
                USING ERRCODE = '22023';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM pg_catalog.jsonb_object_keys(v_elem) AS k(key)
            WHERE k.key NOT IN ('titulo', 'contenido', 'orden', 'needs_review')
        ) THEN
            RAISE EXCEPTION 'El elemento % de p_cards contiene claves no permitidas', v_idx
                USING ERRCODE = '22023';
        END IF;

        IF v_elem ? 'titulo' AND pg_catalog.jsonb_typeof(v_elem -> 'titulo') <> 'string' THEN
            RAISE EXCEPTION 'El campo titulo en posición % debe ser texto', v_idx
                USING ERRCODE = '22023';
        END IF;

        IF v_elem ? 'contenido' AND pg_catalog.jsonb_typeof(v_elem -> 'contenido') <> 'string' THEN
            RAISE EXCEPTION 'El campo contenido en posición % debe ser texto', v_idx
                USING ERRCODE = '22023';
        END IF;

        IF v_elem ? 'orden' THEN
            IF pg_catalog.jsonb_typeof(v_elem -> 'orden') <> 'number' THEN
                RAISE EXCEPTION 'El campo orden en posición % debe ser un número entero >= 0', v_idx
                    USING ERRCODE = '22023';
            END IF;

            v_orden_num := (v_elem ->> 'orden')::NUMERIC;
            IF v_orden_num <> pg_catalog.trunc(v_orden_num)
                OR v_orden_num < 0
                OR v_orden_num > 2147483647 THEN
                RAISE EXCEPTION 'El campo orden en posición % debe ser un entero >= 0', v_idx
                    USING ERRCODE = '22023';
            END IF;
        END IF;

        IF v_elem ? 'needs_review' AND pg_catalog.jsonb_typeof(v_elem -> 'needs_review') <> 'boolean' THEN
            RAISE EXCEPTION 'El campo needs_review en posición % debe ser booleano', v_idx
                USING ERRCODE = '22023';
        END IF;

        v_idx := v_idx + 1;
    END LOOP;

    DELETE FROM lmsalquimia.tarjetas t
    WHERE t.documento_id = p_documento_id;

    v_idx := 0;
    FOR v_elem IN
        SELECT elem
        FROM pg_catalog.jsonb_array_elements(p_cards) AS t(elem)
    LOOP
        v_titulo := COALESCE(NULLIF(v_elem ->> 'titulo', ''), 'Tema #' || (v_idx + 1));
        v_contenido := COALESCE(v_elem ->> 'contenido', '');

        IF v_elem ? 'orden' THEN
            v_orden := (v_elem ->> 'orden')::NUMERIC::INTEGER;
        ELSE
            v_orden := v_idx;
        END IF;

        IF v_elem ? 'needs_review' THEN
            v_needs_review := (v_elem ->> 'needs_review')::BOOLEAN;
        ELSE
            v_needs_review := FALSE;
        END IF;

        INSERT INTO lmsalquimia.tarjetas (
            documento_id,
            titulo,
            contenido,
            orden,
            needs_review
        )
        VALUES (
            p_documento_id,
            v_titulo,
            v_contenido,
            v_orden,
            v_needs_review
        );

        v_idx := v_idx + 1;
    END LOOP;

    RETURN QUERY
    SELECT
        t.id,
        t.documento_id,
        t.titulo,
        t.contenido,
        t.orden,
        t.needs_review,
        t.created_at
    FROM lmsalquimia.tarjetas t
    WHERE t.documento_id = p_documento_id
    ORDER BY t.orden ASC, t.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION lmsalquimia.replace_document_cards(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION lmsalquimia.replace_document_cards(UUID, JSONB) TO service_role;

CREATE OR REPLACE FUNCTION nutricionista.replace_document_cards(
    p_documento_id UUID,
    p_cards JSONB
)
RETURNS TABLE (
    id UUID,
    documento_id UUID,
    titulo TEXT,
    contenido TEXT,
    orden INTEGER,
    needs_review BOOLEAN,
    created_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT * FROM lmsalquimia.replace_document_cards(p_documento_id, p_cards);
$$;

REVOKE ALL ON FUNCTION nutricionista.replace_document_cards(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION nutricionista.replace_document_cards(UUID, JSONB) TO service_role;

-- ------------------------------------------------------------------------------
-- 4. Vistas de compatibilidad en nutricionista.* WITH (security_invoker = true)
--    + GRANTs explícitos a service_role y authenticated
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_tbl TEXT;
    v_tables TEXT[] := ARRAY[
        'asignaturas',
        'asignatura_collaborators',
        'subject_members',
        'documentos',
        'tarjetas',
        'pasos_completados',
        'content_change_requests',
        'tasks',
        'task_submissions',
        'calendar_events',
        'tracking'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_tables
    LOOP
        IF to_regclass(format('lmsalquimia.%I', v_tbl)) IS NOT NULL THEN
            EXECUTE format(
                'CREATE OR REPLACE VIEW nutricionista.%I WITH (security_invoker = true) AS SELECT * FROM lmsalquimia.%I',
                v_tbl,
                v_tbl
            );
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON lmsalquimia.%I TO service_role',
                v_tbl
            );
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON nutricionista.%I TO service_role',
                v_tbl
            );
        END IF;
    END LOOP;
END;
$$;

-- Permisos para `authenticated` (RLS de lmsalquimia.* sigue aplicando por security_invoker = true)
DO $$
BEGIN
    IF to_regclass('lmsalquimia.asignaturas') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.asignaturas, nutricionista.asignaturas TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.asignatura_collaborators') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.asignatura_collaborators, nutricionista.asignatura_collaborators TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.subject_members') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON lmsalquimia.subject_members, nutricionista.subject_members TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.documentos') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.documentos, nutricionista.documentos TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.tarjetas') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.tarjetas, nutricionista.tarjetas TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.pasos_completados') IS NOT NULL THEN
        GRANT SELECT, INSERT, DELETE ON lmsalquimia.pasos_completados, nutricionista.pasos_completados TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.content_change_requests') IS NOT NULL THEN
        GRANT SELECT, INSERT ON lmsalquimia.content_change_requests, nutricionista.content_change_requests TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.tasks') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE ON lmsalquimia.tasks, nutricionista.tasks TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.task_submissions') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE ON lmsalquimia.task_submissions, nutricionista.task_submissions TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.calendar_events') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.calendar_events, nutricionista.calendar_events TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.tracking') IS NOT NULL THEN
        GRANT SELECT, INSERT ON lmsalquimia.tracking, nutricionista.tracking TO authenticated;
    END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. Asegurar publicación Realtime sobre las tablas físicas migradas
--    (PostgreSQL no emite postgres_changes sobre vistas)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        FOREACH v_tbl IN ARRAY ARRAY['documentos', 'pasos_completados']
        LOOP
            IF to_regclass(format('lmsalquimia.%I', v_tbl)) IS NOT NULL
               AND NOT EXISTS (
                   SELECT 1
                   FROM pg_publication_tables
                   WHERE pubname = 'supabase_realtime'
                     AND schemaname = 'lmsalquimia'
                     AND tablename = v_tbl
               ) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE lmsalquimia.%I', v_tbl);
            END IF;
        END LOOP;
    END IF;
END;
$$;

COMMIT;
