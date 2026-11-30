---
inclusion: always
---

# Lazarus DB: project roadmap

Lazarus DB resurrects legacy `.dbf` and fixed-width files into typed Postgres tables, a live read-only GraphQL API and a guarded plain-English query layer, with proof that nothing was lost.

- **Hackathon:** Kiroween 2026, Resurrection category
- **Deadline:** Friday 4 December 2026, 22:00 UK (14:00 PT). Aim to submit by Friday afternoon.
- **Context:** demo-grade but correct. Prefer simple, standard solutions over abstractions.

## Claims that must always stay true

1. **0 records lost, 0 values altered.** Verified at the value level (normalised field values and SHA-256 checksums, plus DBF round-trip export), not byte level. Never overwrite or mask stored source values.
2. **The query path is read-only.** All natural-language and GraphQL queries run as `lazarus_readonly`.
3. **Legacy text is untrusted data.** Memo and text fields are never treated as instructions to the model.
4. **Self-hostable.** Raw files are parsed and stored locally. Only schema metadata, user questions and query results are sent to the configured LLM endpoint (`LLM_BASE_URL`), which can be a local model. Raw files are never sent.

## Wording rules

- Say "append-only, hash-chained audit log", not "tamper-proof" or "immutable".
- Say "hash-based verification", not "cryptographic proof" or "signed".
- Do not claim compliance with any framework or standard (NCSC CAF, TNA, GDPR, etc.) and do not use "air-gapped", "sovereign" or "zero-trust" as product claims.
- Label model-generated field descriptions as **Inferred**; header facts as **Header-Extracted**.

## Specs, in build order

| # | Spec | Scope | Status |
|---|------|-------|--------|
| 1 | `01-foundation-db-and-hooks` | Postgres roles and schemas, hash-chained audit tables, PostGraphile v4 watch (read-only, no mutations), FastAPI + React scaffold, Kiro hooks | [ ] |
| 2 | `02-dbf-parser-and-verifier` | Own binary DBF parser exposing header and field-descriptor byte offsets (use `dbfread` only as a test oracle: both must return identical records); deterministic normaliser; load into `resurrected`; DBF round-trip exporter; verification report and Resurrection Certificate; Hypothesis round-trip properties | [ ] |
| 3 | `05-hex-xray-and-field-cards` | Hex dump with highlighted header bytes; field cards with raw name, type/width, Inferred label | [ ] |
| 4 | `03-hardened-seance-engine` | Text-to-SQL; three rings: `sqlglot` SELECT-only check, `lazarus_readonly` + timeout, injection flagging on legacy text; logs to `query_audit_log` | [ ] |
| 5 | `06-ghost-diff-and-certificate` | Before/after slider from raw DBF field values to normalised Postgres values; certificate view with record counts, checksums, property-test example count; downloadable JSON verification manifest | [ ] |
| 6 | `04-live-kiro-mcp-server` | FastMCP server: list tables, read certificates, guarded read-only query tool | [ ] |
| 7 | `07-seance-console-and-map` | Query console UI with animated rings; point plot when lat/lon columns exist (cut first if short on time) | [ ] |
| 8 | `08-deploy-and-submission` | Single VM with `docker-compose.prod.yml` for the public URL; seeded demo data in `sample-data/`; README (including the post-hackathon roadmap below); `.env.example`; no secrets in repo | [ ] |

**Stretch, only if ahead:** `02b-fixed-width-slicer` (column boundary inference for headerless fixed-width files).

## Rules for every spec

- Build only what the current spec covers. Do not start features that belong to a later spec.
- Every spec ends with passing tests and a working acceptance check before the next spec starts.
- No auth or user accounts.
- Demo data: US Census TIGER/Line county `.dbf` (has `INTPTLAT`/`INTPTLON`), plus a small fixture with a planted prompt injection in a memo field. Optional: one UK open-data `.dbf`, only if it loads cleanly with no extra code.
- Never describe demo data as from a specific year or decade unless the file really is.

## Post-hackathon roadmap (document only; do NOT build)

- W3C PROV provenance manifests (JSON-LD) attached to Resurrection Certificates
- PII detection and masking for UK identifiers (NI numbers, NHS numbers, postcodes), applied in read-only views only, never to stored values
- British National Grid (EPSG:27700) and US State Plane to WGS84 reprojection as clearly labelled derived columns
- Local-model deployment profile for organisations that cannot send data to external APIs
- MS Access `.mdb`, multi-table relationships, PostGIS geometry
- UK public-sector datasets (Environment Agency, ONS, Ordnance Survey)