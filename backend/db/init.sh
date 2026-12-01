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
-- lazarus_ingestor also needs SELECT for RETURNING id clauses.
GRANT INSERT ON
  lazarus_audit.resurrection_certificates,
  lazarus_audit.security_events,
  lazarus_audit.query_audit_log
  TO lazarus_ingestor;

GRANT SELECT ON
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
  -- Inserts must run at READ COMMITTED (the Postgres default). REPEATABLE READ
  -- or SERIALIZABLE would cause the advisory-lock snapshot to diverge from the
  -- latest committed seq, breaking the chain under concurrent load.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION
      'audit inserts must run at READ COMMITTED; current level is: %',
      current_setting('transaction_isolation');
  END IF;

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

# ============================================================
# Task 4 — Append-only triggers and TRUNCATE revoke (R4.6–R4.7)
# ============================================================

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname   "$POSTGRES_DB" \
  <<'EOSQL'

-- ============================================================
-- R4.6  deny_mutation: blocks all UPDATE, DELETE and TRUNCATE on audit tables.
-- SECURITY DEFINER so it always has the rights it needs regardless of caller.
-- ============================================================

CREATE OR REPLACE FUNCTION lazarus_audit.deny_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = lazarus_audit, pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION
    'audit table %.% is append-only; % is not permitted',
    TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

ALTER FUNCTION lazarus_audit.deny_mutation()
  OWNER TO lazarus_admin;

-- R4.6  BEFORE UPDATE OR DELETE (row-level) — one trigger covers both ops.
CREATE OR REPLACE TRIGGER trg_deny_mutation_resurrection_certificates
  BEFORE UPDATE OR DELETE ON lazarus_audit.resurrection_certificates
  FOR EACH ROW EXECUTE FUNCTION lazarus_audit.deny_mutation();

CREATE OR REPLACE TRIGGER trg_deny_mutation_security_events
  BEFORE UPDATE OR DELETE ON lazarus_audit.security_events
  FOR EACH ROW EXECUTE FUNCTION lazarus_audit.deny_mutation();

CREATE OR REPLACE TRIGGER trg_deny_mutation_query_audit_log
  BEFORE UPDATE OR DELETE ON lazarus_audit.query_audit_log
  FOR EACH ROW EXECUTE FUNCTION lazarus_audit.deny_mutation();

-- R4.6  BEFORE TRUNCATE (statement-level).
CREATE OR REPLACE TRIGGER trg_deny_truncate_resurrection_certificates
  BEFORE TRUNCATE ON lazarus_audit.resurrection_certificates
  FOR EACH STATEMENT EXECUTE FUNCTION lazarus_audit.deny_mutation();

CREATE OR REPLACE TRIGGER trg_deny_truncate_security_events
  BEFORE TRUNCATE ON lazarus_audit.security_events
  FOR EACH STATEMENT EXECUTE FUNCTION lazarus_audit.deny_mutation();

CREATE OR REPLACE TRIGGER trg_deny_truncate_query_audit_log
  BEFORE TRUNCATE ON lazarus_audit.query_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION lazarus_audit.deny_mutation();

-- R4.7  Revoke TRUNCATE at the role level (belt-and-braces; trigger is primary).
REVOKE TRUNCATE ON
  lazarus_audit.resurrection_certificates,
  lazarus_audit.security_events,
  lazarus_audit.query_audit_log
  FROM lazarus_ingestor, lazarus_readonly;

EOSQL

echo "init.sh: Task 4 complete — append-only triggers attached, TRUNCATE revoked."

# ============================================================
# Task 5 — verify_chain function (R4.8)
# ============================================================

psql \
  -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname   "$POSTGRES_DB" \
  <<'EOSQL'

-- ============================================================
-- R4.8  verify_chain
--
-- Recomputes the hash chain for one audit table in seq order.
-- Returns the first seq where the stored row_hash does not match
-- the recomputed value, or NULL if the chain is intact.
--
-- Accepts only the three known table names; raises for any other input
-- to prevent dynamic SQL injection via the table_name argument.
--
-- SET TimeZone = 'UTC' must match set_hash_chain() so that to_jsonb()
-- renders created_at identically in both functions.
-- seq is excluded from the payload hash to match set_hash_chain().
-- ============================================================

CREATE OR REPLACE FUNCTION lazarus_audit.verify_chain(table_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = lazarus_audit, pg_catalog
SET TimeZone = 'UTC'
AS $$
DECLARE
  r        RECORD;
  expected TEXT := 'GENESIS';
  computed TEXT;
BEGIN
  IF table_name NOT IN (
      'resurrection_certificates',
      'security_events',
      'query_audit_log'
  ) THEN
    RAISE EXCEPTION 'verify_chain: unknown audit table ''%''', table_name
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR r IN
    EXECUTE format(
      'SELECT seq, prev_hash, row_hash,
              to_jsonb(t) - ''row_hash'' - ''prev_hash'' - ''seq'' AS payload
         FROM lazarus_audit.%I t
        ORDER BY seq',
      table_name
    )
  LOOP
    -- Check that this row's prev_hash matches the previous row's row_hash.
    IF r.prev_hash <> expected THEN
      RETURN r.seq;
    END IF;

    -- Recompute row_hash using the same formula as set_hash_chain().
    computed := encode(
      sha256(convert_to(r.prev_hash || r.payload::text, 'UTF8')),
      'hex'
    );

    IF r.row_hash <> computed THEN
      RETURN r.seq;
    END IF;

    expected := r.row_hash;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION lazarus_audit.verify_chain(TEXT)
  OWNER TO lazarus_admin;

-- R4.8  lazarus_readonly may call verify_chain (used by /api/health).
GRANT EXECUTE ON FUNCTION lazarus_audit.verify_chain(TEXT)
  TO lazarus_readonly;

EOSQL

echo "init.sh: Task 5 complete — verify_chain created, EXECUTE granted to lazarus_readonly."

# ============================================================
# Spec 02 addition — lazarus_meta schema
# (lazarus_ingestor cannot create schemas; superuser does it here)
# ============================================================
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'

CREATE SCHEMA IF NOT EXISTS lazarus_meta AUTHORIZATION lazarus_ingestor;
GRANT USAGE ON SCHEMA lazarus_meta TO lazarus_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA lazarus_meta
  GRANT SELECT ON TABLES TO lazarus_readonly;

EOSQL
echo "init.sh: lazarus_meta schema created."
