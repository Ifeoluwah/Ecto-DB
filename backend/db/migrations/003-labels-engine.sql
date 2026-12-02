-- 003-labels-engine.sql  (idempotent)
-- Which answer engine produced the cached Inferred labels (e.g. "Groq").
-- Added as a new migration because 002 has already been applied; applied
-- migrations are never edited. labels_model (from 002) keeps the model name.
ALTER TABLE lazarus_meta.resurrections ADD COLUMN IF NOT EXISTS labels_engine TEXT;
