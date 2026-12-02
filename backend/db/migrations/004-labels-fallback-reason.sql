-- 004-labels-fallback-reason.sql  (idempotent)
-- Why earlier answer engines were skipped when the cached labels were made
-- (e.g. "Kiro: disabled"), so cached labels can still say which engine
-- answered and why (roadmap claim 4). NULL when the first engine answered.
ALTER TABLE lazarus_meta.resurrections ADD COLUMN IF NOT EXISTS labels_fallback_reason TEXT;
