-- ==============================================================================
-- PR 4: RPC transaccional atómica para reemplazo completo de tarjetas (save_cards)
-- NOTA: NO aplicar automáticamente en remoto. Ejecutar manualmente tras revisión.
-- ==============================================================================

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

    -- Bloquea la fila padre para serializar reemplazos concurrentes del mismo documento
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

    -- Validación previa estricta (whitelist de columnas y tipos) antes de borrar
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

    -- Reemplazo atómico dentro de la misma transacción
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
