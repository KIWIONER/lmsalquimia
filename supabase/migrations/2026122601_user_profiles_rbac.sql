-- ==============================================================================
-- Fase 2: RBAC en Supabase — public.profiles + app_metadata.role + Anti-Escalada
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    display_name TEXT,
    role TEXT NOT NULL DEFAULT 'student'
        CHECK (role IN ('student', 'demo_student', 'demo_teacher', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_role
    ON public.profiles (role);

-- 1. Trigger automático al crear usuario en auth.users
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    initial_role TEXT;
BEGIN
    initial_role := COALESCE(NEW.raw_app_meta_data ->> 'role', 'student');
    IF initial_role NOT IN ('student', 'demo_student', 'demo_teacher', 'admin') THEN
        initial_role := 'student';
    END IF;

    INSERT INTO public.profiles (id, email, display_name, role)
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data ->> 'full_name', split_part(COALESCE(NEW.email, ''), '@', 1)),
        initial_role
    )
    ON CONFLICT (id) DO UPDATE
        SET email = EXCLUDED.email,
            role = EXCLUDED.role,
            updated_at = NOW();

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_new_user();

-- 2. Trigger de defensa en profundidad: impide cambiar `role` desde authenticated/anon
--    (solo service_role o roles internos de mantenimiento en SQL Editor: postgres, supabase_admin)
CREATE OR REPLACE FUNCTION public.prevent_profile_role_escalation()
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

DROP TRIGGER IF EXISTS trg_prevent_profile_role_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_profile_role_escalation
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_profile_role_escalation();

-- 3. Row Level Security estricta (sin INSERT ni DELETE para authenticated/anon)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
    ON public.profiles FOR SELECT
    TO authenticated
    USING (
        auth.uid() = id
        OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
    );

DROP POLICY IF EXISTS "profiles_update_own_no_role_change" ON public.profiles;
CREATE POLICY "profiles_update_own_no_role_change"
    ON public.profiles FOR UPDATE
    TO authenticated
    USING (auth.uid() = id)
    WITH CHECK (
        auth.uid() = id
        AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
    );
