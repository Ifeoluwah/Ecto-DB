# Kiro build log: Lazarus DB

## Spec 01: foundation-db-and-hooks

---

**Date:** 2026-11-30
**User prompt:** Generate steering docs for this repo: product.md, tech.md and structure.md in .kiro/steering/. Base them on README.md and .kiro/steering/roadmap.md. Don't modify roadmap.md.
**What Kiro did:** Created `.kiro/steering/product.md`, `tech.md`, and `structure.md` from README and roadmap; committed `README.md` and `roadmap.md` as "Add README and roadmap steering", then committed the three new steering docs as "Add steering docs".
**Correction:** Generated steering had wrong folder names (`parser/` instead of `parsers/`), database files placed at repo root instead of `backend/db/`, and stated only "query results" sent to LLM rather than "schema metadata, user questions and query results". All three corrected in a follow-up revision; `roadmap.md`, `product.md`, and `tech.md` updated to match.
**Kiro feature used:** steering

---

**Date:** 2026-11-30
**User prompt:** Create spec 01 (issued as part of the steering correction commit flow).
**What Kiro did:** Created `.kiro/specs/01-foundation-db-and-hooks/requirements.md`, `design.md`, and `tasks.md`; committed as "Add spec 01: foundation DB, GraphQL and hooks".
**Correction:** First draft was too thin — missing `lazarus_admin` role, `lazarus_audit` schema, three distinct audit tables, `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor`, read-only role session parameters (`statement_timeout`, `default_transaction_read_only`), database-enforced hash chain (triggers instead of Python), TRUNCATE block, `verify_chain`, PostGraphile `--owner-connection`, `/api/health` with live checks, real `.kiro.hook` files, and concurrency / tamper / live-GraphQL tests. Full revision applied across all three files and committed as "Revise spec 01".
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Revise spec 01 design, tasks and requirements where needed to fix these bugs: (1) hash-chain race with IDENTITY seq… (summarised: nine specific bugs listed)
**What Kiro did:** Revised all three spec files: `seq` moved from IDENTITY to trigger-assigned inside advisory lock; `SET TimeZone = 'UTC'` added to both trigger functions; `verify_chain` given an allowlist and `EXECUTE` granted to `lazarus_readonly`; `_health_probe` table added to `init.sh`; `admin_pool` and `admin_database_url` removed from app (app holds no superuser credentials); PostGraphile `--owner-connection` changed to Postgres superuser; tamper test wrapped in a transaction with `ROLLBACK`; R10.7 assertion changed from row-count to inserted-id presence; host-side `TEST_*` DSNs added to `.env.example` with port mappings. Committed as "Fix spec 01: seq-in-trigger, superuser owner-connection, UTC timezone…".
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Two consistency fixes in requirements.md only: R4.5 formula exclude seq; R1.1 remove "and the PostGraphile watch fixtures". Update roadmap.md: PII guard on LLM payloads (spec 03 scope), unsigned PROV-style manifest (spec 06 scope), DBF code-page rule, NCSC CAF wording rule, claim 5, post-hackathon roadmap corrections.
**What Kiro did:** Applied two targeted edits to `requirements.md` (R1.1, R4.5); applied six edits to `roadmap.md` (new claim 5, new wording rule, spec 03 scope, spec 06 scope, rules-for-every-spec, post-hackathon lines). Showed diff before committing. Committed as "Fix spec 01 design; add PII guard and PROV manifest to roadmap" and pushed.
**Correction:** none
**Kiro feature used:** spec, steering
