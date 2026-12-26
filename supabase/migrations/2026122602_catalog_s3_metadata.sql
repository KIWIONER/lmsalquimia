-- ==============================================================================
-- Fase 2 (Opción B): Metadatos S3 opcionales en catálogo estructurado mutable
-- ==============================================================================

ALTER TABLE nutricionista.documentos
    ADD COLUMN IF NOT EXISTS s3_key TEXT,
    ADD COLUMN IF NOT EXISTS content_hash TEXT;

ALTER TABLE nutricionista.tarjetas
    ADD COLUMN IF NOT EXISTS s3_key TEXT,
    ADD COLUMN IF NOT EXISTS content_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_documentos_s3_key
    ON nutricionista.documentos (s3_key)
    WHERE s3_key IS NOT NULL;
