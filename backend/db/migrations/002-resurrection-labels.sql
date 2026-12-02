-- 002-resurrection-labels.sql  (idempotent)
-- Cache for model-generated field labels (spec 05). These are Inferred,
-- never Header-Extracted, and are stored apart from the header facts.
-- lazarus_ingestor owns lazarus_meta.resurrections (created by 001), so it
-- may alter it. Table-level SELECT for lazarus_readonly covers new columns.
ALTER TABLE lazarus_meta.resurrections ADD COLUMN IF NOT EXISTS labels            JSONB;
ALTER TABLE lazarus_meta.resurrections ADD COLUMN IF NOT EXISTS labels_model      TEXT;
ALTER TABLE lazarus_meta.resurrections ADD COLUMN IF NOT EXISTS labels_created_at TIMESTAMPTZ;
