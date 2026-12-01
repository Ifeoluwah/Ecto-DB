-- 001-lazarus-meta.sql
-- Creates the lazarus_meta.resurrections table (idempotent).
-- The lazarus_meta schema is already created by init.sh.
-- lazarus_ingestor owns anything it creates in lazarus_meta;
-- default privileges from init.sh give lazarus_readonly SELECT automatically.

CREATE TABLE IF NOT EXISTS lazarus_meta.resurrections (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    source_filename  TEXT        NOT NULL,
    source_sha256    TEXT        NOT NULL,
    target_table     TEXT        NOT NULL,
    encoding         TEXT        NOT NULL,
    encoding_source  TEXT        NOT NULL,
    byte_map         JSONB       NOT NULL,
    field_list       JSONB       NOT NULL,
    raw_header_bytes BYTEA       NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
