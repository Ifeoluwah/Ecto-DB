# Spec 01 — Design

## Postgres setup

`backend/db/init.sh` is a bash script run as the Postgres superuser inside the Docker entrypoint. It is idempotent (uses `IF NOT EXISTS` and `DO $$ ... $$` guards throughout). Sequence:

1. Create roles `lazarus_ingestor` and `lazarus_readonly` with passwords from `$INGESTOR_PASSWORD` and `$READONLY_PASSWORD`.
2. Create schemas `resurrected` and `audit`.
3. Grant `lazarus_ingestor` USAGE on `resurrected` and `audit`; CREATE on `resurrected`.
4. Grant `lazarus_readonly` USAGE and SELECT on all tables in `resurrected` and `audit` (and default privileges for future tables).
5. Create `audit.ingest_log` and `audit.query_audit_log` as defined in R3.
6. Revoke UPDATE and DELETE on audit tables from all roles except the superuser.

There are no migration files for this initial setup. `backend/db/migrations/` is created but empty. Future schema changes go there, numbered from `001-`.

## Hash chain

Each audit INSERT is performed by a small helper function in `backend/app/db/audit.py`:

1. SELECT the `row_hash` of the most recent row (or NULL).
2. Compute `row_hash = sha256(payload_string + (prev_hash or ""))` where `payload_string` is a deterministic concatenation of the row's non-hash columns.
3. INSERT with both `prev_hash` and `row_hash` populated.

Steps 1–3 run inside a single serialisable transaction to prevent hash-chain races under concurrent inserts.

## Connection pools

`backend/app/db/pools.py` creates two `asyncpg` pools at FastAPI startup (`lifespan`):

- `ingestor_pool` — connects as `lazarus_ingestor`, used only by ingest and audit write paths.
- `readonly_pool` — connects as `lazarus_readonly`, used by all query and GraphQL paths.

Both DSNs are read from `settings.ingestor_database_url` and `settings.readonly_database_url` (pydantic-settings, from env).

## FastAPI

`backend/app/main.py` wires:
- `lifespan` context: open/close both pools.
- `GET /health` router.
- Placeholder routers for later specs (import-only, no routes yet).

`backend/app/config.py` uses `pydantic-settings` with a `.env` file source. Fields: `ingestor_database_url`, `readonly_database_url`, `llm_base_url`, `llm_model`.

## PostGraphile

PostGraphile v4 runs as a Node service in Docker (`postgraphile` image or `npx postgraphile`). Key flags:

```
--connection $READONLY_DATABASE_URL
--schema resurrected
--watch
--disable-default-mutations
--port 5000
```

The frontend Vite dev server proxies `/graphql` → `http://postgraphile:5000/graphql`.

## Frontend scaffold

Vite config (`vite.config.ts`) proxy:
- `/api` → `http://backend:8000`
- `/graphql` → `http://postgraphile:5000/graphql`

`App.tsx` renders a placeholder with the project name. Tailwind is configured via `tailwind.config.js` pointing at `./src/**/*.{ts,tsx}`.

## Docker Compose

Services: `postgres`, `postgraphile`, `backend`, `frontend`.

`postgres` uses the official `postgres:16` image. The `init.sh` script is mounted to `/docker-entrypoint-initdb.d/` so it runs once on first volume creation.

`backend` builds from `backend/Dockerfile` (Python 3.12 slim, `pip install -r requirements.txt`, `uvicorn app.main:app --reload`).

`frontend` builds from `frontend/Dockerfile` (Node 20 slim, `npm install`, `npm run dev -- --host`).

All inter-service credentials flow through `.env` → Docker Compose `env_file`.

## Kiro hooks

`.kiro/hooks/on-save-backend.json`:

```json
{
  "event": "file:save",
  "pattern": "backend/**",
  "command": "pytest backend/tests/ -q"
}
```

## Test approach

`backend/tests/test_foundation.py` uses `pytest-asyncio` and `asyncpg` directly (not the app pools) so tests are independent of the app startup sequence. Each test opens its own short-lived connection from the relevant role's DSN, taken from env.

Permission tests use `pytest.raises` around an `asyncpg` execute that attempts the forbidden operation, asserting that a `PostgresError` with the expected code is raised.
