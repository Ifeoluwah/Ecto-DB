-- 006-real-tool-runs.sql
-- Stored results of the real-tool comparison (GDAL and pandas run with default
-- settings on a stored source file), one row per source SHA-256, Lazarus
-- encoding, tool and tool version. Doubles as the cache: a new tool version
-- gets a new row. Created by lazarus_ingestor (migrations run on the ingestor
-- pool); default privileges from init.sh give lazarus_readonly SELECT. Outside
-- schema `resurrected`, so PostGraphile and guarded_query never see it.
-- Example values in `result` are PII-redacted before they are stored.
CREATE TABLE IF NOT EXISTS lazarus_meta.real_tool_runs (
    id                BIGSERIAL   PRIMARY KEY,
    source_sha256     TEXT        NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    lazarus_encoding  TEXT        NOT NULL,
    tool              TEXT        NOT NULL,
    tool_version      TEXT        NOT NULL,
    settings          JSONB       NOT NULL,
    result            JSONB       NOT NULL,
    run_at            TIMESTAMPTZ NOT NULL,
    UNIQUE (source_sha256, lazarus_encoding, tool, tool_version)
);
