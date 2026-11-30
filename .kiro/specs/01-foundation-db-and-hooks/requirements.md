# Spec 01 — Foundation: DB, GraphQL and Hooks

## Overview

Establish the structural foundation the remaining specs build on: Postgres roles and schemas, append-only hash-chained audit tables, a read-only PostGraphile v4 GraphQL API, a minimal FastAPI + React scaffold, and Kiro hooks.

Nothing in this spec loads DBF data or runs queries. It exists so that every later spec starts from a verified, running baseline.

## Requirements

### R1 — Postgres roles

| ID | Requirement |
|----|-------------|
| R1.1 | A role `lazarus_ingestor` exists. It may CREATE tables and INSERT rows in the `resurrected` schema and INSERT rows into audit tables. It may not UPDATE or DELETE audit rows. |
| R1.2 | A role `lazarus_readonly` exists. It has SELECT on all tables in `resurrected` and `audit` schemas and no other permissions. |
| R1.3 | Role passwords are read from environment variables; they are never hardcoded. |
| R1.4 | The application superuser (used only by `init.sh`) is separate from both roles above and is not used at runtime. |

### R2 — Schemas

| ID | Requirement |
|----|-------------|
| R2.1 | A schema `resurrected` holds tables created during DBF ingest (later specs). |
| R2.2 | A schema `audit` holds the audit tables below. |
| R2.3 | Both schemas are created by `backend/db/init.sh` and owned by the superuser. |

### R3 — Audit tables

| ID | Requirement |
|----|-------------|
| R3.1 | Table `audit.ingest_log` records each file ingest: `id` (bigserial PK), `file_name`, `record_count`, `sha256_checksum`, `ingested_at` (timestamptz, default now()), `prev_hash` (text), `row_hash` (text). |
| R3.2 | Table `audit.query_audit_log` records each query execution: `id` (bigserial PK), `question` (text), `generated_sql` (text), `executed_at` (timestamptz, default now()), `prev_hash` (text), `row_hash` (text). |
| R3.3 | `row_hash` for each row is SHA-256 over the row's payload columns concatenated with `prev_hash`. `prev_hash` is the `row_hash` of the immediately preceding row in the same table (NULL for the first row). This forms a hash chain. |
| R3.4 | `lazarus_ingestor` may INSERT into both audit tables. No role may UPDATE or DELETE audit rows. |

### R4 — PostGraphile v4

| ID | Requirement |
|----|-------------|
| R4.1 | PostGraphile v4 runs in watch mode against the `resurrected` schema. |
| R4.2 | The GraphQL endpoint is read-only: mutations are disabled. |
| R4.3 | PostGraphile connects as `lazarus_readonly`. |
| R4.4 | The endpoint is reachable at `/graphql` (proxied through or directly served). |

### R5 — FastAPI scaffold

| ID | Requirement |
|----|-------------|
| R5.1 | A FastAPI app exists at `backend/app/main.py` and starts without error. |
| R5.2 | `GET /health` returns `{"status": "ok"}`. |
| R5.3 | App configuration (DB URLs for each role, `LLM_BASE_URL`, `LLM_MODEL`) is managed via pydantic-settings in `backend/app/config.py`, reading from environment variables. |
| R5.4 | Two connection pools are initialised at startup: one for `lazarus_ingestor`, one for `lazarus_readonly`. |

### R6 — React scaffold

| ID | Requirement |
|----|-------------|
| R6.1 | A Vite + React + TypeScript + Tailwind app exists at `frontend/` and builds without error. |
| R6.2 | The dev server proxies `/api` to FastAPI and `/graphql` to PostGraphile. |
| R6.3 | The home page renders without error (placeholder content is fine). |

### R7 — Docker Compose

| ID | Requirement |
|----|-------------|
| R7.1 | `docker-compose.yml` starts Postgres 16, PostGraphile, FastAPI and the frontend dev server. |
| R7.2 | Postgres runs `backend/db/init.sh` on first start to create roles, schemas and tables. |
| R7.3 | All secrets are supplied via `.env`; `.env.example` lists every required variable with a description. |
| R7.4 | `docker compose up` from a clean checkout (with `.env` populated) brings the stack to a healthy state. |

### R8 — Kiro hooks

| ID | Requirement |
|----|-------------|
| R8.1 | A file-save hook runs `pytest backend/tests/` when any file under `backend/` is saved, and surfaces failures. |
| R8.2 | No other hooks are required for this spec. |

### R9 — Tests

| ID | Requirement |
|----|-------------|
| R9.1 | `backend/tests/test_foundation.py` tests: health endpoint returns 200 and `{"status":"ok"}`, both DB connection pools connect successfully, `lazarus_readonly` cannot INSERT into `resurrected`, `lazarus_ingestor` cannot UPDATE or DELETE from audit tables. |
| R9.2 | All tests pass with `pytest backend/tests/`. |
| R9.3 | No test uses hardcoded passwords or connection strings; all read from environment. |
