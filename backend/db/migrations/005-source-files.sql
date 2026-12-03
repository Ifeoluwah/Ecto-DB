-- 005-source-files.sql
-- Keeps the original source file of every resurrection (spec 06 R1), so a
-- resurrection can be re-verified against its source later. Deduplicated by
-- SHA-256. Created by lazarus_ingestor (migrations run on the ingestor pool);
-- default privileges from init.sh give lazarus_readonly SELECT. The table is
-- outside schema `resurrected`, so PostGraphile and guarded_query never see it.
CREATE TABLE IF NOT EXISTS lazarus_meta.source_files (
    sha256      TEXT        PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    filename    TEXT        NOT NULL,
    bytes       BYTEA       NOT NULL CHECK (octet_length(bytes) <= 52428800),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
