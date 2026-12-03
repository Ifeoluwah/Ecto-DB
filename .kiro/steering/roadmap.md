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
4. **Self-hostable.** Raw files never leave the server. Plain-English features use a swappable answer engine: Kiro (headless Kiro CLI, read-only Lazarus tools only) first, then an OpenAI-compatible fallback model (Groq in the demo), then preset queries. Only schema metadata, user questions, sample values and query results are sent to an engine, after PII redaction. The UI always shows which engine answered and why.
5. **PII is not sent to the model.** Detected identifiers are redacted from LLM payloads; stored values are unchanged.

## Wording rules

- Say "append-only, hash-chained audit log", not "tamper-proof" or "immutable".
- Say "hash-based verification", not "cryptographic proof" or "signed".
- Do not claim compliance with any framework or standard (NCSC CAF, TNA, GDPR, etc.) and do not use "air-gapped", "sovereign" or "zero-trust" as product claims.
- You may say the audit log "supports the kind of auditability that frameworks such as NCSC CAF and NIST 800-53 call for". Never say the product meets, satisfies or complies with them.
- Label model-generated field descriptions as **Inferred**; header facts as **Header-Extracted**.

## Specs, in build order

Tier 1 (core) and Tier 2 (Kiro-native resurrection, spec 04) must ship. The Séance Console UI lives in spec 05's navigation shell and spec 03's API until Tier 3.

| # | Spec | Scope | Status |
|---|------|-------|--------|
| 1 | `01-foundation-db-and-hooks` | Postgres roles and schemas, hash-chained audit tables, PostGraphile v4 watch (read-only, no mutations), FastAPI + React scaffold, Kiro hooks | [x] |
| 2 | `02-dbf-parser-and-verifier` | Own binary DBF parser exposing header and field-descriptor byte offsets (use `dbfread` only as a test oracle: both must return identical records); deterministic normaliser; load into `resurrected`; DBF round-trip exporter; verification report and Resurrection Certificate; Hypothesis round-trip properties | [ ] |
| 3 | `05-hex-xray-and-field-cards` | Hex dump with highlighted header bytes; field cards with raw name, type/width, Inferred label. ALSO (carried over from spec 01 Task 9, which was ticked without them): app header with live status badges from `/api/health` (Read-Only Vault, PostGraphile Watch, Hash-Chained Audit) and navigation to the three views | [x] |
| 4 | `04-live-kiro-mcp-server` | Kiro-native resurrection. FastMCP server exposing tools that wrap the existing backend (no new parsing logic): `inspect_hex_headers(path)` (byte map + field descriptors), `resurrect_and_verify(path)` (runs the spec 02 pipeline, returns the certificate), `scan_legacy_prompt_injection(table)` (uses spec 03's scanner; returns flagged rows without following them), `query_resurrected(question)` (guarded read-only query via spec 03), plus list tables / read certificates. Registered in `.kiro/settings/mcp.json`. Hooks: (a) file-drop COMMAND hook: when a `.dbf` is added under `sample-data/`, run a small CLI script that calls `POST /api/resurrect` and prints the certificate summary (no agent, no credits); (b) after a resurrection, run the injection scan and print flagged rows. No write tools. | [x] |
| 5 | `03-hardened-seance-engine` | Text-to-SQL through the answer-engine chain (Kiro, then the OpenAI-compatible fallback model, then preset queries; the `EngineChain` from spec 05), with the engine that answered and the reason for any fallback shown in the UI. Every engine goes through the same guardrails: `sqlglot` SELECT-only check, `lazarus_readonly` + timeout, injection flagging on legacy text, PII redaction; logs to `query_audit_log`. PII guard: before query results are sent to any engine, detect common identifiers (US SSN, UK National Insurance number, UK NHS number with Modulus 11 check, email addresses, phone numbers) and redact them in the engine payload only. Stored values are never changed. Each redaction is logged to `security_events`. The UI shows real values to the user and marks which ones were withheld from the engine. One-click preset questions run pre-written guarded queries (the last link in the chain, and usable with no engine at all). | [x] |
| 6 | `06-ghost-diff-and-certificate` | Before/after slider from raw DBF field values to normalised Postgres values; certificate view with record counts, checksums, property-test example count; downloadable verification manifest as unsigned W3C PROV-style JSON-LD (source file SHA-256 → parse and normalise activity → table checksum, with record counts and property-test example count). Demo twists: (1) "What a naive tool would have done": side-by-side of the same bytes decoded naively as cp1252 (e.g. `MayagÃ¼ez`) vs Lazarus's detected encoding (`Mayagüez`), captioned that both pass a naive checksum; (2) "Tamper detection": a `POST /api/resurrections/{id}/reverify` endpoint re-parses the original source file (re-uploaded, or kept on disk for demo data) and compares it with the CURRENT contents of the resurrected table; a demo script (superuser, demo only) changes one value in the table, and re-verify then shows a red result naming the mismatched `_lazarus_row` and column. (Uploading a modified file alone would not fail, because it is simply a different file loaded consistently, so the comparison must be against the existing table or prior certificate checksum); (3) "Time of death": certificate shows the header's last-update date and years dormant (use the file's real date); (4) optional "Try to rewrite history": a button that attempts an UPDATE on an audit row and displays Postgres's append-only refusal. | [ ] |
| 7 | `08-deploy-and-submission` | Single VM with `docker-compose.prod.yml` for the public URL; seeded demo data in `sample-data/`; README (including the post-hackathon roadmap below); `.env.example`; no secrets in repo | [ ] |

**Tier 3 stretch, only if specs 1–7 are done by Thursday lunchtime, one at a time, each committed separately:**

1. `07-seance-console-and-map`: Query console UI with animated rings; point plot when lat/lon columns exist (cut first if short on time)
2. Kiro writes the modern API spec: after a resurrection, an Ask Kiro hook generates `.kiro/specs/resurrected-<table>/` (requirements, design, tasks) for a typed API over that dataset. Generate only; do not auto-execute.
3. `02b-fixed-width-slicer` (column boundary inference for headerless fixed-width files).
4. Kiro engine (headless Kiro CLI with KIRO_API_KEY, --trust-tools limited to the Lazarus MCP tools, daily cap, per-visitor rate limit, timeout). Enabled only via KIRO_ENGINE_ENABLED=true, pending organiser confirmation that this use is permitted.

## Rules for every spec

- Build only what the current spec covers. Do not start features that belong to a later spec.
- Every spec ends with passing tests and a working acceptance check before the next spec starts.
- No auth or user accounts.
- Demo data: US Census TIGER/Line county `.dbf` (has `INTPTLAT`/`INTPTLON`), plus `sample-data/injection_fixture.dbf` with a planted prompt injection in a C (text) field (memo fields are not supported yet). Optional: one UK open-data `.dbf`, only if it loads cleanly with no extra code.
- Never describe demo data as from a specific year or decade unless the file really is.
- Decode DBF text using the file's language-driver byte (e.g. code page 437, 850, 1252), detecting UTF-8 when the byte is 0x00, so characters such as £ and accented names round-trip correctly; decoding is strict, never lossy. Never guess DD/MM vs MM/DD for dates in fixed-width text; flag them as ambiguous.

## Post-hackathon roadmap (document only; do NOT build)

- Signed provenance manifests (key management) building on the unsigned PROV-style manifest from spec 06
- PII masking in read-only views for human users (the LLM guard is built in spec 03)
- British National Grid (EPSG:27700) and US State Plane to WGS84 reprojection as clearly labelled derived columns
- Local-model deployment profile for organisations that cannot send data to external APIs
- MS Access `.mdb`, multi-table relationships, PostGIS geometry
- UK public-sector datasets (Environment Agency, ONS, Ordnance Survey)
- Translating legacy business logic (FoxPro/Clipper `.prg`, COBOL) into typed Python/TypeScript services, verified by differential parity tests
- Relational graph inference across multiple archives (shared keys such as GEOID/FIPS)
- Kiro Crew sub-agents (forensic analyst, schema architect, parity verifier, security reviewer)
- Lazarus for code: document and port legacy numerical engines (Fortran/C/C++) to memory-safe languages, with differential testing against the original binary.
