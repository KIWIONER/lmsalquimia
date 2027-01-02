-- ==============================================================================
-- PR-TD-5: Integridad referencial (FKs faltantes de PR 5B hacia auth.users(id))
--
-- Añade de forma idempotente FKs explícitas sobre tablas ya consolidadas en el
-- esquema `lmsalquimia`:
--   - lmsalquimia.user_notification_preferences.user_id -> ON DELETE CASCADE
--   - lmsalquimia.task_submissions.student_id           -> ON DELETE CASCADE
--   - lmsalquimia.tasks.created_by                      -> DROP NOT NULL + ON DELETE SET NULL
--   - lmsalquimia.tasks.assigned_to                     -> ON DELETE SET NULL
--   - lmsalquimia.task_submissions.graded_by            -> ON DELETE SET NULL
--   - lmsalquimia.calendar_events.created_by            -> DROP NOT NULL + ON DELETE SET NULL
--
-- NOTA: NO ejecutar automáticamente en remoto. Revisar y probar en preview antes.
-- ==============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.ensure_fk_to_auth_users(
    p_schema TEXT,
    p_table TEXT,
    p_column TEXT,
    p_on_delete TEXT,
    p_drop_not_null BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_relid OID;
    v_attnum SMALLINT;
    v_conname TEXT;
    v_constraint_name TEXT := format('fk_%s_%s_auth_users', p_table, p_column);
    v_expected_confdeltype CHAR;
BEGIN
    v_relid := to_regclass(format('%I.%I', p_schema, p_table));
    IF v_relid IS NULL THEN
        RETURN;
    END IF;

    SELECT a.attnum
    INTO v_attnum
    FROM pg_attribute a
    WHERE a.attrelid = v_relid
      AND a.attname = p_column
      AND NOT a.attisdropped;

    IF v_attnum IS NULL THEN
        RETURN;
    END IF;

    v_expected_confdeltype := CASE UPPER(p_on_delete)
        WHEN 'CASCADE' THEN 'c'
        WHEN 'SET NULL' THEN 'n'
        WHEN 'RESTRICT' THEN 'r'
        ELSE 'a'
    END;

    IF p_drop_not_null THEN
        EXECUTE format('ALTER TABLE %I.%I ALTER COLUMN %I DROP NOT NULL', p_schema, p_table, p_column);
    END IF;

    -- Idempotencia: si ya existe una FK a auth.users(id) con el mismo ON DELETE, no hacer nada
    IF EXISTS (
        SELECT 1
        FROM pg_constraint c
        WHERE c.conrelid = v_relid
          AND c.contype = 'f'
          AND c.confrelid = to_regclass('auth.users')
          AND c.conkey = ARRAY[v_attnum]
          AND c.confdeltype = v_expected_confdeltype
    ) THEN
        RETURN;
    END IF;

    -- Eliminar cualquier FK previa distinta sobre esa misma columna hacia auth.users
    FOR v_conname IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid = v_relid
          AND c.contype = 'f'
          AND c.confrelid = to_regclass('auth.users')
          AND c.conkey = ARRAY[v_attnum]
    LOOP
        EXECUTE format('ALTER TABLE %I.%I DROP CONSTRAINT %I', p_schema, p_table, v_conname);
    END LOOP;

    EXECUTE format(
        'ALTER TABLE %I.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES auth.users(id) ON DELETE %s',
        p_schema,
        p_table,
        v_constraint_name,
        p_column,
        UPPER(p_on_delete)
    );
END;
$$;

-- Propiedad / datos personales del usuario -> ON DELETE CASCADE
SELECT pg_temp.ensure_fk_to_auth_users('lmsalquimia', 'user_notification_preferences', 'user_id', 'CASCADE', FALSE);
SELECT pg_temp.ensure_fk_to_auth_users('lmsalquimia', 'task_submissions', 'student_id', 'CASCADE', FALSE);

-- Auditoría / autoría / asignación -> ON DELETE SET NULL
SELECT pg_temp.ensure_fk_to_auth_users('lmsalquimia', 'tasks', 'created_by', 'SET NULL', TRUE);
SELECT pg_temp.ensure_fk_to_auth_users('lmsalquimia', 'tasks', 'assigned_to', 'SET NULL', FALSE);
SELECT pg_temp.ensure_fk_to_auth_users('lmsalquimia', 'task_submissions', 'graded_by', 'SET NULL', FALSE);
SELECT pg_temp.ensure_fk_to_auth_users('lmsalquimia', 'calendar_events', 'created_by', 'SET NULL', TRUE);

COMMIT;
