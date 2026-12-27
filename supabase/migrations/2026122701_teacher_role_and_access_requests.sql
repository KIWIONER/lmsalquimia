-- ==============================================================================
-- Fase 3: Roles formales ('student', 'teacher', 'admin') y tabla access_requests
-- Retira completamente los roles legacy 'demo_teacher' y 'demo_student'.
-- NOTA: NO aplicar automáticamente en remoto. Ejecutar manualmente tras revisión.
-- ==============================================================================

-- 1. Migración previa segura por si existiera alguna fila legacy con role IN ('demo_teacher', 'demo_student').
--    No borra datos; la pasa a 'student' para revisión manual del administrador.
UPDATE public.profiles
SET role = 'student',
    updated_at = NOW()
WHERE role IN ('demo_teacher', 'demo_student');

-- 2. Restringir CHECK de public.profiles.role únicamente a ('student', 'teacher', 'admin')
ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS profiles_role_check;

ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_role_check
    CHECK (role IN ('student', 'teacher', 'admin'));

-- 3. Alinear trigger handle_new_user con los roles formales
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
    IF initial_role NOT IN ('student', 'teacher', 'admin') THEN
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

-- 4. Tabla de solicitudes de acceso (flujo de aprobación manual fail-closed)
CREATE TABLE IF NOT EXISTS public.access_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    full_name TEXT NOT NULL,
    requested_role TEXT NOT NULL
        CHECK (requested_role IN ('student', 'teacher')),
    institution TEXT NULL,
    notes TEXT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
    reviewed_by UUID NULL REFERENCES auth.users(id),
    reviewed_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Evita spam de solicitudes duplicadas pendientes para el mismo email (case-insensitive)
CREATE UNIQUE INDEX IF NOT EXISTS idx_access_requests_pending_email_unique
    ON public.access_requests (lower(email))
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_access_requests_status_created_at
    ON public.access_requests (status, created_at DESC);

-- 5. RLS estricta: sin acceso para anon ni authenticated (no-admin).
--    Las inserciones públicas se realizan exclusivamente vía API server-side (service_role)
--    con validación Zod, rate limit y honeypot anti-bot.
ALTER TABLE public.access_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "access_requests_admin_all" ON public.access_requests;
CREATE POLICY "access_requests_admin_all"
    ON public.access_requests
    FOR ALL
    TO authenticated
    USING ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
    WITH CHECK ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');
