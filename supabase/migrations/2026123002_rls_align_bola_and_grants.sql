-- ==============================================================================
-- Alineación RLS con autorización BOLA del BFF + GRANT explícitos
-- Defensa en profundidad (no rompe service_role; evita errores 42501 y recursión 42P17).
-- NOTA: NO aplicar automáticamente en remoto. Ejecutar manualmente tras revisión.
-- ==============================================================================

-- 1. Helper STABLE para resolver tenant_id del usuario autenticado (evita recursión RLS)
CREATE OR REPLACE FUNCTION lmsalquimia.current_user_tenant_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT p.tenant_id
    FROM lmsalquimia.profiles p
    WHERE p.id = auth.uid()
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION lmsalquimia.current_user_tenant_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION lmsalquimia.current_user_tenant_id() TO authenticated, service_role;

-- 2. GRANT explícitos en esquema nutricionista (evita 42501 en acceso PostgREST con JWT)
GRANT USAGE ON SCHEMA nutricionista TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA nutricionista TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA nutricionista TO service_role;

GRANT SELECT ON
    nutricionista.asignaturas,
    nutricionista.asignatura_collaborators,
    nutricionista.documentos,
    nutricionista.tarjetas
TO authenticated;

GRANT SELECT, INSERT ON
    nutricionista.content_change_requests
TO authenticated;

-- 3. RLS acotada por tenant_id / owner_id / asignatura_collaborators en documentos
--    - owner y collaborator leen borradores y publicados de sus asignaturas
--    - admin lee solo dentro de su tenant_id
--    - student lee solo publicados dentro de su tenant_id
--    - teacher_B y cualquier otro tenant ven 0 filas (ni borrador ni publicado ajeno)
--    - escritura directa restringida a service_role (sin políticas INSERT/UPDATE/DELETE)
DROP POLICY IF EXISTS "documentos_select_authenticated" ON nutricionista.documentos;
CREATE POLICY "documentos_select_authenticated"
    ON nutricionista.documentos FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR owner_id = auth.uid()
            OR EXISTS (
                SELECT 1
                FROM nutricionista.asignatura_collaborators c
                WHERE c.asignatura_id = nutricionista.documentos.asignatura_id
                  AND c.tenant_id = nutricionista.documentos.tenant_id
                  AND c.user_id = auth.uid()
            )
            OR (
                estado = 'publicado'
                AND COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', 'student') = 'student'
            )
        )
    );

-- 4. RLS acotada en tarjetas heredando visibilidad y tenant_id del documento padre
DROP POLICY IF EXISTS "tarjetas_select_authenticated" ON nutricionista.tarjetas;
CREATE POLICY "tarjetas_select_authenticated"
    ON nutricionista.tarjetas FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND EXISTS (
            SELECT 1
            FROM nutricionista.documentos d
            WHERE d.id = nutricionista.tarjetas.documento_id
              AND d.tenant_id = nutricionista.tarjetas.tenant_id
              AND (
                  (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
                  OR d.owner_id = auth.uid()
                  OR EXISTS (
                      SELECT 1
                      FROM nutricionista.asignatura_collaborators c
                      WHERE c.asignatura_id = d.asignatura_id
                        AND c.tenant_id = d.tenant_id
                        AND c.user_id = auth.uid()
                  )
                  OR (
                      d.estado = 'publicado'
                      AND COALESCE(auth.jwt() -> 'app_metadata' ->> 'role', 'student') = 'student'
                  )
              )
        )
    );

-- 5. Acotar rol admin por tenant_id en asignaturas, colaboradores, propuestas y perfiles
DROP POLICY IF EXISTS "asignatura_collaborators_select_self_or_admin" ON nutricionista.asignatura_collaborators;
CREATE POLICY "asignatura_collaborators_select_self_or_admin"
    ON nutricionista.asignatura_collaborators FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            user_id = auth.uid()
            OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        )
    );

DROP POLICY IF EXISTS "asignaturas_select_owner_collab_or_admin" ON nutricionista.asignaturas;
CREATE POLICY "asignaturas_select_owner_collab_or_admin"
    ON nutricionista.asignaturas FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            owner_id = auth.uid()
            OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            OR EXISTS (
                SELECT 1
                FROM nutricionista.asignatura_collaborators c
                WHERE c.asignatura_id = nutricionista.asignaturas.id
                  AND c.tenant_id = nutricionista.asignaturas.tenant_id
                  AND c.user_id = auth.uid()
            )
        )
    );

DROP POLICY IF EXISTS "content_change_requests_select_participant_or_admin" ON nutricionista.content_change_requests;
CREATE POLICY "content_change_requests_select_participant_or_admin"
    ON nutricionista.content_change_requests FOR SELECT
    TO authenticated
    USING (
        tenant_id = lmsalquimia.current_user_tenant_id()
        AND (
            requester_id = auth.uid()
            OR owner_id = auth.uid()
            OR (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
        )
    );

DROP POLICY IF EXISTS "lmsalquimia_profiles_select_own_or_admin" ON lmsalquimia.profiles;
CREATE POLICY "lmsalquimia_profiles_select_own_or_admin"
    ON lmsalquimia.profiles FOR SELECT
    TO authenticated
    USING (
        auth.uid() = id
        OR (
            (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'
            AND tenant_id = lmsalquimia.current_user_tenant_id()
        )
    );
