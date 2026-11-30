# Spec 01 — Tasks

Work through these in order. Do not start the next task until the current one's acceptance check passes.

---

## Task 1 — Postgres init script

**Files:** `backend/db/init.sh`

- [ ] Create roles `lazarus_ingestor` and `lazarus_readonly` (passwords from env, idempotent).
- [ ] Create schemas `resurrected` and `audit`.
- [ ] Grant correct permissions per R1 and R2.
- [ ] Create `audit.ingest_log` with hash-chain columns per R3.1 and R3.3.
- [ ] Create `audit.query_audit_log` with hash-chain columns per R3.2 and R3.3.
- [ ] Revoke UPDATE and DELETE on both audit tables from all non-superuser roles.

**Acceptance:** `psql` as superuser lists both roles, both schemas, both tables; `\dp audit.*` shows no UPDATE/DELETE for `lazarus_ingestor`.

---

## Task 2 — Docker Compose + .env.example

**Files:** `docker-compose.yml`, `.env.example`

- [ ] Add services: `postgres` (16), `postgraphile`, `backend`, `frontend`.
- [ ] Mount `backend/db/init.sh` into `postgres` initdb directory.
- [ ] Wire all credentials and URLs via env vars.
- [ ] Write `.env.example` documenting every variable.

**Acceptance:** `docker compose up` (with `.env` populated) brings all four services healthy; `docker compose ps` shows no exited services.

---

## Task 3 — FastAPI scaffold

**Files:** `backend/app/config.py`, `backend/app/db/pools.py`, `backend/app/main.py`, `backend/requirements.txt`

- [ ] `config.py`: pydantic-settings with `ingestor_database_url`, `readonly_database_url`, `llm_base_url`, `llm_model`.
- [ ] `pools.py`: two `asyncpg` pools, opened in FastAPI `lifespan`.
- [ ] `main.py`: `GET /health` returning `{"status": "ok"}`; lifespan wiring.
- [ ] `requirements.txt`: `fastapi`, `uvicorn[standard]`, `asyncpg`, `pydantic-settings`.

**Acceptance:** `GET /health` returns HTTP 200 `{"status":"ok"}` both locally and through Docker Compose.

---

## Task 4 — React scaffold

**Files:** `frontend/src/App.tsx`, `frontend/src/main.tsx`, `frontend/vite.config.ts`, `frontend/tailwind.config.js`, `frontend/package.json`

- [ ] Vite + React + TypeScript + Tailwind project.
- [ ] Proxy `/api` → FastAPI, `/graphql` → PostGraphile in `vite.config.ts`.
- [ ] Home page renders the project name without error.

**Acceptance:** `npm run build` exits 0; dev server renders home page; browser console has no errors.

---

## Task 5 — PostGraphile service

**Files:** `docker-compose.yml` (update), PostGraphile service config

- [ ] PostGraphile v4 starts against `lazarus_readonly`, schema `resurrected`, watch mode, mutations disabled.
- [ ] GraphQL endpoint reachable at `http://localhost:5000/graphql` (or proxied via frontend).

**Acceptance:** `curl http://localhost:5000/graphql -d '{"query":"{__typename}"}' -H 'Content-Type: application/json'` returns a valid GraphQL response.

---

## Task 6 — Kiro hooks

**Files:** `.kiro/hooks/on-save-backend.json`

- [ ] File-save hook runs `pytest backend/tests/ -q` when any file under `backend/` is saved.

**Acceptance:** Saving a backend file triggers the hook and pytest output appears.

---

## Task 7 — Foundation tests

**Files:** `backend/tests/conftest.py`, `backend/tests/test_foundation.py`

- [ ] `conftest.py`: Hypothesis profiles `fast` (default, 50 examples) and `full` (500 examples); asyncpg DSN fixtures from env.
- [ ] Test: `GET /health` → 200 and `{"status":"ok"}`.
- [ ] Test: `ingestor_pool` connects and can INSERT into `audit.ingest_log`.
- [ ] Test: `readonly_pool` connects and can SELECT from `audit.ingest_log`.
- [ ] Test: `lazarus_readonly` INSERT into `resurrected` raises `InsufficientPrivilegeError`.
- [ ] Test: `lazarus_ingestor` UPDATE on `audit.ingest_log` raises `InsufficientPrivilegeError`.
- [ ] Test: `lazarus_ingestor` DELETE on `audit.ingest_log` raises `InsufficientPrivilegeError`.
- [ ] All tests pass with `pytest backend/tests/ -q`.

**Acceptance:** `pytest backend/tests/ -q` exits 0 with all tests passing; no hardcoded credentials anywhere in the test files.

---

## Spec 01 done when

All task acceptance checks above pass and `pytest backend/tests/ -q` exits 0 from a clean `docker compose up`.
