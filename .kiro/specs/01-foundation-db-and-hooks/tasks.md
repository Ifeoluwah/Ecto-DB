# Spec 01 — Tasks

Work through these in order. Do not start the next task until the current one's acceptance check passes.

---

## Task 1 — Postgres roles and schemas (R1, R2)

**Files:** `backend/db/init.sh`

- [ ] Create roles `lazarus_admin`, `lazarus_ingestor`, `lazarus_readonly` (passwords from env, idempotent).
- [ ] Create schema `resurrected` (owned by superuser); grant `lazarus_ingestor` USAGE and CREATE.
- [ ] Create schema `lazarus_audit` owned by `lazarus_admin`; grant `lazarus_ingestor` USAGE.
- [ ] Set default privileges: `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA resurrected GRANT SELECT ON TABLES TO lazarus_readonly`.
- [ ] Grant `lazarus_readonly` USAGE and SELECT on both schemas; `ALTER ROLE lazarus_readonly SET default_transaction_read_only = on; ALTER ROLE lazarus_readonly SET statement_timeout = '5000ms'`.

**Acceptance:** `psql` as superuser: `\du` lists all three roles; `\dn+` shows correct ownership; `SHOW default_transaction_read_only` in a `lazarus_readonly` session returns `on`; `SHOW statement_timeout` returns `5000ms`.

---

## Task 2 — Audit tables (R3)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create `lazarus_audit.resurrection_certificates` with all columns from R3.1 plus common columns (UUID PK, IDENTITY seq, prev_hash, row_hash, created_at). Owned by `lazarus_admin`.
- [ ] Create `lazarus_audit.security_events` per R3.2. Owned by `lazarus_admin`.
- [ ] Create `lazarus_audit.query_audit_log` per R3.3 with CHECK constraint on `status`. Owned by `lazarus_admin`.
- [ ] Grant `lazarus_ingestor` INSERT on all three tables. Revoke UPDATE, DELETE, TRUNCATE from `lazarus_ingestor` and `lazarus_readonly`.

**Acceptance:** `\d+ lazarus_audit.resurrection_certificates` shows all expected columns; `\dp lazarus_audit.*` shows INSERT for `lazarus_ingestor` and no UPDATE/DELETE/TRUNCATE for any app role.

---

## Task 3 — Hash-chain trigger (R4.1–R4.4)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create SECURITY DEFINER function `lazarus_audit.set_hash_chain()` owned by `lazarus_admin`: acquires `pg_advisory_xact_lock(TG_RELID)`, reads highest-seq `row_hash` (or `'GENESIS'`), sets `NEW.prev_hash` and `NEW.row_hash` per R4.3–R4.4.
- [ ] Attach BEFORE INSERT trigger using this function to each of the three audit tables.

**Acceptance:** Insert one row into each audit table (as `lazarus_ingestor`) without supplying `prev_hash` or `row_hash`; verify both columns are populated and `prev_hash` is `'GENESIS'` for the first row; insert a second row and verify `prev_hash` matches the first row's `row_hash`.

---

## Task 4 — Append-only triggers and TRUNCATE revoke (R4.5–R4.6)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create SECURITY DEFINER function `lazarus_audit.deny_mutation()` owned by `lazarus_admin`: raises `restrict_violation` unconditionally.
- [ ] Attach BEFORE UPDATE OR DELETE (FOR EACH ROW) trigger to each audit table.
- [ ] Attach BEFORE TRUNCATE (FOR EACH STATEMENT) trigger to each audit table.
- [ ] Confirm TRUNCATE is revoked at the role level from `lazarus_ingestor` and `lazarus_readonly`.

**Acceptance:** Attempting UPDATE, DELETE, or TRUNCATE on any audit table as `lazarus_ingestor` raises an error; same for `lazarus_readonly`.

---

## Task 5 — verify_chain function (R4.7)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create `lazarus_audit.verify_chain(table_name TEXT) RETURNS BIGINT` per the design: iterates rows in `seq` order, recomputes each `row_hash`, returns first broken `seq` or NULL.

**Acceptance:** After the inserts from Task 3, `SELECT lazarus_audit.verify_chain('resurrection_certificates')` returns NULL. Manually UPDATE a `row_hash` as superuser (bypassing triggers) and confirm it returns the tampered row's `seq`.

---

## Task 6 — Docker Compose and .env.example (R8)

**Files:** `docker-compose.yml`, `.env.example`

- [ ] Add services: `postgres:16`, `postgraphile`, `backend`, `frontend`.
- [ ] Add Postgres healthcheck (`pg_isready`).
- [ ] Mount `backend/db/init.sh` into `/docker-entrypoint-initdb.d/`.
- [ ] Wire all credentials and URLs via env vars; `postgraphile` and `backend` depend on Postgres with `condition: service_healthy`.
- [ ] Write `.env.example` documenting every variable: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `ADMIN_PASSWORD`, `INGESTOR_PASSWORD`, `READONLY_PASSWORD`, `LLM_BASE_URL`, `LLM_MODEL`, `POSTGRAPHILE_URL`.

**Acceptance:** `docker compose up` with `.env` populated brings all four services to running; `docker compose ps` shows no exited services; `docker compose logs postgres` shows `init.sh` completed without errors.

---

## Task 7 — PostGraphile service (R5)

**Files:** `docker-compose.yml` (update)

- [ ] Configure PostGraphile v4 with flags: `--connection $READONLY_DATABASE_URL`, `--owner-connection $ADMIN_DATABASE_URL`, `--schema resurrected`, `--watch`, `--disable-default-mutations`, `--retry-on-init-fail`, `--port 5000`.
- [ ] Service depends on Postgres with `condition: service_healthy`.

**Acceptance:** `curl -s -X POST http://localhost:5000/graphql -H 'Content-Type: application/json' -d '{"query":"{__typename}"}' | jq .` returns `{"data":{"__typename":"Query"}}` with no `errors` key; introspection shows zero mutation fields.

---

## Task 8 — FastAPI scaffold (R6)

**Files:** `backend/app/config.py`, `backend/app/db/pools.py`, `backend/app/main.py`, `backend/requirements.txt`, `backend/Dockerfile`

- [ ] `config.py`: pydantic-settings with fields `ingestor_database_url`, `readonly_database_url`, `admin_database_url`, `llm_base_url`, `llm_model`, `postgraphile_url`.
- [ ] `pools.py`: three `asyncpg` pools (`ingestor_pool`, `readonly_pool`, `admin_pool`), opened and closed in FastAPI `lifespan`.
- [ ] `main.py`: mount `GET /api/health`; `lifespan` wiring; placeholder imports for later-spec routers.
- [ ] Health check runs all five checks (R6.2) concurrently; returns `{"status":"ok", ...}` only when all pass.
- [ ] `requirements.txt`: `fastapi`, `uvicorn[standard]`, `asyncpg`, `pydantic-settings`, `httpx`.
- [ ] `Dockerfile`: Python 3.12 slim base, install requirements, run uvicorn with `--reload`.

**Acceptance:** `GET /api/health` through Docker Compose returns HTTP 200 and `"status": "ok"` with all five boolean fields true.

---

## Task 9 — React scaffold (R7)

**Files:** `frontend/src/App.tsx`, `frontend/src/main.tsx`, `frontend/vite.config.ts`, `frontend/tailwind.config.js`, `frontend/package.json`, `frontend/Dockerfile`

- [ ] Vite + React + TypeScript + Tailwind project.
- [ ] `vite.config.ts` proxies `/api` → FastAPI and `/graphql` → PostGraphile.
- [ ] Home page renders the project name without errors.
- [ ] `Dockerfile`: Node 20 slim, `npm install`, `npm run dev -- --host`.

**Acceptance:** `npm run build` exits 0; dev server renders home page; browser console has no errors; `/api/health` and `/graphql` are reachable through the proxy.

---

## Task 10 — Kiro hooks (R9)

**Files:** `.kiro/hooks/parsers-verifier-tests.kiro.hook`, `.kiro/hooks/tasks-coverage-check.kiro.hook`

- [ ] `parsers-verifier-tests.kiro.hook`: file-save hook matching `backend/app/parsers/**` and `backend/app/verifier/**`; runs `pytest backend/tests/parsers backend/tests/verifier -q`.
- [ ] `tasks-coverage-check.kiro.hook`: file-save hook matching `.kiro/specs/**/tasks.md`; prompt instructs Kiro to read the sibling `requirements.md`, extract all IDs matching `R\d+\.\d+`, check each appears in `tasks.md`, and report uncovered IDs.

**Acceptance:** Saving a file under `backend/app/parsers/` triggers the test hook and surfaces pytest output. Saving `tasks.md` with a missing requirement reference triggers the coverage hook and names the missing ID.

---

## Task 11 — Foundation tests (R10)

**Files:** `backend/tests/conftest.py`, `backend/tests/test_foundation.py`

- [ ] `conftest.py`: Hypothesis profiles `fast` (default, 50 examples) and `full` (500 examples); `asyncpg` DSN fixtures for each role from env; `httpx.AsyncClient` fixture pointed at the FastAPI app.
- [ ] R10.1: `GET /api/health` → HTTP 200, all boolean fields true.
- [ ] R10.2: `ingestor_pool` and `readonly_pool` connect; `readonly_pool` session `SHOW default_transaction_read_only` = `'on'`.
- [ ] R10.3: `lazarus_readonly` INSERT into `resurrected` raises `InsufficientPrivilegeError`.
- [ ] R10.4: `lazarus_ingestor` UPDATE on each audit table raises `InsufficientPrivilegeError`.
- [ ] R10.5: `lazarus_ingestor` DELETE on each audit table raises `InsufficientPrivilegeError`.
- [ ] R10.6: TRUNCATE on each audit table raises an exception for both `lazarus_ingestor` and `lazarus_readonly`.
- [ ] R10.7: 20 concurrent inserts (via `asyncio.gather`, one connection per coroutine as `lazarus_ingestor`) into `query_audit_log`; afterwards `verify_chain('query_audit_log')` via `admin_pool` returns NULL and row count is exactly 20.
- [ ] R10.8: via `admin_pool`, `ALTER TABLE lazarus_audit.query_audit_log DISABLE TRIGGER ALL`; UPDATE one `row_hash` to `'tampered'`; re-enable triggers; assert `verify_chain('query_audit_log')` returns that row's `seq`.
- [ ] R10.9: `lazarus_ingestor` creates a table in `resurrected`; poll PostGraphile introspection (up to 5 s) until the table appears; confirm `lazarus_readonly` can SELECT from it.
- [ ] R10.10: PostGraphile introspection returns a schema with zero fields on the `Mutation` type (or no `Mutation` type at all).
- [ ] R10.11: Confirm no test file contains a hardcoded password or DSN string (grep in CI or as a test assertion).
- [ ] All tests pass with `pytest backend/tests/ -q`.

**Acceptance:** `pytest backend/tests/ -q` exits 0 from a running `docker compose up` stack; no hardcoded credentials in any test file.

---

## Spec 01 done when

All task acceptance checks above pass, `pytest backend/tests/ -q` exits 0, and `GET /api/health` returns `"status": "ok"`.
