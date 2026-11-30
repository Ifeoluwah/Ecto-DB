# Spec 01 — Design

## Postgres setup

`backend/db/init.sh` is a bash script run as the Postgres superuser inside the Docker entrypoint. It is idempotent (`IF NOT EXISTS` and `DO $$ ... $$` guards throughout). Sequence:

1. Create roles `lazarus_admin`, `lazarus_ingestor`, `lazarus_readonly` with passwords from env.
2. Create schema `resurrected` (owned by superuser); grant `lazarus_ingestor` USAGE and CREATE.
3. Create schema `lazarus_audit` owned by `lazarus_admin`; grant `lazarus_ingestor` USAGE.
4. Set default privileges: `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA resurrected GRANT SELECT ON TABLES TO lazarus_readonly`.
5. Grant `lazarus_readonly` USAGE and SELECT on `resurrected` and `lazarus_audit`; `ALTER ROLE lazarus_readonly SET default_transaction_read_only = on; ALTER ROLE lazarus_readonly SET statement_timeout = '5000ms'`.
6. Grant `lazarus_readonly` USAGE on `lazarus_audit` and SELECT on all audit tables.
7. Create the three audit tables (owned by `lazarus_admin`) with the common columns: `id UUID PK`, `seq BIGINT NOT NULL UNIQUE` (no default — assigned by trigger), `prev_hash TEXT NOT NULL`, `row_hash TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
8. Grant `lazarus_ingestor` INSERT on each audit table. Revoke UPDATE, DELETE, TRUNCATE from `lazarus_ingestor` and `lazarus_readonly`.
9. Create table `resurrected._health_probe (id INT)` owned by `lazarus_ingestor` (used by the health check write test).
10. Create SECURITY DEFINER function `lazarus_audit.set_hash_chain()` owned by `lazarus_admin`.
11. Attach BEFORE INSERT triggers to each audit table.
12. Create SECURITY DEFINER function `lazarus_audit.deny_mutation()` owned by `lazarus_admin`.
13. Attach BEFORE UPDATE OR DELETE (row) and BEFORE TRUNCATE (statement) triggers to each audit table.
14. Create `lazarus_audit.verify_chain(table_name TEXT) RETURNS BIGINT`; grant EXECUTE to `lazarus_readonly`.

There are no migration files for this initial setup. `backend/db/migrations/` is created but empty. Future changes go there, numbered from `001-`.

## Hash chain trigger

`lazarus_audit.set_hash_chain()` is called BEFORE INSERT on each audit table. The advisory lock is acquired before any read, so `seq` assignment, `prev_hash` lookup, and `row_hash` computation are all serialised per table under the same lock.

```sql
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
  PERFORM pg_advisory_xact_lock(TG_RELID::bigint);

  EXECUTE format(
    'SELECT COALESCE(MAX(seq), 0) + 1, (SELECT row_hash FROM %I.%I ORDER BY seq DESC LIMIT 1)
       FROM %I.%I',
    TG_TABLE_SCHEMA, TG_TABLE_NAME,
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO _seq, _prev;

  NEW.seq      := _seq;
  NEW.prev_hash := COALESCE(_prev, 'GENESIS');
  NEW.row_hash  := encode(
    sha256(convert_to(
      NEW.prev_hash || (to_jsonb(NEW) - 'row_hash' - 'prev_hash' - 'seq')::text,
      'UTF8'
    )),
    'hex'
  );
  RETURN NEW;
END;
$$;
```

`TG_RELID` is the table OID; using it as the advisory lock key means the lock is per-table. Because `seq` is assigned inside the lock (not by a database sequence before the lock), rows are always chained in the order the lock was granted, with no out-of-order `seq` values.

## Append-only triggers

`lazarus_audit.deny_mutation()` raises `restrict_violation` unconditionally. It is attached as:

- `BEFORE UPDATE OR DELETE ON <table> FOR EACH ROW` — blocks row edits.
- `BEFORE TRUNCATE ON <table> FOR EACH STATEMENT` — blocks truncation.

TRUNCATE privilege is also revoked at the role level.

## verify_chain

```sql
CREATE OR REPLACE FUNCTION lazarus_audit.verify_chain(table_name TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = lazarus_audit, pg_catalog
SET TimeZone = 'UTC'
AS $$
DECLARE
  r         RECORD;
  expected  TEXT := 'GENESIS';
  computed  TEXT;
BEGIN
  IF table_name NOT IN ('resurrection_certificates', 'security_events', 'query_audit_log') THEN
    RAISE EXCEPTION 'verify_chain: unknown audit table %', table_name;
  END IF;

  FOR r IN
    EXECUTE format(
      'SELECT seq, prev_hash, row_hash,
              to_jsonb(t) - ''row_hash'' - ''prev_hash'' - ''seq'' AS payload
         FROM lazarus_audit.%I t ORDER BY seq',
      table_name
    )
  LOOP
    IF r.prev_hash <> expected THEN RETURN r.seq; END IF;
    computed := encode(
      sha256(convert_to(r.prev_hash || r.payload::text, 'UTF8')),
      'hex'
    );
    IF r.row_hash <> computed THEN RETURN r.seq; END IF;
    expected := r.row_hash;
  END LOOP;
  RETURN NULL;
END;
$$;

GRANT EXECUTE ON FUNCTION lazarus_audit.verify_chain(TEXT) TO lazarus_readonly;
```

`SET TimeZone = 'UTC'` matches the setting in `set_hash_chain()` so `to_jsonb()` renders `created_at` identically in both functions regardless of the caller's session timezone. `seq` is excluded from the payload hash in both functions so the hash depends only on the business columns and the chain link.

## Connection pools

`backend/app/db/pools.py` creates two `asyncpg` pools at FastAPI startup (`lifespan`):

- `ingestor_pool` — connects as `lazarus_ingestor`; used by ingest and audit write paths.
- `readonly_pool` — connects as `lazarus_readonly`; used by all query paths and all health check DB operations.

The FastAPI app holds no admin or superuser credentials. Both DSNs come from `settings` (pydantic-settings, from env).

## FastAPI

`backend/app/main.py` wires:
- `lifespan` context: open/close both pools.
- `GET /api/health` router (see below).
- Placeholder routers for later specs (import-only, no routes yet).

`backend/app/config.py` fields: `ingestor_database_url`, `readonly_database_url`, `llm_base_url`, `llm_model`, `postgraphile_url`.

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

- `pools_reachable`: `ingestor_pool` and `readonly_pool` each execute `SELECT 1`.
- `readonly_cannot_write`: attempt `INSERT INTO resurrected._health_probe (id) VALUES (1)` via `readonly_pool`; pass on `ReadOnlySQLTransactionError` or `InsufficientPrivilegeError`.
- `audit_triggers_present`: query `pg_trigger` joined to `pg_class` via `readonly_pool`; check that the expected INSERT, UPDATE/DELETE, and TRUNCATE triggers exist on all three audit tables.
- `chain_intact`: call `lazarus_audit.verify_chain(t)` via `readonly_pool` for each of the three audit tables; all must return NULL.
- `postgraphile_reachable`: HTTP POST `{"query":"{__typename}"}` to `settings.postgraphile_url`; expect HTTP 200 with no `errors` key.

Overall `status` is `"ok"` only if all five booleans are true.

## PostGraphile

PostGraphile v4 runs as a service in Docker Compose. Key flags:

```
--connection        $READONLY_DATABASE_URL
--owner-connection  $SUPERUSER_DATABASE_URL
--schema            resurrected
--watch
--disable-default-mutations
--retry-on-init-fail
--port              5000
```

`--owner-connection` uses the Postgres superuser DSN (`$SUPERUSER_DATABASE_URL`) because PostGraphile's `--watch` mode creates event triggers that require superuser. `lazarus_admin` owns the audit objects but is not a superuser and cannot create event triggers.

The frontend Vite dev server proxies `/graphql` → `http://postgraphile:5000/graphql`.

The service `depends_on` Postgres with `condition: service_healthy`.

## Frontend scaffold

`vite.config.ts` proxy:
- `/api` → `http://backend:8000`
- `/graphql` → `http://postgraphile:5000/graphql`

`App.tsx` renders a placeholder with the project name. Tailwind is configured via `tailwind.config.js` targeting `./src/**/*.{ts,tsx}`.

## Docker Compose

Services: `postgres`, `postgraphile`, `backend`, `frontend`.

`postgres` uses `postgres:16`. The `init.sh` script is mounted to `/docker-entrypoint-initdb.d/` (runs once on first volume creation). Healthcheck: `pg_isready -U $POSTGRES_USER`. Ports: `5432:5432` mapped to localhost.

`postgraphile` `depends_on: postgres: condition: service_healthy`. Ports: `5000:5000` mapped to localhost.

`backend` builds from `backend/Dockerfile` (Python 3.12 slim, uvicorn `--reload`). `depends_on: postgres: condition: service_healthy`.

`frontend` builds from `frontend/Dockerfile` (Node 20 slim, `npm run dev -- --host`).

All credentials flow through `.env` → Docker Compose `env_file`.

## .env.example

Includes all runtime variables plus host-side test variables:

```
# Postgres superuser (Docker Compose internal use and PostGraphile --owner-connection)
POSTGRES_USER=
POSTGRES_PASSWORD=
POSTGRES_DB=

# Application role passwords
ADMIN_PASSWORD=        # lazarus_admin (init.sh only)
INGESTOR_PASSWORD=
READONLY_PASSWORD=

# LLM
LLM_BASE_URL=
LLM_MODEL=

# Internal service URLs (used by backend and compose)
POSTGRAPHILE_URL=http://postgraphile:5000/graphql

# Host-side test DSNs (used by pytest running on the host)
TEST_INGESTOR_DATABASE_URL=postgresql://lazarus_ingestor:...@localhost:5432/...
TEST_READONLY_DATABASE_URL=postgresql://lazarus_readonly:...@localhost:5432/...
TEST_SUPERUSER_DATABASE_URL=postgresql://postgres:...@localhost:5432/...
TEST_POSTGRAPHILE_URL=http://localhost:5000/graphql
```

## Kiro hooks

Two hooks as `.kiro.hook` files:

**`.kiro/hooks/parsers-verifier-tests.kiro.hook`** — fires on save of any file matching `backend/app/parsers/**` or `backend/app/verifier/**`; runs `pytest backend/tests/parsers backend/tests/verifier -q`.

**`.kiro/hooks/tasks-coverage-check.kiro.hook`** — fires on save of any `.kiro/specs/**/tasks.md`; prompt instructs Kiro to read the sibling `requirements.md`, extract every requirement ID (pattern `R\d+\.\d+`), check each appears in `tasks.md`, and report any that do not.

## Test approach

All tests in `backend/tests/test_foundation.py` use `pytest-asyncio` and raw `asyncpg` connections opened to `localhost:5432` (port-mapped by Docker Compose), so they run entirely from the host without entering containers. Credentials come from `TEST_*_DATABASE_URL` env fixtures in `conftest.py`.

Permission tests assert `asyncpg.exceptions.InsufficientPrivilegeError`. Trigger-block tests assert `asyncpg.exceptions.RaiseException` or `restrict_violation`. GraphQL tests send HTTP requests to `TEST_POSTGRAPHILE_URL`.

The concurrency test (R10.7) uses `asyncio.gather` with 20 coroutines, each opening its own `lazarus_ingestor` connection and inserting one row. After all complete, `verify_chain` is called via a `lazarus_readonly` connection and all 20 inserted `id`s are verified present.

The tamper-detection test (R10.8) opens a superuser connection (`TEST_SUPERUSER_DATABASE_URL`), starts a transaction, disables triggers with `ALTER TABLE ... DISABLE TRIGGER ALL`, updates one row's `row_hash` to `'tampered'`, re-enables triggers, asserts `verify_chain` returns that row's `seq`, then issues `ROLLBACK` so the real chain is not modified.
