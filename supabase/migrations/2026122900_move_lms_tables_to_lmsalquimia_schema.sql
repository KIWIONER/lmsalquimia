-- ==============================================================================
-- Aislamiento de esquema: mover tablas propias de public -> lmsalquimia
-- - Mueve: async_jobs, access_requests, lms_notifications, quiz_attempts
-- - Deja intacta: public.profiles y el trigger on_auth_user_created existente
-- - Crea separada: lmsalquimia.profiles (con tenant_id) + backfill idempotente
-- - NO toca nutricionista.* (se unificará en un refactor separado)
-- NOTA: NO aplicar automáticamente en remoto. Ejecutar manualmente tras revisión.
--       Añade `lmsalquimia` en Supabase -> Settings -> API -> Exposed schemas.
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS lmsalquimia;

GRANT USAGE ON SCHEMA lmsalquimia TO anon, authenticated, service_role;

-- 1. Mover tablas exclusivas de lmsalquimia desde `public` (idempotente)
DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY[
        'async_jobs',
        'access_requests',
        'lms_notifications',
        'quiz_attempts'
    ]
    LOOP
        IF to_regclass('public.' || v_tbl) IS NOT NULL
           AND to_regclass('lmsalquimia.' || v_tbl) IS NULL THEN
            EXECUTE format('ALTER TABLE public.%I SET SCHEMA lmsalquimia', v_tbl);
        END IF;
    END LOOP;
END;
$$;

-- 2. Crear lmsalquimia.profiles separada (NO modifica ni elimina public.profiles)
CREATE TABLE IF NOT EXISTS lmsalquimia.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    display_name TEXT,
    role TEXT NOT NULL DEFAULT 'student'
        CHECK (role IN ('student', 'teacher', 'admin')),
    tenant_id TEXT NOT NULL DEFAULT 'default',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lmsalquimia_profiles_role
    ON lmsalquimia.profiles (role);

CREATE INDEX IF NOT EXISTS idx_lmsalquimia_profiles_tenant_id
    ON lmsalquimia.profiles (tenant_id);

-- 3. Backfill idempotente desde public.profiles -> lmsalquimia.profiles
DO $$
BEGIN
    IF to_regclass('public.profiles') IS NOT NULL THEN
        INSERT INTO lmsalquimia.profiles (
            id,
            email,
            display_name,
            role,
            tenant_id,
            created_at,
            updated_at
        )
        SELECT
            p.id,
            p.email,
            p.display_name,
            CASE
                WHEN p.role IN ('student', 'teacher', 'admin') THEN p.role
                ELSE 'student'
            END AS role,
            'default' AS tenant_id,
            COALESCE(p.created_at, NOW()),
            COALESCE(p.updated_at, NOW())
        FROM public.profiles p
        ON CONFLICT (id) DO NOTHING;
    END IF;
END;
$$;

-- 4. Trigger separado para nuevos usuarios en auth.users
--    NO modifica ni elimina `on_auth_user_created` sobre public.profiles.
CREATE OR REPLACE FUNCTION lmsalquimia.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    initial_role TEXT;
BEGIN
    initial_role := COALESCE(NEW.raw_app_meta_data ->> 'role', 'student');
    IF initial_role NOT IN ('student', 'teacher', 'admin') THEN
        initial_role := 'student';
    END IF;

    INSERT INTO lmsalquimia.profiles (id, email, display_name, role, tenant_id)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data ->> 'full_name', split_part(COALESCE(NEW.email, ''), '@', 1)),
        initial_role,
        'default'
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_lmsalquimia ON auth.users;
CREATE TRIGGER on_auth_user_created_lmsalquimia
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION lmsalquimia.handle_new_user();

-- 5. Anti-escalada de rol en lmsalquimia.profiles
CREATE OR REPLACE FUNCTION lmsalquimia.prevent_profile_role_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    effective_role TEXT := COALESCE(NULLIF(current_setting('role', true), 'none'), current_user);
BEGIN
    IF NEW.role IS DISTINCT FROM OLD.role THEN
        IF COALESCE(auth.role(), '') IN ('authenticated', 'anon')
           OR (
               COALESCE(auth.role(), '') <> 'service_role'
               AND effective_role NOT IN ('service_role', 'postgres', 'supabase_admin')
           ) THEN
            RAISE EXCEPTION 'No está permitido modificar el rol del perfil desde este rol.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_lmsalquimia_profile_role_escalation ON lmsalquimia.profiles;
CREATE TRIGGER trg_prevent_lmsalquimia_profile_role_escalation
    BEFORE UPDATE ON lmsalquimia.profiles
    FOR EACH ROW
    EXECUTE FUNCTION lmsalquimia.prevent_profile_role_escalation();

-- 6. RLS estricta en lmsalquimia.profiles
ALTER TABLE lmsalquimia.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "lmsalquimia_profiles_select_own_or_admin" ON lmsalquimia.profiles;
CREATE POLICY "lmsalquimia_profiles_select_own_or_admin"
    ON lmsalquimia.profiles FOR SELECT
    TO authenticated
    USING (
        auth.uid() = id
        OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    );

DROP POLICY IF EXISTS "lmsalquimia_profiles_update_own_no_role_change" ON lmsalquimia.profiles;
CREATE POLICY "lmsalquimia_profiles_update_own_no_role_change"
    ON lmsalquimia.profiles FOR UPDATE
    TO authenticated
    USING (auth.uid() = id)
    WITH CHECK (
        auth.uid() = id
        AND role = (SELECT p.role FROM lmsalquimia.profiles p WHERE p.id = auth.uid())
    );

-- 7. Permisos de esquema para PostgREST (RLS sigue aplicando a `authenticated`/`anon`)
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA lmsalquimia TO service_role;
GRANT SELECT, UPDATE ON lmsalquimia.profiles TO authenticated;

DO $$
BEGIN
    IF to_regclass('lmsalquimia.async_jobs') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.async_jobs TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.lms_notifications') IS NOT NULL THEN
        GRANT SELECT ON lmsalquimia.lms_notifications TO authenticated;
    END IF;
    IF to_regclass('lmsalquimia.quiz_attempts') IS NOT NULL THEN
        GRANT SELECT, INSERT ON lmsalquimia.quiz_attempts TO authenticated;
    END IF;
END;
$$;
