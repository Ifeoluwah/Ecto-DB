# Spec 01 — Tasks

Work through these in order. Do not start the next task until the current one's acceptance check passes.

---

## Task 1 — Postgres roles and schemas (R1, R2)

**Files:** `backend/db/init.sh`

- [ ] Create roles `lazarus_admin`, `lazarus_ingestor`, `lazarus_readonly` (passwords from env, idempotent).
- [ ] Create schema `resurrected` (owned by superuser); grant `lazarus_ingestor` USAGE and CREATE.
- [ ] Create schema `lazarus_audit` owned by `lazarus_admin`; grant `lazarus_ingestor` USAGE.
- [ ] Set default privileges: `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA resurrected GRANT SELECT ON TABLES TO lazarus_readonly`.
- [ ] `ALTER ROLE lazarus_readonly SET default_transaction_read_only = on; ALTER ROLE lazarus_readonly SET statement_timeout = '5000ms'`.
- [ ] Grant `lazarus_readonly` USAGE on both schemas.

**Acceptance:** `\du` lists all three roles; `\dn+` shows correct ownership; a `lazarus_readonly` session shows `SHOW default_transaction_read_only` = `on` and `SHOW statement_timeout` = `5000ms`.

---

## Task 2 — Audit tables and health probe (R3, R6.5)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create `lazarus_audit.resurrection_certificates` with columns from R3.1 plus common columns (`id UUID PK`, `seq BIGINT NOT NULL UNIQUE` — no default, `prev_hash TEXT NOT NULL`, `row_hash TEXT NOT NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`). Owned by `lazarus_admin`.
- [ ] Create `lazarus_audit.security_events` per R3.2. Owned by `lazarus_admin`.
- [ ] Create `lazarus_audit.query_audit_log` per R3.3 with CHECK constraint on `status`. Owned by `lazarus_admin`.
- [ ] Grant `lazarus_ingestor` INSERT on all three tables. Grant `lazarus_readonly` SELECT on all three tables. Revoke UPDATE, DELETE, TRUNCATE from `lazarus_ingestor` and `lazarus_readonly`.
- [ ] Create table `resurrected._health_probe (id INT)` owned by `lazarus_ingestor`.

**Acceptance:** `\d+ lazarus_audit.resurrection_certificates` shows all expected columns with `seq` having no default; `\dp lazarus_audit.*` shows INSERT for `lazarus_ingestor`, SELECT for `lazarus_readonly`, no UPDATE/DELETE/TRUNCATE for any app role.

---

## Task 3 — Hash-chain trigger (R4.1–R4.5)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create SECURITY DEFINER function `lazarus_audit.set_hash_chain()` owned by `lazarus_admin`, with `SET TimeZone = 'UTC'`: acquires `pg_advisory_xact_lock(TG_RELID::bigint)`; assigns `NEW.seq` as `COALESCE(MAX(seq), 0) + 1` from the table using `EXECUTE format('... FROM %I.%I ...', TG_TABLE_SCHEMA, TG_TABLE_NAME)`; sets `NEW.prev_hash` to the `row_hash` of the highest-seq row (same dynamic query) or `'GENESIS'`; sets `NEW.row_hash` per R4.5.
- [ ] Attach BEFORE INSERT trigger using this function to each of the three audit tables.

**Acceptance:** Insert one row into each audit table as `lazarus_ingestor` without supplying `seq`, `prev_hash`, or `row_hash`; verify all three are populated, `seq` = 1, `prev_hash` = `'GENESIS'`; insert a second row and verify `seq` = 2 and `prev_hash` matches the first row's `row_hash`.

---

## Task 4 — Append-only triggers and TRUNCATE revoke (R4.6–R4.7)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create SECURITY DEFINER function `lazarus_audit.deny_mutation()` owned by `lazarus_admin`: raises `restrict_violation` unconditionally.
- [ ] Attach BEFORE UPDATE OR DELETE (FOR EACH ROW) trigger to each audit table.
- [ ] Attach BEFORE TRUNCATE (FOR EACH STATEMENT) trigger to each audit table.
- [ ] Revoke TRUNCATE at the role level from `lazarus_ingestor` and `lazarus_readonly`.

**Acceptance:** Attempting UPDATE, DELETE, or TRUNCATE on any audit table as `lazarus_ingestor` or `lazarus_readonly` raises an error.

---

## Task 5 — verify_chain function (R4.8)

**Files:** `backend/db/init.sh` (continued)

- [ ] Create `lazarus_audit.verify_chain(table_name TEXT) RETURNS BIGINT` per the design, with `SET TimeZone = 'UTC'`: validates `table_name` against the three known names (raises otherwise); iterates rows in `seq` order via dynamic `EXECUTE`; recomputes each `row_hash` using the same formula as `set_hash_chain()` with `seq` excluded from the payload; returns the first broken `seq` or NULL.
- [ ] `GRANT EXECUTE ON FUNCTION lazarus_audit.verify_chain(TEXT) TO lazarus_readonly`.

**Acceptance:** After the inserts from Task 3, `SELECT lazarus_audit.verify_chain('resurrection_certificates')` returns NULL. Calling with an unknown name raises an exception. Directly updating a `row_hash` as superuser (bypassing triggers) causes it to return the tampered row's `seq`.

---

## Task 6 — Docker Compose and .env.example (R8)

**Files:** `docker-compose.yml`, `.env.example`

- [ ] Add services: `postgres:16`, `postgraphile`, `backend`, `frontend`.
- [ ] Add Postgres healthcheck (`pg_isready -U $POSTGRES_USER`).
- [ ] Mount `backend/db/init.sh` into `/docker-entrypoint-initdb.d/`.
- [ ] Map `postgres` port `5432:5432` and `postgraphile` port `5000:5000` to localhost.
- [ ] `postgraphile` and `backend` depend on Postgres with `condition: service_healthy`.
- [ ] Wire all credentials and service URLs via env vars.
- [ ] Write `.env.example` documenting every variable including `TEST_INGESTOR_DATABASE_URL`, `TEST_READONLY_DATABASE_URL`, `TEST_SUPERUSER_DATABASE_URL`, and `TEST_POSTGRAPHILE_URL` (host-side DSNs for running pytest on the host).

**Acceptance:** `docker compose up` with `.env` populated brings all four services to running; `docker compose ps` shows no exited services; `docker compose logs postgres` shows `init.sh` completed without errors; `psql $TEST_SUPERUSER_DATABASE_URL -c '\dn'` from the host lists both schemas.

---

## Task 7 — PostGraphile service (R5)

**Files:** `docker-compose.yml` (update)

- [ ] Configure PostGraphile v4 with flags: `--connection $READONLY_DATABASE_URL`, `--owner-connection $SUPERUSER_DATABASE_URL`, `--schema resurrected`, `--watch`, `--disable-default-mutations`, `--retry-on-init-fail`, `--port 5000`.
- [ ] Add `SUPERUSER_DATABASE_URL` to `.env.example` (internal URL used by PostGraphile inside compose).

**Acceptance:** `curl -s -X POST http://localhost:5000/graphql -H 'Content-Type: application/json' -d '{"query":"{__typename}"}' | jq .` returns `{"data":{"__typename":"Query"}}` with no `errors` key; introspection shows zero mutation fields.

---

## Task 8 — FastAPI scaffold (R6)

**Files:** `backend/app/config.py`, `backend/app/db/pools.py`, `backend/app/main.py`, `backend/requirements.txt`, `backend/Dockerfile`

- [ ] `config.py`: pydantic-settings with fields `ingestor_database_url`, `readonly_database_url`, `llm_base_url`, `llm_model`, `postgraphile_url`. No admin or superuser credentials.
- [ ] `pools.py`: two `asyncpg` pools (`ingestor_pool`, `readonly_pool`), opened and closed in FastAPI `lifespan`.
- [ ] `main.py`: mount `GET /api/health`; `lifespan` wiring; placeholder imports for later-spec routers.
- [ ] Health check runs all five checks (R6.2) concurrently via the two pools only: `pools_reachable`, `readonly_cannot_write` (INSERT into `resurrected._health_probe` via `readonly_pool`, pass on `ReadOnlySQLTransactionError` or `InsufficientPrivilegeError`), `audit_triggers_present` (query `pg_trigger` via `readonly_pool`), `chain_intact` (`verify_chain` via `readonly_pool`), `postgraphile_reachable` (HTTP via `httpx`).
- [ ] Returns `{"status":"ok", ...}` only when all five pass.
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

- [ ] `conftest.py`: Hypothesis profiles `fast` (default, 50 examples) and `full` (500 examples); `asyncpg` DSN fixtures from `TEST_INGESTOR_DATABASE_URL`, `TEST_READONLY_DATABASE_URL`, `TEST_SUPERUSER_DATABASE_URL`; `TEST_POSTGRAPHILE_URL` fixture; `httpx.AsyncClient` fixture pointed at the FastAPI app via `TEST_API_URL` or the compose-mapped port.
- [ ] R10.1: `GET /api/health` → HTTP 200, all boolean fields true.
- [ ] R10.2: connections from both DSNs succeed; `readonly_pool` session `SHOW default_transaction_read_only` = `'on'`.
- [ ] R10.3: `lazarus_readonly` INSERT into `resurrected` raises `InsufficientPrivilegeError`.
- [ ] R10.4: `lazarus_ingestor` UPDATE on each audit table raises `InsufficientPrivilegeError`.
- [ ] R10.5: `lazarus_ingestor` DELETE on each audit table raises `InsufficientPrivilegeError`.
- [ ] R10.6: TRUNCATE on each audit table raises an exception for both `lazarus_ingestor` and `lazarus_readonly`.
- [ ] R10.7: 20 concurrent inserts via `asyncio.gather` (one `lazarus_ingestor` connection per coroutine) into `query_audit_log`; collect the 20 returned `id`s; afterwards assert all 20 `id`s are present in the table and `verify_chain('query_audit_log')` via a `lazarus_readonly` connection returns NULL.
- [ ] R10.8: open a superuser connection (`TEST_SUPERUSER_DATABASE_URL`); `BEGIN`; `ALTER TABLE lazarus_audit.query_audit_log DISABLE TRIGGER ALL`; `UPDATE ... SET row_hash = 'tampered' WHERE seq = <target>`; `ALTER TABLE ... ENABLE TRIGGER ALL`; assert `verify_chain('query_audit_log')` returns `<target>`; `ROLLBACK`.
- [ ] R10.9: `lazarus_ingestor` creates a table in `resurrected`; poll `TEST_POSTGRAPHILE_URL` introspection (up to 5 s, 500 ms intervals) until the type appears; confirm `lazarus_readonly` can SELECT from it.
- [ ] R10.10: PostGraphile introspection at `TEST_POSTGRAPHILE_URL` returns a schema with zero fields on the `Mutation` type (or no `Mutation` type).
- [ ] R10.11: assert no file under `backend/tests/` contains any of the literal password values from env (read the env vars in the test, search file contents).
- [ ] All tests pass with `pytest backend/tests/ -q` run from the host.

**Acceptance:** `pytest backend/tests/ -q` exits 0 from the host against a running `docker compose up` stack; no hardcoded credentials in any test file.

---

## Spec 01 done when

All task acceptance checks above pass, `pytest backend/tests/ -q` exits 0, and `GET /api/health` returns `"status": "ok"`.
