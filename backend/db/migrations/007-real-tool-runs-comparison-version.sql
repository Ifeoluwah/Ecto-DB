-- 007-real-tool-runs-comparison-version.sql
-- Stored real-tool results now also keep every altered cell (PII-redacted) for
-- the Ghost Diff record view. A comparison_version column keys the store, so
-- rows written by an older comparison are kept but no longer used, and the
-- tools are re-run once. Idempotent: runs on every startup.
ALTER TABLE lazarus_meta.real_tool_runs
    ADD COLUMN IF NOT EXISTS comparison_version INT NOT NULL DEFAULT 1;

-- Replace the 4-column unique constraint from 006 with a 5-column unique index.
DO $$
DECLARE c text;
BEGIN
    FOR c IN
        SELECT conname FROM pg_constraint
         WHERE conrelid = 'lazarus_meta.real_tool_runs'::regclass AND contype = 'u'
    LOOP
        EXECUTE format('ALTER TABLE lazarus_meta.real_tool_runs DROP CONSTRAINT %I', c);
    END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS real_tool_runs_key
    ON lazarus_meta.real_tool_runs (source_sha256, lazarus_encoding, tool, tool_version, comparison_version);
