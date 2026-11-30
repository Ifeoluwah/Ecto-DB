#!/usr/bin/env bash
# backend/db/init.sh
#
# Runs as the Postgres superuser inside /docker-entrypoint-initdb.d/ on first
# volume creation.  Every statement is idempotent.
#
# Required environment variables (supplied by Docker Compose via .env):
#   ADMIN_PASSWORD      password for lazarus_admin
#   INGESTOR_PASSWORD   password for lazarus_ingestor
#   READONLY_PASSWORD   password for lazarus_readonly
#
# POSTGRES_USER and POSTGRES_DB are set automatically by the postgres:16 image.

set -euo pipefail

# Pass passwords as psql variables so they never appear in shell expansions
# inside the SQL block.  :'varname' is psql's quoted-literal interpolation,
# which correctly escapes single quotes in the value.
psql \
  -v ON_ERROR_STOP=1 \
  -v ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  -v INGESTOR_PASSWORD="$INGESTOR_PASSWORD" \
  -v READONLY_PASSWORD="$READONLY_PASSWORD" \
  --username "$POSTGRES_USER" \
  --dbname   "$POSTGRES_DB" \
  <<'EOSQL'

-- ============================================================
-- R1  Roles
-- ============================================================

-- lazarus_admin: owns lazarus_audit schema, audit tables, trigger functions.
-- Never used by the app at runtime.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lazarus_admin') THEN
    CREATE ROLE lazarus_admin LOGIN;
  END IF;
END $$;
ALTER ROLE lazarus_admin PASSWORD :'ADMIN_PASSWORD';

-- lazarus_ingestor: loads data, writes audit rows.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lazarus_ingestor') THEN
    CREATE ROLE lazarus_ingestor LOGIN;
  END IF;
END $$;
ALTER ROLE lazarus_ingestor PASSWORD :'INGESTOR_PASSWORD';

-- lazarus_readonly: query and GraphQL path; enforced read-only at the role level.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lazarus_readonly') THEN
    CREATE ROLE lazarus_readonly LOGIN;
  END IF;
END $$;
ALTER ROLE lazarus_readonly PASSWORD :'READONLY_PASSWORD';

-- R1.3  Session defaults for lazarus_readonly (R1.3)
ALTER ROLE lazarus_readonly SET default_transaction_read_only = on;
ALTER ROLE lazarus_readonly SET statement_timeout = '5000ms';

-- ============================================================
-- R2  Schemas
-- ============================================================

-- resurrected: owned by superuser; lazarus_ingestor creates tables here.
CREATE SCHEMA IF NOT EXISTS resurrected;
GRANT USAGE, CREATE ON SCHEMA resurrected TO lazarus_ingestor;

-- lazarus_audit: owned by lazarus_admin (R2.2).
CREATE SCHEMA IF NOT EXISTS lazarus_audit AUTHORIZATION lazarus_admin;

-- lazarus_readonly needs USAGE on both schemas (R1.3).
GRANT USAGE ON SCHEMA resurrected   TO lazarus_readonly;
GRANT USAGE ON SCHEMA lazarus_audit TO lazarus_readonly;

-- lazarus_ingestor needs USAGE on lazarus_audit to INSERT into audit tables.
GRANT USAGE ON SCHEMA lazarus_audit TO lazarus_ingestor;

-- R1.4  Default privileges: any table lazarus_ingestor creates in resurrected
--       is immediately SELECT-able by lazarus_readonly without a further GRANT.
ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA resurrected
  GRANT SELECT ON TABLES TO lazarus_readonly;

EOSQL

echo "init.sh: Task 1 complete — roles and schemas created."

# ============================================================
# Task 2 — Audit tables and health probe (R3, R6.5)
# ============================================================

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname   "$POSTGRES_DB" \
  <<'EOSQL'

-- ============================================================
-- R3  Audit tables
--
-- Common columns for all three tables:
--   id          UUID PRIMARY KEY
--   seq         BIGINT NOT NULL UNIQUE  (assigned by trigger, no default)
--   prev_hash   TEXT NOT NULL
--   row_hash    TEXT NOT NULL
--   created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
--
-- All tables owned by lazarus_admin.
-- lazarus_ingestor: INSERT only.
-- lazarus_readonly: SELECT only.
-- No application role may UPDATE, DELETE, or TRUNCATE.
-- ============================================================

-- R3.1  resurrection_certificates
CREATE TABLE IF NOT EXISTS lazarus_audit.resurrection_certificates (
  id                        UUID        NOT NULL DEFAULT gen_random_uuid(),
  seq                       BIGINT      NOT NULL,
  prev_hash                 TEXT        NOT NULL,
  row_hash                  TEXT        NOT NULL,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_filename           TEXT,
  source_sha256             TEXT,
  target_table              TEXT,
  header_record_count       BIGINT,
  loaded_record_count       BIGINT,
  normalised_table_checksum TEXT,
  round_trip_verified       BOOLEAN,
  property_test_example_count INT,
  CONSTRAINT resurrection_certificates_pkey   PRIMARY KEY (id),
  CONSTRAINT resurrection_certificates_seq_uk UNIQUE      (seq)
);
ALTER TABLE lazarus_audit.resurrection_certificates
  OWNER TO lazarus_admin;

-- R3.2  security_events
CREATE TABLE IF NOT EXISTS lazarus_audit.security_events (
  id              UUID        NOT NULL DEFAULT gen_random_uuid(),
  seq             BIGINT      NOT NULL,
  prev_hash       TEXT        NOT NULL,
  row_hash        TEXT        NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_type      TEXT,
  severity        TEXT,
  payload_snippet TEXT,
  blocked_reason  TEXT,
  CONSTRAINT security_events_pkey   PRIMARY KEY (id),
  CONSTRAINT security_events_seq_uk UNIQUE      (seq)
);
ALTER TABLE lazarus_audit.security_events
  OWNER TO lazarus_admin;

-- R3.3  query_audit_log
CREATE TABLE IF NOT EXISTS lazarus_audit.query_audit_log (
  id            UUID        NOT NULL DEFAULT gen_random_uuid(),
  seq           BIGINT      NOT NULL,
  prev_hash     TEXT        NOT NULL,
  row_hash      TEXT        NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  prompt        TEXT,
  validated_sql TEXT,
  status        TEXT        CONSTRAINT query_audit_log_status_ck
                              CHECK (status IN ('allowed', 'blocked')),
  duration_ms   INT,
  row_count     INT,
  CONSTRAINT query_audit_log_pkey   PRIMARY KEY (id),
  CONSTRAINT query_audit_log_seq_uk UNIQUE      (seq)
);
ALTER TABLE lazarus_audit.query_audit_log
  OWNER TO lazarus_admin;

-- Grants: INSERT for lazarus_ingestor, SELECT for lazarus_readonly.
GRANT INSERT ON
  lazarus_audit.resurrection_certificates,
  lazarus_audit.security_events,
  lazarus_audit.query_audit_log
  TO lazarus_ingestor;

GRANT SELECT ON
  lazarus_audit.resurrection_certificates,
  lazarus_audit.security_events,
  lazarus_audit.query_audit_log
  TO lazarus_readonly;

-- Revoke UPDATE, DELETE, TRUNCATE from application roles.
-- (TRUNCATE is also blocked by a trigger in Task 4; this is belt-and-braces.)
REVOKE UPDATE, DELETE ON
  lazarus_audit.resurrection_certificates,
  lazarus_audit.security_events,
  lazarus_audit.query_audit_log
  FROM lazarus_ingestor, lazarus_readonly;

-- TRUNCATE is not in the default grant set, but revoke explicitly to be safe.
REVOKE TRUNCATE ON
  lazarus_audit.resurrection_certificates,
  lazarus_audit.security_events,
  lazarus_audit.query_audit_log
  FROM lazarus_ingestor, lazarus_readonly;

-- ============================================================
-- R6.5  Health probe table
--
-- resurrected._health_probe is used by the /api/health endpoint to verify
-- that lazarus_readonly cannot write (the INSERT attempt is expected to fail).
-- Owned by lazarus_ingestor so the ingestor can manage it; lazarus_readonly
-- has no INSERT privilege, which is what the check relies on.
-- ============================================================

CREATE TABLE IF NOT EXISTS resurrected._health_probe (
  id INT
);
ALTER TABLE resurrected._health_probe
  OWNER TO lazarus_ingestor;

EOSQL

echo "init.sh: Task 2 complete — audit tables and health probe created."

# ============================================================
# Task 3 — Hash-chain trigger (R4.1–R4.5)
# ============================================================
#
# set_hash_chain() runs BEFORE INSERT on every audit table.
# It must be owned by lazarus_admin (SECURITY DEFINER) and
# SET search_path explicitly to guard against search-path attacks.

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname   "$POSTGRES_DB" \
  <<'EOSQL'

-- ============================================================
-- R4.1–R4.5  set_hash_chain trigger function
-- ============================================================

CREATE OR REPLACE FUNCTION lazarus_audit.set_hash_chain()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = lazarus_audit, pg_catalog
SET TimeZone = 'UTC'
AS $$
DECLARE
  _seq  BIGINT;
  _prev TEXT;
BEGIN
  -- R4.2  Acquire a per-table advisory lock before reading any chain state.
  -- This serialises concurrent inserts so seq is always assigned in lock order.
  PERFORM pg_advisory_xact_lock(TG_RELID::bigint);

  -- R4.3  Assign seq as MAX(seq)+1; R4.4  Read prev_hash of the highest-seq row.
  -- Both reads are inside the same EXECUTE so they see a consistent snapshot.
  EXECUTE format(
    'SELECT COALESCE(MAX(seq), 0) + 1,
            (SELECT row_hash FROM %I.%I ORDER BY seq DESC LIMIT 1)
       FROM %I.%I',
    TG_TABLE_SCHEMA, TG_TABLE_NAME,
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO _seq, _prev;

  NEW.seq       := _seq;
  NEW.prev_hash := COALESCE(_prev, 'GENESIS');

  -- R4.5  row_hash covers all business columns; seq, prev_hash and row_hash
  -- are excluded from the payload so the hash is stable under re-verification.
  -- TimeZone = 'UTC' (set above) ensures created_at renders identically here
  -- and in verify_chain(), regardless of the caller's session timezone.
  NEW.row_hash := encode(
    sha256(convert_to(
      NEW.prev_hash
      || (to_jsonb(NEW) - 'row_hash' - 'prev_hash' - 'seq')::text,
      'UTF8'
    )),
    'hex'
  );

  RETURN NEW;
END;
$$;

-- Ownership: SECURITY DEFINER functions must be owned by the role they should
-- run as.  ALTER FUNCTION resets ownership after CREATE OR REPLACE.
ALTER FUNCTION lazarus_audit.set_hash_chain()
  OWNER TO lazarus_admin;

-- R4.1  Attach BEFORE INSERT trigger to each audit table.
CREATE OR REPLACE TRIGGER trg_hash_chain_resurrection_certificates
  BEFORE INSERT ON lazarus_audit.resurrection_certificates
  FOR EACH ROW EXECUTE FUNCTION lazarus_audit.set_hash_chain();

CREATE OR REPLACE TRIGGER trg_hash_chain_security_events
  BEFORE INSERT ON lazarus_audit.security_events
  FOR EACH ROW EXECUTE FUNCTION lazarus_audit.set_hash_chain();

CREATE OR REPLACE TRIGGER trg_hash_chain_query_audit_log
  BEFORE INSERT ON lazarus_audit.query_audit_log
  FOR EACH ROW EXECUTE FUNCTION lazarus_audit.set_hash_chain();

EOSQL

echo "init.sh: Task 3 complete — hash-chain trigger created and attached."
