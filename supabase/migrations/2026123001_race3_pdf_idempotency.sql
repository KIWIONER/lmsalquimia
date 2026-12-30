-- ==============================================================================
-- RACE-3: Idempotencia y control de concurrencia en ingesta PDF (async_jobs)
-- Migración aditiva e idempotente. NO aplicar automáticamente en producción.
-- ==============================================================================

ALTER TABLE lmsalquimia.async_jobs
    ADD COLUMN IF NOT EXISTS content_hash TEXT;

-- Impide duplicar jobs activos (pending/processing) para el mismo usuario + archivo/hash
CREATE UNIQUE INDEX IF NOT EXISTS idx_async_jobs_active_pdf_idempotency
    ON lmsalquimia.async_jobs (
        user_id,
        COALESCE(input_key, ''),
        COALESCE(content_hash, '')
    )
    WHERE type = 'pdf_structure'
      AND status IN ('pending', 'processing');

-- Transición atómica pending -> processing (Compare-And-Swap)
CREATE OR REPLACE FUNCTION lmsalquimia.claim_async_job(p_job_id UUID)
RETURNS SETOF lmsalquimia.async_jobs
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
    UPDATE lmsalquimia.async_jobs
    SET status = 'processing',
        attempts = attempts + 1,
        updated_at = NOW()
    WHERE id = p_job_id
      AND status = 'pending'
    RETURNING *;
$$;

REVOKE ALL ON FUNCTION lmsalquimia.claim_async_job(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION lmsalquimia.claim_async_job(UUID) TO service_role;
