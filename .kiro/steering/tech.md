---
inclusion: always
---

# Lazarus DB: technical decisions

## Stack

| Layer | Choice |
|-------|--------|
| Backend | Python 3.12, FastAPI |
| Database | PostgreSQL 16 |
| GraphQL | PostGraphile v4 (watch mode, read-only, no mutations) |
| Frontend | React, TypeScript, Vite, Tailwind CSS |
| Containerisation | Docker Compose |
| MCP server | FastMCP |
| SQL validation | `sqlglot` (SELECT-only check) |
| DBF parsing | Own binary parser (byte-offset–aware); `dbfread` as test oracle only |
| Property testing | Hypothesis (round-trip properties for the DBF parser) |

## Key technical constraints

**DBF parser.** Write a binary parser that exposes real header byte offsets and field-descriptor positions. Use `dbfread` only as a test oracle: both libraries must return identical records. Never rely on `dbfread` as the primary parse path.

**Verification.** Verification is at the value level, not the byte level. Normalise field values, compare row counts, compare SHA-256 checksums over normalised records, and run a DBF round-trip export check. Log results to the append-only, hash-chained audit tables.

**Database roles and schemas.** The natural-language and GraphQL query paths run exclusively as `lazarus_readonly`. That role has no write permissions and operates under a query timeout. The load path uses a separate ingest role (`lazarus_ingestor`) that can create and insert in `resurrected` and insert into audit tables, but cannot update or delete audit rows.

**Audit log.** The audit log is append-only and hash-chained. Never describe it as "tamper-proof" or "immutable" — say "append-only, hash-chained audit log". Query executions are logged to `query_audit_log`.

**Injection handling.** Legacy text and memo fields are untrusted data. Flag potential prompt-injection content; do not suppress or mask the stored values. The stored source values are never overwritten.

**MCP server.** Implemented with FastMCP. Tools: list tables, read certificates, one guarded read-only query tool. No write tools.

**LLM endpoint.** Configured via `LLM_BASE_URL` and `LLM_MODEL` (any OpenAI-compatible API). Can point to a local model. Only schema metadata, user questions and query results are sent to this endpoint; raw files are never sent.

## Wording rules (apply in code comments, docs, and UI copy)

- "append-only, hash-chained audit log" — not "tamper-proof" or "immutable"
- "hash-based verification" — not "cryptographic proof" or "signed"
- No compliance claims (NCSC CAF, TNA, GDPR, etc.)
- No "air-gapped", "sovereign", or "zero-trust" as product claims
- **Header-Extracted** for facts read from the DBF header; **Inferred** for model-generated field descriptions
