# Spec 01 — Design

## Postgres setup

`backend/db/init.sh` is a bash script run as the Postgres superuser inside the Docker entrypoint. It is idempotent (`IF NOT EXISTS` and `DO $$ ... $$` guards throughout). Sequence:

1. Create roles `lazarus_admin`, `lazarus_ingestor`, `lazarus_readonly` with passwords from env.
2. Create schemas `resurrected` (owned by superuser) and `lazarus_audit` (owned by `lazarus_admin`).
3. Grant `lazarus_ingestor` USAGE and CREATE on `resurrected`; USAGE on `lazarus_audit`.
4. Set default privileges: `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA resurrected GRANT SELECT ON TABLES TO lazarus_readonly`.
5. Grant `lazarus_readonly` USAGE and SELECT on `resurrected` and `lazarus_audit`; set role parameters `default_transaction_read_only = on` and `statement_timeout = '5000ms'` via `ALTER ROLE`.
6. Create the three audit tables (owned by `lazarus_admin`) with the common UUID PK / IDENTITY seq / hash columns.
7. Grant `lazarus_ingestor` INSERT on each audit table. Revoke UPDATE, DELETE, TRUNCATE from `lazarus_ingestor` and `lazarus_readonly`.
8. Create the SECURITY DEFINER trigger function `lazarus_audit.set_hash_chain()` (owned by `lazarus_admin`).
9. Attach BEFORE INSERT triggers to each audit table.
10. Create the SECURITY DEFINER immutability function `lazarus_audit.deny_mutation()` (owned by `lazarus_admin`).
11. Attach BEFORE UPDATE OR DELETE (row) and BEFORE TRUNCATE (statement) triggers to each audit table.
12. Create `lazarus_audit.verify_chain(table_name TEXT) RETURNS BIGINT`.

There are no migration files for this initial setup. `backend/db/migrations/` is created but empty. Future changes go there, numbered from `001-`.

## Hash chain trigger

`lazarus_audit.set_hash_chain()` is called BEFORE INSERT on each audit table. Its body:

```sql
CREATE OR REPLACE FUNCTION lazarus_audit.set_hash_chain()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = lazarus_audit, pg_catalog
AS $$
DECLARE
  _prev TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(TG_RELID::bigint);
  SELECT row_hash INTO _prev
    FROM lazarus_audit.table_name   -- resolved via TG_TABLE_NAME
    ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := COALESCE(_prev, 'GENESIS');
  NEW.row_hash  := encode(
    sha256(convert_to(
      NEW.prev_hash || (to_jsonb(NEW) - 'row_hash' - 'prev_hash')::text,
      'UTF8'
    )),
    'hex'
  );
  RETURN NEW;
END;
$$;
```

Because `TG_TABLE_NAME` and `TG_RELID` are available in the trigger context, one function body handles all three tables. `pg_advisory_xact_lock` on `TG_RELID` serialises concurrent inserts per table without a full table lock.

## Append-only triggers

`lazarus_audit.deny_mutation()` raises `restrict_violation` unconditionally. It is attached as:

- `BEFORE UPDATE OR DELETE ON <table> FOR EACH ROW` — blocks row edits.
- `BEFORE TRUNCATE ON <table> FOR EACH STATEMENT` — blocks truncation.

TRUNCATE privilege is also revoked at the role level as a belt-and-braces measure.

## verify_chain

```sql
CREATE OR REPLACE FUNCTION lazarus_audit.verify_chain(table_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = lazarus_audit, pg_catalog
AS $$
DECLARE
  r         RECORD;
  expected  TEXT := 'GENESIS';
  computed  TEXT;
BEGIN
  FOR r IN
    EXECUTE format(
      'SELECT seq, prev_hash, row_hash, to_jsonb(t) - ''row_hash'' - ''prev_hash'' AS payload
         FROM lazarus_audit.%I t ORDER BY seq',
      table_name
    )
  LOOP
    IF r.prev_hash <> expected THEN RETURN r.seq; END IF;
    computed := encode(sha256(convert_to(r.prev_hash || r.payload::text, 'UTF8')), 'hex');
    IF r.row_hash <> computed THEN RETURN r.seq; END IF;
    expected := r.row_hash;
  END LOOP;
  RETURN NULL;
END;
$$;
```

## Connection pools

`backend/app/db/pools.py` creates three `asyncpg` pools at FastAPI startup (`lifespan`):

- `ingestor_pool` — connects as `lazarus_ingestor`; used by ingest and audit write paths.
- `readonly_pool` — connects as `lazarus_readonly`; used by all query paths.
- `admin_pool` — connects as `lazarus_admin`; used only by the health check, never by request handlers.

All DSNs come from `settings` (pydantic-settings, from env).

## FastAPI

`backend/app/main.py` wires:
- `lifespan` context: open/close all three pools.
- `GET /api/health` router (see below).
- Placeholder routers for later specs (import-only, no routes yet).

`backend/app/config.py` fields: `ingestor_database_url`, `readonly_database_url`, `admin_database_url`, `llm_base_url`, `llm_model`, `postgraphile_url`.

### Health check

`GET /api/health` runs all checks concurrently and returns:

```json
{
  "status": "ok",
  "pools_reachable": true,
  "readonly_cannot_write": true,
  "audit_triggers_present": true,
  "chain_intact": true,
  "postgraphile_reachable": true
}
```

- `pools_reachable`: both `ingestor_pool` and `readonly_pool` execute `SELECT 1`.
- `readonly_cannot_write`: attempt `INSERT INTO resurrected._health_probe` as `lazarus_readonly`; expect `InsufficientPrivilegeError`.
- `audit_triggers_present`: query `pg_trigger` via `admin_pool` for the expected triggers on all three audit tables.
- `chain_intact`: call `lazarus_audit.verify_chain(t)` for each audit table via `admin_pool`; all must return NULL.
- `postgraphile_reachable`: HTTP POST `{"query":"{__typename}"}` to `settings.postgraphile_url`; expect a 200 with no `errors` key.

Overall `status` is `"ok"` only if all five booleans are true.

## PostGraphile

PostGraphile v4 runs as a service in Docker Compose. Key flags:

```
--connection        $READONLY_DATABASE_URL
--owner-connection  $ADMIN_DATABASE_URL
--schema            resurrected
--watch
--disable-default-mutations
--retry-on-init-fail
--port              5000
```

The frontend Vite dev server proxies `/graphql` → `http://postgraphile:5000/graphql`.

The service `depends_on` Postgres with `condition: service_healthy`.

## Frontend scaffold

`vite.config.ts` proxy:
- `/api` → `http://backend:8000`
- `/graphql` → `http://postgraphile:5000/graphql`

`App.tsx` renders a placeholder with the project name. Tailwind is configured via `tailwind.config.js` targeting `./src/**/*.{ts,tsx}`.

## Docker Compose

Services: `postgres`, `postgraphile`, `backend`, `frontend`.

`postgres` uses `postgres:16`. The `init.sh` script is mounted to `/docker-entrypoint-initdb.d/` (runs once on first volume creation). Healthcheck: `pg_isready -U $POSTGRES_USER`.

`postgraphile` `depends_on: postgres: condition: service_healthy`.

`backend` builds from `backend/Dockerfile` (Python 3.12 slim, uvicorn `--reload`). `depends_on: postgres: condition: service_healthy`.

`frontend` builds from `frontend/Dockerfile` (Node 20 slim, `npm run dev -- --host`).

All credentials flow through `.env` → Docker Compose `env_file`.

## Kiro hooks

Two hooks as `.kiro.hook` files:

**`.kiro/hooks/parsers-verifier-tests.kiro.hook`** — fires on save of any file matching `backend/app/parsers/**` or `backend/app/verifier/**`; runs `pytest backend/tests/parsers backend/tests/verifier -q`.

**`.kiro/hooks/tasks-coverage-check.kiro.hook`** — fires on save of any `.kiro/specs/**/tasks.md`; prompt instructs Kiro to read the sibling `requirements.md`, extract every requirement ID (pattern `R\d+\.\d+`), check each appears in `tasks.md`, and report any that do not.

## Test approach

All tests in `backend/tests/test_foundation.py` use `pytest-asyncio` and raw `asyncpg` connections (not the app pools), so they are independent of FastAPI startup. Credentials come from env fixtures defined in `conftest.py`.

Permission tests assert `asyncpg.exceptions.InsufficientPrivilegeError`. Trigger-block tests assert `asyncpg.exceptions.RaiseException` or a `restrict_violation` error. The GraphQL schema tests send HTTP requests to `settings.postgraphile_url` and inspect the JSON response.

The concurrency test (R10.7) uses `asyncio.gather` with 20 coroutines each opening their own connection as `lazarus_ingestor` and inserting one row; afterwards `verify_chain` is called once via `admin_pool`.

The tamper-detection test (R10.8) uses `admin_pool` to `ALTER TABLE ... DISABLE TRIGGER ALL`, updates one `row_hash` directly, re-enables triggers, then asserts `verify_chain` returns that row's `seq`.
