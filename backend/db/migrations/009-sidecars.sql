-- 009-sidecars.sql  (spec 11 Tasks B, D, F)
-- Sidecar files (.cpg code page, .dbt memo) kept with their source, deduplicated
-- by SHA-256, so re-verify and the round trip can read them again. Each
-- resurrection lists the sidecars it used, and where its bytes came from
-- (upload, zip entry or a pasted URL with the resolved IP). Created by
-- lazarus_ingestor (migrations run on the ingestor pool); default privileges
-- from init.sh give lazarus_readonly SELECT. Idempotent, forward-only.
CREATE TABLE IF NOT EXISTS lazarus_meta.sidecar_files (
    sha256      TEXT        PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    kind        TEXT        NOT NULL CHECK (kind IN ('cpg', 'dbt')),
    filename    TEXT        NOT NULL,
    bytes       BYTEA       NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- [{"kind": "cpg", "filename": "...", "sha256": "...", "size": n, "used": true, "declares": "cp1252"}]
ALTER TABLE lazarus_meta.resurrections
    ADD COLUMN IF NOT EXISTS sidecars JSONB NOT NULL DEFAULT '[]'::jsonb;

-- {"kind": "url", "url": "...", "final_url": "...", "resolved_ip": "..."} or {"kind": "zip", ...}; NULL for an upload.
ALTER TABLE lazarus_meta.resurrections
    ADD COLUMN IF NOT EXISTS provenance JSONB;
