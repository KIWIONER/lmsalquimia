-- ==============================================================================
-- Smoke test RLS reproducible en transacción de solo lectura (siempre ROLLBACK)
-- Acumula todos los casos en una TEMP TABLE y devuelve un único SELECT final.
-- NO modifica datos reales de producción.
-- ==============================================================================

BEGIN;

CREATE TEMP TABLE smoke_results (
    ord SERIAL PRIMARY KEY,
    caso TEXT NOT NULL,
    esperado INT NOT NULL,
    obtenido INT NOT NULL,
    estado TEXT NOT NULL
) ON COMMIT DROP;

GRANT USAGE, SELECT ON SEQUENCE smoke_results_ord_seq TO authenticated;
GRANT INSERT, SELECT ON smoke_results TO authenticated;

-- 0. Usuarios ficticios en auth.users (se descartan con ROLLBACK)
INSERT INTO auth.users (
    id,
    instance_id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    raw_app_meta_data,
    raw_user_meta_data,
    created_at,
    updated_at
)
VALUES
    (
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-0000-0000-000000000000',
        'authenticated',
        'authenticated',
        'smoke_owner@test.local',
        '',
        NOW(),
        '{"role":"teacher","approved":true}'::jsonb,
        '{"full_name":"Smoke Owner"}'::jsonb,
        NOW(),
        NOW()
    ),
    (
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-0000-0000-000000000000',
        'authenticated',
        'authenticated',
        'smoke_collab@test.local',
        '',
        NOW(),
        '{"role":"teacher","approved":true}'::jsonb,
        '{"full_name":"Smoke Collab"}'::jsonb,
        NOW(),
        NOW()
    ),
    (
        '00000000-0000-4000-8000-000000000003',
        '00000000-0000-0000-0000-000000000000',
        'authenticated',
        'authenticated',
        'smoke_teacher_b@test.local',
        '',
        NOW(),
        '{"role":"teacher","approved":true}'::jsonb,
        '{"full_name":"Smoke Teacher B"}'::jsonb,
        NOW(),
        NOW()
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO lmsalquimia.profiles (id, email, display_name, role, tenant_id)
VALUES
    ('00000000-0000-4000-8000-000000000001', 'smoke_owner@test.local', 'Smoke Owner', 'teacher', 'default'),
    ('00000000-0000-4000-8000-000000000002', 'smoke_collab@test.local', 'Smoke Collab', 'teacher', 'default'),
    ('00000000-0000-4000-8000-000000000003', 'smoke_teacher_b@test.local', 'Smoke Teacher B', 'teacher', 'default')
ON CONFLICT (id) DO NOTHING;

-- 1. Fixtures temporales (se descartan con ROLLBACK)
INSERT INTO nutricionista.asignaturas (id, tenant_id, slug, nombre, owner_id)
VALUES (
    '99999999-9999-4999-8999-000000000001',
    'default',
    'smoke_rls_asig',
    'Smoke RLS Asignatura',
    '00000000-0000-4000-8000-000000000001'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO nutricionista.documentos (id, nombre, carpeta, estado, tenant_id, owner_id, asignatura_id)
VALUES
    ('99999999-9999-4999-8999-000000000010', 'smoke_draft', 'smoke_rls_asig', 'borrador', 'default', '00000000-0000-4000-8000-000000000001', '99999999-9999-4999-8999-000000000001'),
    ('99999999-9999-4999-8999-000000000011', 'smoke_pub',   'smoke_rls_asig', 'publicado', 'default', '00000000-0000-4000-8000-000000000001', '99999999-9999-4999-8999-000000000001')
ON CONFLICT (id) DO NOTHING;

INSERT INTO nutricionista.asignatura_collaborators (tenant_id, asignatura_id, user_id)
VALUES ('default', '99999999-9999-4999-8999-000000000001', '00000000-0000-4000-8000-000000000002')
ON CONFLICT (tenant_id, asignatura_id, user_id) DO NOTHING;

-- 2. Simular teacher_B (sin relación, tenant 'default')
SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000003","role":"authenticated","app_metadata":{"role":"teacher","approved":true}}', true);

INSERT INTO smoke_results (caso, esperado, obtenido, estado)
SELECT c.caso, c.esperado, c.obtenido, CASE WHEN c.obtenido = c.esperado THEN 'PASS' ELSE 'FAIL' END
FROM (
    SELECT 'teacher_b | asignaturas' AS caso, 0 AS esperado, (SELECT count(*)::int FROM nutricionista.asignaturas WHERE id = '99999999-9999-4999-8999-000000000001') AS obtenido
    UNION ALL
    SELECT 'teacher_b | documentos borrador', 0, (SELECT count(*)::int FROM nutricionista.documentos WHERE id = '99999999-9999-4999-8999-000000000010')
    UNION ALL
    SELECT 'teacher_b | documentos publicado', 0, (SELECT count(*)::int FROM nutricionista.documentos WHERE id = '99999999-9999-4999-8999-000000000011')
    UNION ALL
    SELECT 'teacher_b | change_requests', 0, (SELECT count(*)::int FROM nutricionista.content_change_requests WHERE asignatura_id = '99999999-9999-4999-8999-000000000001')
    UNION ALL
    SELECT 'teacher_b | async_jobs ajenos', 0, (SELECT count(*)::int FROM lmsalquimia.async_jobs WHERE user_id = '00000000-0000-4000-8000-000000000001')
) c;

-- 3. Simular collaborator (asignado a la asignatura)
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated","app_metadata":{"role":"teacher","approved":true}}', true);

INSERT INTO smoke_results (caso, esperado, obtenido, estado)
SELECT c.caso, c.esperado, c.obtenido, CASE WHEN c.obtenido = c.esperado THEN 'PASS' ELSE 'FAIL' END
FROM (
    SELECT 'collaborator | asignaturas' AS caso, 1 AS esperado, (SELECT count(*)::int FROM nutricionista.asignaturas WHERE id = '99999999-9999-4999-8999-000000000001') AS obtenido
    UNION ALL
    SELECT 'collaborator | documentos borrador', 1, (SELECT count(*)::int FROM nutricionista.documentos WHERE id = '99999999-9999-4999-8999-000000000010')
    UNION ALL
    SELECT 'collaborator | documentos publicado', 1, (SELECT count(*)::int FROM nutricionista.documentos WHERE id = '99999999-9999-4999-8999-000000000011')
) c;

-- 4. Simular owner
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated","app_metadata":{"role":"teacher","approved":true}}', true);

INSERT INTO smoke_results (caso, esperado, obtenido, estado)
SELECT c.caso, c.esperado, c.obtenido, CASE WHEN c.obtenido = c.esperado THEN 'PASS' ELSE 'FAIL' END
FROM (
    SELECT 'owner | asignaturas' AS caso, 1 AS esperado, (SELECT count(*)::int FROM nutricionista.asignaturas WHERE id = '99999999-9999-4999-8999-000000000001') AS obtenido
    UNION ALL
    SELECT 'owner | documentos borrador', 1, (SELECT count(*)::int FROM nutricionista.documentos WHERE id = '99999999-9999-4999-8999-000000000010')
    UNION ALL
    SELECT 'owner | documentos publicado', 1, (SELECT count(*)::int FROM nutricionista.documentos WHERE id = '99999999-9999-4999-8999-000000000011')
) c;

-- Único resultado final en Supabase SQL Editor
SELECT caso, esperado, obtenido, estado
FROM smoke_results
ORDER BY ord;

ROLLBACK;
