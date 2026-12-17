-- ==============================================================================
-- Migración: Aislamiento de borradores en RLS (Zero Trust)
-- Evita que el rol authenticated lea documentos en estado 'borrador' o sus tarjetas
-- mediante consultas directas a PostgREST/Supabase.
-- ==============================================================================

DROP POLICY IF EXISTS "Enable all for all" ON nutricionista.documentos;
DROP POLICY IF EXISTS "Permitir lectura publica de documentos" ON nutricionista.documentos;
DROP POLICY IF EXISTS "allow_update_documentos" ON nutricionista.documentos;
DROP POLICY IF EXISTS "documentos_select_authenticated" ON nutricionista.documentos;
CREATE POLICY "documentos_select_authenticated"
    ON nutricionista.documentos FOR SELECT
    TO authenticated
    USING (estado = 'publicado');

DROP POLICY IF EXISTS "tarjetas_select_authenticated" ON nutricionista.tarjetas;
CREATE POLICY "tarjetas_select_authenticated"
    ON nutricionista.tarjetas FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM nutricionista.documentos d
            WHERE d.id = documento_id
              AND d.estado = 'publicado'
        )
    );
