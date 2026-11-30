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
