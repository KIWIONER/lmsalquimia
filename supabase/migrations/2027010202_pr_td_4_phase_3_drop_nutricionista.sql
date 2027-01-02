BEGIN;

-- 1. Redirigir las 4 políticas RLS de lmsalquimia.subject_members
--    de nutricionista.is_subject_editor -> lmsalquimia.is_subject_editor
DO $$
DECLARE
    pol RECORD;
    v_roles TEXT;
    v_new_qual TEXT;
    v_new_check TEXT;
    v_sql TEXT;
BEGIN
    FOR pol IN
        SELECT
            schemaname,
            tablename,
            policyname,
            permissive,
            roles,
            cmd,
            qual,
            with_check
        FROM pg_policies
        WHERE schemaname = 'lmsalquimia'
          AND tablename = 'subject_members'
          AND (
            qual ILIKE '%nutricionista.is_subject_editor%'
            OR with_check ILIKE '%nutricionista.is_subject_editor%'
          )
    LOOP
        SELECT string_agg(quote_ident(r), ', ')
        INTO v_roles
        FROM unnest(pol.roles) AS r;

        v_new_qual := replace(pol.qual, 'nutricionista.is_subject_editor', 'lmsalquimia.is_subject_editor');
        v_new_check := replace(pol.with_check, 'nutricionista.is_subject_editor', 'lmsalquimia.is_subject_editor');

        EXECUTE format('DROP POLICY %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);

        v_sql := format(
            'CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s',
            pol.policyname,
            pol.schemaname,
            pol.tablename,
            pol.permissive,
            pol.cmd,
            v_roles
        );

        IF v_new_qual IS NOT NULL THEN
            v_sql := v_sql || format(' USING (%s)', v_new_qual);
        END IF;

        IF v_new_check IS NOT NULL THEN
            v_sql := v_sql || format(' WITH CHECK (%s)', v_new_check);
        END IF;

        EXECUTE v_sql;
    END LOOP;
END;
$$;

-- 2. Eliminar vistas de compatibilidad en nutricionista.* (solo si relkind = 'v')
DO $$
DECLARE
    v_view TEXT;
    v_relkind CHAR;
    v_views TEXT[] := ARRAY[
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
    FOREACH v_view IN ARRAY v_views
    LOOP
        SELECT c.relkind
        INTO v_relkind
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'nutricionista'
          AND c.relname = v_view;

        IF v_relkind = 'v' THEN
            EXECUTE format('DROP VIEW IF EXISTS nutricionista.%I', v_view);
        ELSIF v_relkind IS NOT NULL THEN
            RAISE EXCEPTION
                'Se esperaba que nutricionista.% fuese una vista (relkind=''v''), pero se encontró relkind=%',
                v_view,
                v_relkind;
        END IF;
    END LOOP;
END;
$$;

-- 3. Eliminar wrappers legacy en nutricionista.*
DROP FUNCTION IF EXISTS nutricionista.replace_document_cards(UUID, JSONB);
DROP FUNCTION IF EXISTS nutricionista.is_subject_editor(UUID, TEXT);

COMMIT;