-- ==============================================================================
-- ROLLBACK PR-TD-4 (Fase 1): Revierte la consolidación lmsalquimia -> nutricionista
--
-- Uso: ejecutar manualmente SOLO si se necesita revertir la migración
--      `supabase/migrations/2027010101_pr_td_4_schema_consolidation.sql`.
--      Cero pérdida de datos.
-- ==============================================================================

BEGIN;

-- 1. Eliminar vistas de compatibilidad en nutricionista.*
DO $$
DECLARE
    v_tbl TEXT;
    v_relkind CHAR;
    v_tables TEXT[] := ARRAY[
        'tracking',
        'calendar_events',
        'task_submissions',
        'tasks',
        'content_change_requests',
        'pasos_completados',
        'tarjetas',
        'documentos',
        'subject_members',
        'asignatura_collaborators',
        'asignaturas'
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

        IF v_relkind = 'v' THEN
            EXECUTE format('DROP VIEW nutricionista.%I', v_tbl);
        END IF;
    END LOOP;
END;
$$;

-- 2. Devolver las tablas físicas de lmsalquimia -> nutricionista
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
        WHERE n.nspname = 'lmsalquimia'
          AND c.relname = v_tbl;

        IF v_relkind IN ('r', 'p')
           AND to_regclass(format('nutricionista.%I', v_tbl)) IS NULL THEN
            EXECUTE format('ALTER TABLE lmsalquimia.%I SET SCHEMA nutricionista', v_tbl);
        END IF;
    END LOOP;
END;
$$;

-- 3. Restaurar funciones canónicas en nutricionista y eliminar copias en lmsalquimia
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

DROP FUNCTION IF EXISTS lmsalquimia.is_subject_editor(UUID, TEXT);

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
    FROM nutricionista.documentos d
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

    DELETE FROM nutricionista.tarjetas t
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

        INSERT INTO nutricionista.tarjetas (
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
    FROM nutricionista.tarjetas t
    WHERE t.documento_id = p_documento_id
    ORDER BY t.orden ASC, t.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION nutricionista.replace_document_cards(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION nutricionista.replace_document_cards(UUID, JSONB) TO service_role;

DROP FUNCTION IF EXISTS lmsalquimia.replace_document_cards(UUID, JSONB);

-- NOTA: No se revierten automáticamente las FKs `ON DELETE SET NULL` ni se
--       restaura `NOT NULL` en `content_change_requests.{requester_id,owner_id}`
--       para evitar fallos si ya existen filas con NULL tras bajas de usuarios.

COMMIT;
