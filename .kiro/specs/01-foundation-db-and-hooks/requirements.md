# Spec 01 — Foundation: DB, GraphQL and Hooks

## Overview

Establish the structural foundation the remaining specs build on: Postgres roles and schemas, append-only hash-chained audit tables enforced entirely in the database, a read-only PostGraphile v4 GraphQL API, a minimal FastAPI + React scaffold, and Kiro hooks.

Nothing in this spec loads DBF data or runs queries. It exists so that every later spec starts from a verified, running baseline.

---

### R1 — Postgres roles

| ID | Requirement |
|----|-------------|
| R1.1 | A role `lazarus_admin` exists. It owns the `lazarus_audit` schema, all audit tables, all trigger functions, and the PostGraphile watch fixtures. It is never used by the app at runtime; its password is only needed during `init.sh`. |
| R1.2 | A role `lazarus_ingestor` exists. It may CREATE tables and INSERT rows in the `resurrected` schema and INSERT rows into audit tables. It may not UPDATE, DELETE, or TRUNCATE any audit table. |
| R1.3 | A role `lazarus_readonly` exists. It has SELECT on all tables in `resurrected` and `lazarus_audit` schemas. Its session defaults are `default_transaction_read_only = on` and `statement_timeout = '5000ms'`. It has no other permissions. |
| R1.4 | Default privileges are set so that any table `lazarus_ingestor` creates in `resurrected` is immediately SELECT-able by `lazarus_readonly`, without further GRANT: `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA resurrected GRANT SELECT ON TABLES TO lazarus_readonly`. |
| R1.5 | Role passwords are read from environment variables and are never hardcoded. |
| R1.6 | The Postgres superuser (used only by `init.sh`) is not used at runtime. |

---

### R2 — Schemas

| ID | Requirement |
|----|-------------|
| R2.1 | A schema `resurrected` holds tables created during DBF ingest (later specs). Owned by the superuser; `lazarus_ingestor` has USAGE and CREATE. |
| R2.2 | A schema `lazarus_audit` holds the audit tables, trigger functions, and `verify_chain`. Owned by `lazarus_admin`. |
| R2.3 | Both schemas are created by `backend/db/init.sh`. |

---

### R3 — Audit tables

All three audit tables share this common structure:

- `id` UUID PRIMARY KEY (default `gen_random_uuid()`)
- `seq` BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE
- `prev_hash` TEXT NOT NULL
- `row_hash` TEXT NOT NULL
- `created_at` TIMESTAMPTZ NOT NULL DEFAULT now()

Owned by `lazarus_admin`. `lazarus_ingestor` has INSERT only. No application role has UPDATE, DELETE, or TRUNCATE.

| ID | Requirement |
|----|-------------|
| R3.1 | Table `lazarus_audit.resurrection_certificates`: columns `source_filename TEXT`, `source_sha256 TEXT`, `target_table TEXT`, `header_record_count BIGINT`, `loaded_record_count BIGINT`, `normalised_table_checksum TEXT`, `round_trip_verified BOOLEAN`, `property_test_example_count INT`; plus the common columns above. |
| R3.2 | Table `lazarus_audit.security_events`: columns `event_type TEXT`, `severity TEXT`, `payload_snippet TEXT`, `blocked_reason TEXT`; plus the common columns above. |
| R3.3 | Table `lazarus_audit.query_audit_log`: columns `prompt TEXT`, `validated_sql TEXT`, `status TEXT CHECK (status IN ('allowed','blocked'))`, `duration_ms INT`, `row_count INT`; plus the common columns above. |

---

### R4 — Hash chain (database-enforced)

| ID | Requirement |
|----|-------------|
| R4.1 | A BEFORE INSERT trigger on each audit table sets `prev_hash` and `row_hash` automatically; the INSERT caller supplies neither. |
| R4.2 | The trigger function is SECURITY DEFINER, owned by `lazarus_admin`. It acquires `pg_advisory_xact_lock(table_oid)` before reading the previous row, so concurrent inserts produce a linear chain without gaps. |
| R4.3 | `prev_hash` is set to the `row_hash` of the row with the highest `seq` in the same table, or the string `'GENESIS'` if the table is empty. |
| R4.4 | `row_hash` is computed as: `encode(sha256(convert_to(prev_hash \|\| (to_jsonb(NEW) - 'row_hash' - 'prev_hash')::text, 'UTF8')), 'hex')`. |
| R4.5 | A BEFORE UPDATE OR DELETE (row-level) trigger and a BEFORE TRUNCATE (statement-level) trigger on each audit table always raise an exception, making audit rows immutable. |
| R4.6 | TRUNCATE on audit tables is revoked from all application roles (`lazarus_ingestor`, `lazarus_readonly`). |
| R4.7 | Function `lazarus_audit.verify_chain(table_name TEXT) RETURNS BIGINT` recomputes the chain in `seq` order and returns the first `seq` where the stored `row_hash` does not match the recomputed value, or NULL if the chain is intact. |

---

### R5 — PostGraphile v4

| ID | Requirement |
|----|-------------|
| R5.1 | PostGraphile v4 runs in watch mode against the `resurrected` schema. |
| R5.2 | The GraphQL endpoint is read-only: default mutations are disabled. |
| R5.3 | PostGraphile uses `--connection` as `lazarus_readonly` and `--owner-connection` as `lazarus_admin`. |
| R5.4 | The `--retry-on-init-fail` flag is set so PostGraphile retries if Postgres is not yet ready. |
| R5.5 | The PostGraphile service `depends_on` the Postgres service with `condition: service_healthy`. |
| R5.6 | The endpoint is reachable at `/graphql` (proxied through the frontend dev server). |

---

### R6 — FastAPI scaffold

| ID | Requirement |
|----|-------------|
| R6.1 | A FastAPI app exists at `backend/app/main.py` and starts without error. |
| R6.2 | `GET /api/health` returns a JSON object reporting: both pools reachable, `lazarus_readonly` cannot write (checked live against the DB), all three audit tables have their triggers present, `lazarus_audit.verify_chain` returns NULL for all three audit tables, and PostGraphile is reachable. All checks are boolean fields; overall `status` is `"ok"` only if all pass. |
| R6.3 | App configuration (`ingestor_database_url`, `readonly_database_url`, `admin_database_url`, `llm_base_url`, `llm_model`, `postgraphile_url`) is managed via pydantic-settings in `backend/app/config.py`, reading from environment variables. |
| R6.4 | Three connection pools are initialised at startup: `ingestor_pool`, `readonly_pool`, `admin_pool` (the last used only by the health check and never by request handlers). |

---

### R7 — React scaffold

| ID | Requirement |
|----|-------------|
| R7.1 | A Vite + React + TypeScript + Tailwind app exists at `frontend/` and builds without error. |
| R7.2 | The dev server proxies `/api` to FastAPI and `/graphql` to PostGraphile. |
| R7.3 | The home page renders without error (placeholder content is fine). |

---

### R8 — Docker Compose

| ID | Requirement |
|----|-------------|
| R8.1 | `docker-compose.yml` starts Postgres 16, PostGraphile, FastAPI and the frontend dev server. |
| R8.2 | Postgres has a healthcheck so dependent services wait for it to be ready. |
| R8.3 | Postgres runs `backend/db/init.sh` on first start to create roles, schemas, tables, trigger functions, and append-only triggers. |
| R8.4 | All secrets are supplied via `.env`; `.env.example` lists every required variable with a description. |
| R8.5 | `docker compose up` from a clean checkout (with `.env` populated) brings the full stack to a healthy state and `GET /api/health` returns `"status": "ok"`. |

---

### R9 — Kiro hooks

| ID | Requirement |
|----|-------------|
| R9.1 | Hooks are defined as `.kiro.hook` files in `.kiro/hooks/`, not as custom JSON. |
| R9.2 | A file-save hook on `backend/app/parsers/**` and `backend/app/verifier/**` runs `pytest backend/tests/parsers backend/tests/verifier -q` and surfaces failures. |
| R9.3 | A file-save hook on `.kiro/specs/**/tasks.md` checks that every requirement ID in the corresponding `requirements.md` is referenced by at least one task, and reports any uncovered IDs. |

---

### R10 — Tests

| ID | Requirement |
|----|-------------|
| R10.1 | `GET /api/health` returns HTTP 200 and all boolean fields true. |
| R10.2 | Both `ingestor_pool` and `readonly_pool` connect successfully; `readonly_pool` connection has `default_transaction_read_only = on`. |
| R10.3 | `lazarus_readonly` INSERT into `resurrected` raises `InsufficientPrivilegeError`. |
| R10.4 | `lazarus_ingestor` UPDATE on any audit table raises `InsufficientPrivilegeError`. |
| R10.5 | `lazarus_ingestor` DELETE on any audit table raises `InsufficientPrivilegeError`. |
| R10.6 | TRUNCATE on any audit table raises an exception for every application role (`lazarus_ingestor`, `lazarus_readonly`). |
| R10.7 | 20 concurrent inserts into one audit table (via `asyncio.gather`) produce exactly 20 rows with an unbroken hash chain (`verify_chain` returns NULL). |
| R10.8 | Disabling the triggers on an audit table as `lazarus_admin`, manually editing a row's `row_hash`, re-enabling the triggers, then calling `verify_chain` returns the `seq` of the edited row (not NULL). |
| R10.9 | A table created by `lazarus_ingestor` in `resurrected` appears in the PostGraphile GraphQL schema without a PostGraphile restart, and is SELECT-able by `lazarus_readonly`. |
| R10.10 | The PostGraphile GraphQL schema exposes zero mutations. |
| R10.11 | No test uses hardcoded passwords or connection strings; all credentials are read from environment variables. |
