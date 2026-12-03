-- 008-projects.sql  (spec 10 R1)
-- Projects group resurrections. Ids are random, unguessable slugs
-- (secrets.token_urlsafe(16): 22 URL-safe characters, 128 bits); a project is
-- unlisted, not private. Existing resurrections keep project_id NULL ("Single
-- files"). Created by lazarus_ingestor (migrations run on the ingestor pool);
-- default privileges from init.sh give lazarus_readonly SELECT. Idempotent.

CREATE TABLE IF NOT EXISTS lazarus_meta.projects (
    id          TEXT        PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{22}$'),
    name        TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
    -- Set only for projects the first-boot seed creates ('demo'), so it can find them again.
    seed_key    TEXT        UNIQUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE lazarus_meta.resurrections
    ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES lazarus_meta.projects (id);

CREATE INDEX IF NOT EXISTS resurrections_project_id_idx
    ON lazarus_meta.resurrections (project_id);
