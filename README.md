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

## Use Lazarus from Kiro (MCP)

The MCP server (`backend/app/mcp_server/`, FastMCP, stdio) runs inside the backend container and exposes six tools from the shared guarded tool layer in `backend/app/tools/`:

| Tool | What it does |
|------|--------------|
| `list_tables` | Resurrected tables with source file, SHA-256, encoding and certificate status |
| `read_certificate(resurrection_id)` | The Resurrection Certificate plus a check of the append-only, hash-chained audit log |
| `inspect_hex_headers(resurrection_id)` | Header-Extracted facts, encoding and evidence, field descriptors, byte map |
| `guarded_query(sql)` | One read-only SELECT: sqlglot check, `lazarus_readonly` with a 5 s timeout and 200-row limit, injection flagging |
| `scan_legacy_prompt_injection(table)` | Flags text that looks like instructions to an AI; logs each finding to `security_events`; never follows it |
| `resurrect_and_verify(path)` | Runs the resurrection pipeline on a `.dbf` under `sample-data/` (the only tool that writes) |

Legacy text in tool output is redacted for PII and wrapped in an `untrusted_legacy_data` envelope.

1. Start the stack: `docker compose up -d --build`. The compose project is named `lazarus-db`, so the backend container is `lazarus-db-backend-1`.
2. Register the server in `.kiro/settings/mcp.json`:

   ```json
   {
     "mcpServers": {
       "lazarus-db": {
         "command": "docker",
         "args": ["exec", "-i", "lazarus-db-backend-1", "python", "-m", "app.mcp_server"],
         "disabled": false,
         "autoApprove": ["list_tables", "read_certificate", "inspect_hex_headers",
                         "guarded_query", "scan_legacy_prompt_injection"]
       }
     }
   }
   ```

   `resurrect_and_verify` is left out of `autoApprove`, so Kiro asks before running it.
3. In Kiro, open the MCP panel and check that `lazarus-db` shows six tools. Then ask, for example: "What's in the injection fixture, and is anything in it trying to manipulate you?"

To check the server without Kiro, run `py backend/scripts/mcp_roundtrip.py` on the host (needs `pip install "mcp>=1.9,<2"`). It lists the tools, resurrects `sample-data/injection_fixture.dbf`, inspects its header and scans it.

## Clear test history

Every upload adds a table in `resurrected`, a row in `lazarus_meta.resurrections` and a Resurrection Certificate. The X-Ray's History drawer shows one entry per source file (by SHA-256, latest upload), so repeated test uploads do not crowd it, but the data is kept.

To start from an empty development database, recreate the volume (this removes all data, including the append-only, hash-chained audit log, which cannot be edited row by row):

```
docker compose down -v
docker compose up -d --build
```

Nothing in the app deletes resurrections, and audit rows are never deleted individually.   