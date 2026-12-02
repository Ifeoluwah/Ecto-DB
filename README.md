# Lazarus DB

Resurrect dead `.dbf` and fixed-width archives into verified GraphQL and AI-queryable APIs, with proof that no record was lost.

Built for Kiroween 2026 (Resurrection category).

## What it does

1. **Hex-to-Soul X-Ray:** drop in a legacy `.dbf` file and watch the parser highlight its real header bytes, turning cryptic field names into readable field cards.
2. **Resurrection Certificate:** data is loaded into typed Postgres tables with an instant read-only GraphQL API, and verified: 0 records lost, 0 values altered.
3. **Séance Console:** ask questions in plain English. Every query passes three guardrails: SELECT-only SQL checks, a read-only database role with timeouts, and prompt-injection flagging on legacy text.
4. **Live MCP integration:** resurrected tables can be queried directly from Kiro over MCP.

## Stack

Python 3.12 (FastAPI), PostgreSQL 16, PostGraphile v4, React + TypeScript + Vite + Tailwind, Docker Compose.

## Status

Work in progress. Setup instructions coming soon.

## Clear test history

Every upload adds a table in `resurrected`, a row in `lazarus_meta.resurrections` and a Resurrection Certificate. The X-Ray's History drawer shows one entry per source file (by SHA-256, latest upload), so repeated test uploads do not crowd it, but the data is kept.

To start from an empty development database, recreate the volume (this removes all data, including the append-only, hash-chained audit log, which cannot be edited row by row):

```
docker compose down -v
docker compose up -d --build
```

Nothing in the app deletes resurrections, and audit rows are never deleted individually.   