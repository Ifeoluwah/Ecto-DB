# Kiro build log: Lazarus DB

## Spec 01: foundation-db-and-hooks

---

**Date:** 2026-11-30
**User prompt:** Generate steering docs (product.md, tech.md, structure.md) from README and roadmap. Commit README and roadmap steering.
**What Kiro did:** Created `.kiro/steering/product.md`, `tech.md`, `structure.md`; committed `README.md` and `roadmap.md` as "Add README and roadmap steering"; committed steering docs as "Add steering docs" and pushed.
**Correction:** Generated steering had wrong folder name (`parser/` → `parsers/`), DB files at repo root instead of `backend/db/`, and stated only "query results" sent to the LLM instead of "schema metadata, user questions and query results". All three corrected in `structure.md`, `tech.md`, `product.md`, and `roadmap.md`.
**Kiro feature used:** steering

---

**Date:** 2026-11-30
**User prompt:** Create spec 01 (01-foundation-db-and-hooks).
**What Kiro did:** Created `.kiro/specs/01-foundation-db-and-hooks/requirements.md`, `design.md`, `tasks.md`; committed as "Add spec 01: foundation DB, GraphQL and hooks" and pushed.
**Correction:** First draft was too thin — missing `lazarus_admin` role, `lazarus_audit` schema, three distinct audit tables, `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor`, read-only role with `statement_timeout`, database-enforced hash chain (triggers not Python), TRUNCATE block, `verify_chain`, PostGraphile `--owner-connection`, `/api/health` with live checks, real `.kiro.hook` files, and concurrency/tamper/live-GraphQL tests. Full revision applied and committed as "Revise spec 01".
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Revise spec 01 to fix nine bugs (seq race, timezone hash, tamper rollback, superuser owner-connection, health probe, verify_chain allowlist, host-side test DSNs, R10.7 assertion, append-only wording).
**What Kiro did:** Revised all three spec files: `seq` now assigned inside advisory lock; `SET TimeZone = 'UTC'` added to both trigger functions; `verify_chain` given an allowlist, EXECUTE granted to `lazarus_readonly`; `_health_probe` table added; `admin_pool` and `admin_database_url` removed (app holds no superuser credentials); PostGraphile `--owner-connection` changed to Postgres superuser; tamper test wrapped in a transaction with `ROLLBACK`; R10.7 checks inserted `id`s present; host-side `TEST_*` DSNs and port mappings added. Committed and pushed.
**Correction:** User's design review found the bugs: seq race (identity assigned before the advisory lock could fork the chain), time-zone-dependent hashes, tamper test permanently breaking the chain, and PostGraphile watch needing superuser. All fixed in the spec before any code was written.
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Two consistency fixes in requirements.md (R4.5 formula, R1.1 wording). Update roadmap.md with PII guard, PROV manifest, DBF code-page rule, NCSC CAF wording rule.
**What Kiro did:** Edited `requirements.md` (R1.1, R4.5); edited `roadmap.md` (claim 5, new wording rule, spec 03 scope, spec 06 scope, rules-for-every-spec, post-hackathon lines). Showed diff; committed as "Fix spec 01 design; add PII guard and PROV manifest to roadmap" and pushed.
**Correction:** none
**Kiro feature used:** spec, steering

---

**Date:** 2026-11-30
**User prompt:** Execute Task 1 from spec 01 only. Stop when Task 1 is done.
**What Kiro did:** Created `backend/db/init.sh`: three roles (`lazarus_admin`, `lazarus_ingestor`, `lazarus_readonly`) created idempotently; two schemas (`resurrected`, `lazarus_audit`); `lazarus_readonly` session defaults (`default_transaction_read_only = on`, `statement_timeout = '5000ms'`); `ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor`. Passwords passed as psql `-v` variables, never shell-expanded. Created `backend/db/migrations/.gitkeep`; marked Task 1 done in `tasks.md`; committed.
**Correction:** The auto-log hook didn't fire on Agent Stop during spec task execution, so the trigger was changed to PostFileSave on tasks.md.
**Kiro feature used:** spec, hook

---

**Date:** 2026-11-30
**User prompt:** Execute Task 2 (audit tables) from spec 01 only.
**What Kiro did:** Appended Task 2 block to `backend/db/init.sh`: created `lazarus_audit.resurrection_certificates`, `security_events`, `query_audit_log` with all business columns plus common structure (`id UUID PK`, `seq BIGINT NOT NULL UNIQUE`, `prev_hash`, `row_hash`, `created_at`), owned by `lazarus_admin`; granted INSERT to `lazarus_ingestor`, SELECT to `lazarus_readonly`; revoked UPDATE/DELETE/TRUNCATE from both; created `resurrected._health_probe (id INT)` owned by `lazarus_ingestor`. Ticked Task 2 checkboxes; committed.
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Execute Task 3 (hash-chain trigger). Append entry for Task 2 then Task 3.
**What Kiro did:** Appended Task 3 block to `backend/db/init.sh`: created `lazarus_audit.set_hash_chain()` SECURITY DEFINER trigger function owned by `lazarus_admin`, with `SET TimeZone = 'UTC'` and `SET search_path`; acquires `pg_advisory_xact_lock(TG_RELID)`, assigns `seq` and `prev_hash` via dynamic `EXECUTE format`, computes `row_hash` excluding `seq`/`prev_hash`/`row_hash` from payload; attached BEFORE INSERT triggers to all three audit tables. Ticked Task 3 checkboxes; committed.
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Add isolation-level guard to set_hash_chain(); execute Tasks 4 and 5; append one entry per task.
**What Kiro did:** Added `IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION` as first statement in `set_hash_chain()`. Appended Task 4 to `init.sh`: `lazarus_audit.deny_mutation()` SECURITY DEFINER function (raises `restrict_violation`), BEFORE UPDATE OR DELETE (row) and BEFORE TRUNCATE (statement) triggers on all three audit tables, TRUNCATE revoked from `lazarus_ingestor` and `lazarus_readonly`. Appended Task 5: `lazarus_audit.verify_chain(table_name TEXT) RETURNS BIGINT` with allowlist guard, `SET TimeZone = 'UTC'`, seq excluded from payload, EXECUTE granted to `lazarus_readonly`. Ticked Tasks 4 and 5 checkboxes; committed.
**Correction:** Isolation-level guard added to `set_hash_chain()` at user's direction: READ COMMITTED is required for the advisory-lock snapshot to stay consistent under concurrent load; REPEATABLE READ or SERIALIZABLE would diverge.
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Fix docker-compose.yml (PostGraphile v4 image, remove version key, LLM_BASE_URL); verify Tasks 6 and 7; then continue Tasks 8–11.
**What Kiro did:** Changed PostGraphile image from `latest` to `graphile/postgraphile:4`; removed obsolete `version:` key; set `LLM_BASE_URL=http://host.docker.internal:11434/v1` in both `.env.example` and `.env`.
**Correction:** Task 7 was ticked without verification — Docker daemon was not running. `latest` resolved to PostGraphile v5 which has a different CLI. Pinned to `:4`; re-ran stack; verified `__typename` returns `Query` and `mutationType` is `null`.
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Tasks 6 and 7 acceptance checks after Docker fix.
**What Kiro did:** `docker compose up -d postgres postgraphile`; confirmed `init.sh` Tasks 1–5 all printed completion messages in Postgres logs with no errors; `POST /graphql {"query":"{__typename}"}` returned `{"data":{"__typename":"Query"}}`; introspection confirmed `mutationType: null`. Both acceptance checks pass.
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-11-30
**User prompt:** Execute Tasks 8–11.
**What Kiro did:** Task 8 — created `backend/app/config.py` (pydantic-settings, two DSNs, no admin creds), `backend/app/db/pools.py` (two asyncpg pools in lifespan), `backend/app/main.py` (`GET /api/health` with five concurrent checks via readonly/ingestor pools), `backend/requirements.txt`, `backend/Dockerfile` (Python 3.12 slim, uvicorn); `GET /api/health` returned `"status":"ok"` with all booleans true. Task 9 — created Vite+React+TypeScript+Tailwind frontend with `/api` and `/graphql` proxies; `npm run build` passed. Task 10 — created `parsers-verifier-tests` (PostFileSave command hook) and `tasks-coverage-check` (PostFileSave agent hook) via createHook. Task 11 — created `conftest.py` and `test_foundation.py` (20 tests covering R10.1–R10.11); first run had 9 failures: `asyncpg.RaiseException` doesn't exist (correct name is `asyncpg.exceptions.RaiseError`), `RETURNING` requires SELECT privilege ingestor doesn't have (fixed by passing UUID client-side), R10.3 raises `ReadOnlySQLTransactionError` not `InsufficientPrivilegeError` (accepted both). Fixed and re-ran: **20/20 passed**.
**Correction:** Three test bugs found on first run — wrong asyncpg exception name, RETURNING privilege assumption, and mismatched exception type for readonly role. All fixed before commit; no requirements changed.
**Kiro feature used:** spec

## Spec 02: dbf-parser-and-verifier

---

**Date:** 2026-11-30
**User prompt:** Review Kiro's first draft of spec 02 requirements against the real Census TIGER county file before any design or code.
**What changed:** requirements.md edited by hand (no Kiro run; monthly Kiro limit reached). design.md and tasks.md were generated from the old draft and must be regenerated.
**Correction:** Inspecting `tl_2019_us_county.dbf` showed language-driver byte 0x00 but UTF-8 content (68 non-ASCII bytes, e.g. Mayagüez, Doña Ana). The draft would have assumed cp1252, stored "MayagÃ¼ez", and still passed every check, because the corruption is consistent both ways. Added UTF-8 detection ("Detected" source) and a test asserting exact names. Also fixed: lazarus_meta schema must be created in init.sh (ingestor cannot create schemas); dbfread parity must compare raw bytes incl. deleted records; certificate property-test count read from a recorded run instead of hard-coded 0; 0x1A EOF and header/size validation; identifier quoting; single-transaction COPY load.
**Kiro feature used:** spec (manual revision)

## Spec 02: dbf-parser-and-verifier

---

**Date:** 2026-12-01
**User prompt:** Execute all tasks in `.kiro/specs/02-dbf-parser-and-verifier/tasks.md` in order.
**What Kiro did:** Tasks 1–9 complete. Created `backend/app/parsers/dbf.py` (binary parser, byte map, encoding detection), `normalise.py` (typed normaliser, two-pass fallback), `export_dbf.py` (round-trip exporter), `loader.py` (single-transaction COPY load), `backend/app/verifier/verify.py` (3-check verifier, certificate write), `backend/app/parsers/router.py` (REST API); updated `main.py` to apply migration and register router. Added `001-lazarus-meta.sql`, updated `init.sh` (lazarus_meta schema + SELECT grant for RETURNING), updated `Dockerfile`. Created all test files: `tests/helpers/dbf_writer.py`, `tests/parsers/test_parser.py`, `test_normalise.py`, `test_export.py`, `tests/verifier/test_verifier.py`; `conftest.py` updated with pbt_summary writer. Generated `injection_fixture.dbf` via `make_fixtures.py`. Full-profile Hypothesis run: 1500 examples across 3 properties. All 56 tests pass (20 spec 01 + 36 spec 02). TIGER county: 3233 rows, encoding=utf-8, encoding_source=Detected, round_trip_verified=True. verify_chain NULL for all three audit tables.
**Correction:** RETURNING id on resurrection_certificates required SELECT privilege for lazarus_ingestor (not just INSERT); init.sh updated. python-multipart missing from requirements.txt; added. Fixture path in verifier tests had one too many `..` levels; fixed.
**Kiro feature used:** spec, property-based testing

---

**Date:** 2026-12-02
**User prompt:** Fix spec 02 tests: strict raw-byte parity with no early returns, add a DB checksum Hypothesis property, regenerate pbt_summary.json from a full run, re-run the whole suite.
**What Kiro did:** Added `raw_records` (raw field bytes) to `ParseResult`; rewrote `test_parser_parity` to compare raw bytes against `DBF(..., raw=True)` (own active vs `dbf.records`, own deleted vs `dbf.deleted`, counts asserted); added `test_checksum_roundtrip_property` (25 fast / 100 full, drops each table); made `test_failed_load_rollback` force a COPY failure and assert no table and no meta row. Full profile: 1600 examples over 4 properties. Whole suite: 56 passed, 0 failed.
**Correction:** Parity test had silent early returns and compared decoded strings; replaced with strict raw-byte comparison with correct active/deleted alignment; added DB checksum property. Also found: pbt_summary.json recorded configured max_examples, not examples run (Hypothesis's own plugin shadowed the collector), so the earlier "1500 examples" figure was a guess; now counts real valid test cases. The old rollback test never triggered a rollback.
**Kiro feature used:** property-based testing

## Spec 05: hex-xray-and-field-cards

---

**Date:** 2026-12-02
**User prompt:** Create and implement spec 05 (hex X-ray, field cards, app shell with status badges and navigation, optional Inferred labels) without waiting for approval.
**What Kiro did:** Wrote spec 05 requirements, design and tasks. Task 1: added migration `002-resurrection-labels.sql` (nullable `labels`, `labels_model`, `labels_created_at`) and replaced the 001-only runner with one that applies every `NNN-*.sql` in order. Columns confirmed; health ok; backend suite 56 passed.
**Correction:** The prompt was cut off at "Cache labels in lazarus_meta (new nullable"; assumed a nullable labels column added by migration 002. Found that GET `/api/resurrections` returns `byte_map`/`field_list` as JSON strings (POST returns arrays); left the backend as is and made the frontend accept both.
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 2 (PII redaction for LLM payloads).
**What Kiro did:** Added `backend/app/privacy/pii.py` (EMAIL, SSN, NINO, NHS with Modulus 11, PHONE; field-name hints withhold whole values) and `tests/privacy/test_pii.py`: 50 passed, including coordinates (`-086.6464395`, `+32.5322367`), FIPS codes and the planted injection text left unchanged.
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 3 (POST /api/resurrections/{id}/labels).
**What Kiro did:** Added `app/labels/llm.py` (OpenAI-compatible call, untrusted-data system prompt, strict output validation) and `app/labels/router.py` (samples via read-only role, PII redaction before the call, cache in `lazarus_meta`, `security_events` row on redaction, 503 on any failure); optional `LLM_API_KEY`. 23 in-process tests with a recording mock model; whole backend suite 129 passed. Live call returns 503 (no local model running), as designed.
**Correction:** Host Python lacked the app's runtime packages (fastapi, pydantic-settings); installed `backend/requirements.txt` on the host. Caught a leak risk in my own code: samples were truncated before redaction, which could split an identifier past the pattern; now redacted first. Spec 02's DB property test now deletes its `lazarus_meta` rows (387 leftovers were filling the resurrections list).
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 4 (frontend foundation and app shell).
**What Kiro did:** Added self-hosted Space Grotesk / IBM Plex Mono, palette tokens, typed API client (accepts JSON-string or array `byte_map`), hash router, header with three live status badges (reads 503 bodies, all red when unreachable, 10 s refresh, state in text as well as colour), navigation with placeholders, and the past-resurrections list (25 at a time). Vitest + Testing Library: 10 passed; `npm run build` passed.
**Correction:** A PowerShell rewrite of `package.json` added a UTF-8 BOM that broke Vite's JSON loader; rewrote it without a BOM and scanned the repo (no other BOMs).
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 5 (Altar upload).
**What Kiro did:** Added `Altar.tsx`: drop zone plus keyboard-operable file button, encoding override (Auto-detect sends nothing), upload state with a disabled second submit, `role=alert` errors (backend 422 detail verbatim, encoding hint for decode errors, 413 and network messages), client-side .dbf and 50 MB checks, navigation to the X-Ray on success. 9 Altar tests; frontend total 19 passed; build passed.
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 6 (Hex-to-Soul X-Ray).
**What Kiro did:** Added the span model (`lib/byteMap.ts`: groups header scalars, field descriptors and terminator, keeps underscores in field names, extracts the zero-length first-record marker), hex helpers, `HexDump` (offset, 16 hex bytes, ASCII; per-span outlines; memoised rows), `HeaderFacts`, `FieldCard`, `useReveal` (2 s file-order reveal, Skip, reduced motion, once per session) and `XRay`. Tests build a real 2-field DBF header with the parser's span names: frontend total 54 passed, 0 React warnings; build passed.
**Correction:** My first hex cells mixed the `borderColor` shorthand with per-side colours; React warned this can drop span edges on re-render, so they now use longhands only. Tightened my own tests: the keyboard test now checks the exact element scrolled into view, and the reveal test no longer assumes zero spans lit after loading.
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 7 (Inferred labels in the UI).
**What Kiro did:** The X-Ray calls `POST /api/resurrections/{id}/labels` after loading; labelled cards get a separate block with an amber Inferred badge and the model name, kept out of header facts; any failure hides labels with no error. Tests: shown on 200, partial labels, hidden on 503 and network failure, hostile label text rendered as text (no HTML). Frontend total 59 passed; build passed.
**Correction:** none
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Spec 05 Task 8 (integration and acceptance).
**What Kiro did:** Rebuilt the stack and ran acceptance through the Vite proxy on :5173: page and TSX modules served from the container; health ok; `injection_fixture.dbf` and `tl_2019_us_county.dbf` uploaded with round_trip_verified true (Census: utf-8 / Detected / 3233 rows); both details open (17 and 77 drawable spans, 2 and 17 field cards); labels endpoint returns 503 (no model running), so the UI hides labels; `verify_chain` NULL for all three audit tables. Final: backend 129 passed, frontend 59 passed, build passed.
**Correction:** The frontend image had no `.dockerignore`, so `COPY . .` copied the host's Windows `node_modules` into the Linux image; added one and switched to `npm ci` from the lockfile.
**Kiro feature used:** spec

---

**Date:** 2026-12-02
**User prompt:** Change of plan for the AI layer: swappable answer-engine chain (Kiro, then Groq, then preset queries); apply to spec 05 Inferred labels and record it in the roadmap.
**What Kiro did:** Roadmap: claim 4 rewritten for the engine chain, spec 03 row routes every engine through the same guardrails and adds one-click preset questions, Tier 3 gains the headless Kiro CLI engine behind `KIRO_ENGINE_ENABLED`. Added `backend/app/engines/` (`AnswerEngine`, `EngineChain`, `GroqEngine`, `KiroEngine` stub, `EngineUnavailable`); labels endpoint now calls the chain, caches `labels_engine` (migration 003) and returns `engine` / `fallback_reason`; cards show "by <engine>" plus one line naming the engine and why Kiro was skipped. Groq defaults in `config.py` / `.env.example`; no real keys. Tests: backend 148 passed (19 new engine-chain tests, labels tests now drive the real chain over mock HTTP), frontend 59 passed, build passed. Live: 503 "Kiro: disabled; Groq: LLM_API_KEY not set" until a key is added.
**Correction:** Decision change, not a bug: labels moved from a single LLM call to the engine chain. `labels_engine` went into a new migration 003 because 002 was already applied.
**Kiro feature used:** spec, steering

---

**Date:** 2026-12-03
**User prompt:** Spec 05 polish: colour spans by kind with a legend, strong linked hover/focus with dimming and cross-pane scrolling, encoding callout with server-side evidence, time of death, labels lifecycle, deduplicated history drawer, verify the reveal runs, SHA-256 copy.
**What Kiro did:** Added `encoding_evidence` to `GET /api/resurrections/{id}` (count rebuilt from the table; tests match it byte for byte against the raw file, including the Census file); kind colours with legend, 2px ring + glow on the active group, other spans dimmed, the other pane scrolls to follow; "Last touched 2 Aug 2019 · dormant 7 years"; "Inferring labels…" state with one request per open even under StrictMode; History drawer (260px, one entry per SHA-256); SHA line with Copy; Replay reveal; README "Clear test history". Backend 153 passed, frontend 75 passed, strict build passed. Checked in headless Edge: colours, callout and live Groq labels render; reveal lights 4, 24, 54, 84 of 84 cells at 0.3, 0.9, 1.5, 3.5 s.
**Correction:** Dimming text to 35% opacity would fail 4.5:1, so only fill and outline dim and text switches to the muted colour (>= 4.57:1). The reveal "not running" on this PC is Windows animations being off (prefers-reduced-motion), which the X-Ray respects by design. Node 26's built-in localStorage broke the tests; added an in-memory Storage in test setup.
**Kiro feature used:** spec

---

**Date:** 2026-12-03
**User prompt:** Store labels_fallback_reason with the cached labels and return it, so cached labels show "by Groq · Skipped first: Kiro: disabled". Add a test.
**What Kiro did:** Migration `004-labels-fallback-reason.sql`; the labels endpoint stores the chain's fallback reason with the labels, returns it for cached labels, and clears it when a refresh is answered by the first engine. Backend test covers store, cached return and clear-on-refresh; frontend test covers the cached note.
**Correction:** none
**Kiro feature used:** spec

## Spec 04: live-kiro-mcp-server

**Date:** 2026-12-03
**User prompt:** Create and implement spec 04-live-kiro-mcp-server on Autopilot: shared guarded tool layer, FastMCP server, file-drop command hook, tests and acceptance (summary).
**What Kiro did:** Task 1: moved the resurrection pipeline into `app/parsers/pipeline.py` (`resurrect_bytes`, `PipelineError`); added `sqlglot` and `mcp>=1.9,<2`; compose pins `name: lazarus-db` and mounts `sample-data` read-only; `sample_data_dir` setting; `app/tools/context.py` and `envelope.py`. Backend rebuilt; 154 backend tests pass.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 04 on Autopilot (continued): Task 2, injection detector and scanner.
**What Kiro did:** `app/tools/injection.py` (`detect`, `scan_legacy_prompt_injection`, findings logged to `security_events`), `POST /api/resurrections/{id}/injection-scan`, `tests/tools/` fixtures and 44 tests: fixture row 1 flagged and logged, Census file (3233 rows) clean, snippets redacted. All pass.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 04 on Autopilot (continued): Task 3, guarded_query.
**What Kiro did:** `app/tools/guarded_query.py`: sqlglot SELECT-only ring (write/command nodes, function denylist, resurrected tables only), read-only transaction as `lazarus_readonly` with capped timeout and LIMIT 200, injection flagging, `query_audit_log` for allowed and blocked calls. 71 tests pass, including a write refused by the read-only transaction on a writable role.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 04 on Autopilot (continued): Task 4, catalog tools and resurrect_and_verify.
**What Kiro did:** `app/tools/catalog.py` (`list_tables`, `read_certificate` with `verify_chain`, `inspect_hex_headers` with Header-Extracted facts and encoding evidence) and `app/tools/resurrect.py` (sample-data path containment, spec 02 pipeline). 24 tests pass; the symlink-escape test skips on Windows (no symlink privilege).
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 04 on Autopilot (continued): Task 5, MCP server and registration.
**What Kiro did:** FastMCP server `app/mcp_server/` with exactly six tools (read-only annotations, errors returned as `{"error": ...}`), `backend/scripts/mcp_roundtrip.py`, README section with the `mcp.json` config. 4 in-process MCP tests pass; stdio round trip through `docker exec` lists the tools and flags fixture row 1. `.kiro/settings/mcp.json` not written: a permission rule blocks Kiro from that path, so the user adds it from the README.
**Correction:** none
**Kiro feature used:** MCP

**Date:** 2026-12-03
**User prompt:** Spec 04 on Autopilot (continued): Task 6, CLI and file-drop hook.
**What Kiro did:** `backend/scripts/resurrect_cli.py` (stdlib only; path from argv or the hook's stdin JSON; upload, injection scan, plain-text summary) and command hook `.kiro/hooks/resurrect-on-drop.json` (PostFileCreate on `sample-data/*.dbf`). 6 CLI tests pass against a stub API; a live run resurrected the fixture (round_trip_verified true) and printed row 1 as flagged, not followed.
**Correction:** none
**Kiro feature used:** hook

**Date:** 2026-12-03
**User prompt:** Spec 04 on Autopilot (continued): Task 7, integration and acceptance.
**What Kiro did:** Backend 303 passed, 1 skipped (symlink test on Windows); frontend 76 passed; build OK. Stdio round trip via `docker exec` listed six tools, resurrected and inspected the fixture, flagged row 1. Scoped security-event test lookups by `seq`, since dropped table names are reused. Still open for the user: add `.kiro/settings/mcp.json` from the README (path blocked for Kiro), then run R8.7 in Kiro chat.
**Correction:** none
**Kiro feature used:** spec

## Spec 05: hex-xray-and-field-cards (visual pass)

**Date:** 2026-12-03
**User prompt:** Spec 05 visual pass: Altar wordmark and sigil drop zone, "Try the Census archive" demo endpoint (allowlist, reuse, rate limit), ~8 s resurrection ritual with real-data stamp, byte-to-card connectors, CRT hex panel, micro-polish; tests, headless check, commit and push (summary).
**What Kiro did:** `POST /api/demo/resurrect` (allowlist, reuses a verified resurrection with the same SHA-256, per-IP limit) and a read-only `certificate` block on `GET /api/resurrections/{id}` for the stamp. Frontend: `Sigil`, `useRitual`, `CertificatePanel`, `Connectors`, CRT scanlines, stable label slots. Backend 313 passed, 1 skipped; frontend 93 passed; build OK; `npm run e2e:ritual` (playwright-core + Edge) passed: ritual done in 7.7 s, stamp matches the API.
**Correction:** none
**Kiro feature used:** spec

## Spec 03: hardened-seance-engine

**Date:** 2026-12-03
**User prompt:** Create and implement spec 03-hardened-seance-engine on Autopilot, reusing spec 04's tool layer and spec 05's engine chain (summary). Task 1.
**What Kiro did:** app/seance/schema.py (metadata-only scope), engine.py (prompt, extract_sql, one retry with Ring 1's error), service.py (guarded_query -> three-ring shape). 16 tests pass with a scripted engine: rejections, single retry, second failure blocked by Ring 1 and logged.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 03 on Autopilot (continued): Task 2, ask and SQL endpoints with rate limit.
**What Kiro did:** POST /api/seance/ask (schema-only prompt, engine chain, one retry, guarded_query) and /api/seance/sql; per-IP limiter reusing spec 05's RateLimiter; demo lookup renamed find_verified. Tests assert the recorded engine payload has no cell values, the retry, blocked-at-ring-1 with HTTP 200, 503 with no engine, audit rows, 429. 26 seance tests pass.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 03 on Autopilot (continued): Task 3, presets and audit trail.
**What Kiro did:** app/seance/presets.py (six presets on demo tables resolved by sample-file SHA-256, Ring 1 check at startup and per listing), GET /api/seance/presets, POST /api/seance/presets/{id}/run, GET /api/seance/audit (snippets redacted, verify_chain). 38 seance tests pass: all presets validate, delete and catalogue blocked at Ring 1, haunted record flagged, Texas has 254 counties.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 03 on Autopilot (continued): Task 4, Séance Console UI.
**What Kiro did:** Séance API calls and lib/seance.ts ring states; components/Seance (console, rings that light in order or crack red, results table with sticky header and glitching quarantined cells, audit strip with chain status) replaces the placeholder. 102 frontend tests pass (spec 05 shell test updated to assert the real page instead of the placeholder); build OK.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 03 on Autopilot (continued): Task 5, integration; push at the end.
**What Kiro did:** Backend 351 passed, 1 skipped; frontend 102 passed; build OK. Live stack: six presets check_ok, water/Texas/per-state run (Texas 254 counties), haunted record flagged, delete and catalogue blocked at Ring 1; a real ask answered by Groq (Kiro disabled) passed all three rings; audit chain intact.
**Correction:** none
**Kiro feature used:** spec

## Kiro features: custom agent and power

**Date:** 2026-12-03
**User prompt:** Add custom agent lazarus-archivist (six lazarus-db tools only) and a Kiro Power in kiro-power/lazarus/ (manifest, keywords, overview, onboarding, MCP config, safe-legacy-data steering), test activation, add a "Kiro features used" README section (summary).
**What Kiro did:** `.kiro/agents/lazarus-archivist.md` (Markdown agent format, tools limited to `@lazarus-db/*`, deny rules for shell/fs_write/web); power in Agent Plugins format (`plugin.json`, `mcp.json`, `dev.kiro/INSTRUCTIONS.md`, `dev.kiro/steering/safe-legacy-data.md`); README section. Agent loaded and refused shell and file writes; its MCP calls failed "Not connected" (IDE session stale after a container rebuild). Power import and keyword activation not tested: it is a Powers-panel action Kiro cannot perform.
**Correction:** none
**Kiro feature used:** custom agent, power

## Spec 06: ghost-diff-and-certificate

**Date:** 2026-12-03
**User prompt:** Create and implement spec 06-ghost-diff-and-certificate on Autopilot in priority order A-F, committing and pushing after each task (summary). Task A.
**What Kiro did:** Migration 005 lazarus_meta.source_files (SHA-256 PK, 50 MB CHECK); loader stores the source in the same transaction; startup backfill of matching sample files; POST /api/resurrect returns already_resurrected unless force=true; Altar notice with Open X-Ray / Resurrect again. Backend 355 passed, 1 skipped; frontend 103 passed.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 06 on Autopilot (continued): Task B, column-level proof.
**What Kiro did:** verifier/source.py (stored source, re-parse with the resurrection's encoding), verifier/proof.py (non-null, null, distinct, Decimal sum for N/F, per-column SHA-256; record count, checksum and round-trip re-checked), round_trip_check() extracted from verify() unchanged; GET /api/resurrections/{id}/proof. Proofs match for a generated fixture, the injection fixture and Census (3233 rows); a changed value fails sum and sha256.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 06 on Autopilot (continued): Task C, naive-import corruption counter.
**What Kiro did:** verifier/naive.py: four documented rules (cp1252 for undeclared encoding, digit-only text to int, float64, deleted dropped) with counts and up to 3 PII-redacted examples, headline honest when N is 0; GET /api/resurrections/{id}/naive labelled 'Naive import simulation'. Hand-built DBF gives the known answers (2, 2, 1, 1 record; total 7); 6 tests pass.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 06 on Autopilot (continued): Task D, Ghost Diff & Certificate page.
**What Kiro did:** GET /ghost (raw bytes and padded raw text vs typed Postgres value, change chips, PII withheld) and GET /manifest (unsigned W3C PROV-style JSON-LD download); Ghost Diff page replaces the placeholder: picker, naive-import hero with naive vs Lazarus value, before/after slider per record with row search, certificate with re-checked checks, column-proof grid, dormancy, chain status, manifest link. Shell test updated for the real page. Frontend 111 passed; build OK; backend ghost/manifest tests pass.
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 06 on Autopilot (continued): Task E, tamper detection.
**What Kiro did:** POST /reverify (stored source vs current table cell by cell, missing/extra rows, max 20 PII-redacted mismatches, tamper_detected event, rate-limited); certificate cracks red naming row and column; scripts/demo_tamper.py (DEMO_TAMPER=1 only, dedicated _tampered copy, original untouched); POST /api/demo/rewrite-history (ingestor UPDATE, always rolled back, logged) returns 'permission denied for table resurrection_certificates'. Slider reworked into two resizable panes. Live: census re-verify passes 3,233 rows; tampered copy names row 1, column name. Backend 372 passed, 1 skipped (one Hypothesis deadline flake under parallel load passed on rerun); frontend 113. (Task D entry said 111 frontend tests; it was 110.)
**Correction:** none
**Kiro feature used:** spec

**Date:** 2026-12-03
**User prompt:** Spec 06 on Autopilot (continued): Task F, the Graveyard; push at the end.
**What Kiro did:** GET /api/graveyard (era from header date, encoding and source, records, certificate status, naive total; unreadable files listed with their error; aggregate headline, honest when empty or not all resurrected); demo allowlist accepts graveyard:<file> for files listed directly in the folder; Graveyard page and nav item; sample-data/graveyard/README.md. Backend 382 passed, 1 skipped; frontend 116 passed; build OK; spec 05 ritual e2e passes. Graveyard is empty until real files are added.
**Correction:** none
**Kiro feature used:** spec

## Spec 02 follow-up: unsupported dialects

**Date:** 2026-12-03
**User prompt:** Fail loudly on unsupported dialects: UnsupportedFieldTypeError for types other than C/N/F/D/L with dialect hints, a clearer MemoFieldError (.dbt/.fpt sidecar), a "Lazarus refused this file" card, README "Known limits"; tests with 'Y', 'I' and 'M' fields (summary).
**What Kiro did:** parse_dbf collects every unsupported field and refuses the file before decoding any record (MemoFieldError if any memo, else UnsupportedFieldTypeError, both with per-field reasons); upload and demo endpoints return 422 with refused + reasons; RefusalCard on the Altar and Graveyard; README Known limits; follow-up task added to spec 02 tasks.md and ticked. Backend 389 passed, 1 skipped; frontend 118 passed; build OK; live API refuses a 'Y' file.
**Correction:** none
**Kiro feature used:** spec

## Spec 05 follow-up: X-Ray compact preview

**Date:** 2026-12-03
**User prompt:** X-Ray layout polish: certificate at the top, hex collapsed to a compact card with summary and "Show full X-Ray"/"Collapse", search by field or record, field-card click auto-expands and highlights, virtual rendering (summary).
**What Kiro did:** HexDump renders a compact item list (header rows 0-2 + first-record rows, gap line) or the full dump virtually (fixed 26 px lines, overscan, jump-to-offset); XRay adds pinned highlight, record/field search with byte marking, field-card click/Enter to expand. Four existing tests now expand the view first (the default changed), and the keyboard test names the new Collapse/search tab stops; assertions unchanged. Frontend 126 passed; build OK; ritual e2e passes; live Census: 45 of 256 rows rendered.
**Correction:** none
**Kiro feature used:** spec

## Spec 06 follow-up: certificate status dots

**Date:** 2026-12-03
**User prompt:** Minimal certificate: per-check results (record count, checksum, round trip) with evidence and the first difference on failure; three status dots by the stamp with tooltips; dots or stamp expand a thin monospace panel; on the X-Ray and Ghost Diff pages (summary).
**What Kiro did:** verifier check_results() and first_difference() (PII-redacted), returned by POST /api/resurrect (verification.checks) and /proof (check_results); CheckDotsButton / CheckPanel / CheckDots shared by both pages; X-Ray fetches /proof for the dots. Updated two Ghost Diff assertions from the replaced check list to the dots, and added the dots button to the X-Ray tab-order test. Backend 393 passed, 1 skipped; frontend 133 passed; build OK; live tampered copy shows "row 1 · name · Cuming ≠ Cuming (tampered)".
**Correction:** the earlier request for a "3 of 3 checks passed" line was replaced by this status-dot design before it was built.
**Kiro feature used:** spec

## Fix: checksum canonicalisation

**Date:** 2026-12-03
**User prompt:** The Natural Earth countries file fails the checksum while the round trip passes (43,344 values equal); show the first differing column and both values, fix the root cause with one canonical form, never loosen the check, regression test with backend/tests/fixtures/ne_10m_admin_0_countries.dbf (summary).
**What Kiro did:** First canonical difference: row 26, column gdp_md (N, length 8, 0 decimals): source canonical "40000" (Decimal("40000")), table read-back canonical "4E+4" (asyncpg decoded the Postgres numeric as Decimal("4E+4")). The values are equal, so cell comparison and round trip passed; the canonical JSON used str(Decimal), which differs. Fix: one canonical_value() (Decimals in fixed-point with their own scale, so "12.50" and "12.5" still differ) used by canonical_checksum and the per-column SHA-256. Regression test fails on the old code and passes now; backend 399 passed, 1 skipped; the live API verifies the countries file (258 rows, all three checks).
**Correction:** none
**Kiro feature used:** chat

## Spec 05 follow-up: schema inspector

**Date:** 2026-12-03
**User prompt:** Replace the field cards with a compact schema inspector (#, legacy field with byte range, DBF type badge, Postgres rename and actual type pill, header provenance), 8 rows by default with fade and "Show all", search and type chips with real counts, row click / arrow keys select and auto-expand the hex view, remove inference wording (summary).
**What Kiro did:** SchemaTable.tsx; GET /api/resurrections/{id} now returns the table's actual column types (information_schema); FieldCard and the X-Ray's Inferred-label request removed (the labels API stays in the backend). Card-based tests now target rows; label lifecycle/slot tests and the Enter-on-card test removed with the features; new schema tests. Backend 400 passed, 1 skipped; frontend 131 passed; build OK; ritual e2e passes.
**Correction:** none
**Kiro feature used:** chat

## Fix: X-Ray scroll jumping

**Date:** 2026-12-03
**User prompt:** Bug: scrolling the X-Ray page jumps back up; the follow-the-highlight effect calls scrollIntoView on hover, which scrolls the window. Hover must only highlight; follow only on click or keyboard; scroll only the pane's own container (scrollTop), only when the target is out of view; selectField may scroll the page once, on click only (summary).
**What Kiro did:** Highlight state now records whether it came from hover or focus; the follow effect runs on focus only and uses scrollWithin() (sets the container's scrollTop, no-op when the container does not scroll or the target is visible); the hex jump only scrolls when the row is out of view; selectField scrolls the page only on click and only if the hex section is off-screen; arrow keys never move the page. Two tests that asserted the old hover/focus scrollIntoView behaviour were rewritten to the new rule; new scroll.test.tsx. Frontend 138 passed; build OK; ritual e2e passes; live wheel-scroll over the hex view and schema rows: 0 backward jumps.
**Correction:** the spec 05 "strong linked hover" polish made hover scroll the other pane with scrollIntoView, which scrolled the whole window and pulled the page back while scrolling. Hover now only highlights.
**Kiro feature used:** chat

## Certificate loading state

**Date:** 2026-12-03
**User prompt:** Certificate loading state on the X-Ray and Ghost Diff pages: grey pulsing dots, a status line from real progress only, elapsed timer; dots resolve then the stamp thumps in; error/timeout (>30 s) with Retry; reserved height; reduced motion (summary).
**What Kiro did:** useProof() hook (GET /proof with a 30 s timeout and Retry); PendingDots, VerifyingLine, VerifyError. The backend runs all three checks in one request and reports no per-check progress, so the line is a single "verifying N records × M fields…" with no invented stages, and all dots resolve together when the result arrives. The stamp lands after the dots with a cert-thump (none with reduced motion). Ghost Diff loads the proof on its own, with a same-structure skeleton card. Ritual and X-Ray tests now mock /proof and wait for the stamp, which lands only after verification. Frontend 144 passed; build OK; live Census card height unchanged from loading to done (194.5 px); ritual e2e passes.
**Correction:** none
**Kiro feature used:** chat

## Header facts: bento grid

**Date:** 2026-12-03
**User prompt:** Redesign Header Facts as a compact forensic metadata card: 2-column bento grid with hairlines, offset tags from the data, hover tint vs selected emerald bar, click highlights bytes, encoding box docked as a one-line footer built from data, soft badges (summary).
**What Kiro did:** HeaderFacts rebuilt: offsetTag() derives each tag from the byte-map spans (terminator computed per file, e.g. 0x60, 0x1A0, 0x240 on Census); hover = bg-white/[0.03], selected = emerald tint + 2px bar; cells select like schema rows; EncodingCallout removed and replaced by encodingFooter() inside the card (count and sample only when the backend computed evidence); Badge tones softened. Section title uses zinc-400, not zinc-500: zinc-500 is 3.8:1 on the panel, below the 4.5:1 contrast rule. The three encoding-callout tests and the "Last touched" assertion were rewritten for the new card. Frontend 150 passed; build OK; ritual e2e passes.
**Correction:** none
**Kiro feature used:** chat
## Ghost Diff: tighter naive section and unified record diff
**Date:** 2026-12-03
**User prompt:** Ghost Diff: one-line naive hero from data, four compact metric cards with tooltips, sample bar, collapsed unified record diff (padding badges, "naive would break" filter, search, row cap, next affected record), History grouped by SHA with test runs hidden; tests, build, commit, push (summary).
**What Kiro did:** naive.cell_rules() is now the single rule definition used by both the hero (simulate(), which also returns affected_rows) and the per-row ghost diff (field.naive, record.naive_dropped). RecordSlider replaced by RecordDiff (one 3-column table, ROW_CAP 10). Test runs are detected by filename prefix (app/meta/testruns.py); a test fails if the suite adds an uncovered .dbf name. Ghost Diff tests were rewritten for the removed slider and the new headline; fixture row 2 made consistent (deleted, so naive-dropped). Frontend 153 passed; build OK; backend 252 passed, 154 DB tests skipped (credentials not loaded this run). Live Census: "Naive import: 8,910 values silently altered. Lazarus: 0." (encoding 34, leading zeros 8,876).
**Correction:** none
**Kiro feature used:** chat
## Real-tool comparison: GDAL and pandas
**Date:** 2026-12-03
**User prompt:** Run GDAL (pyogrio.read_dataframe), pandas via dbfread and a pandas CSV round trip on the stored .dbf with default settings; compare with Lazarus cell by cell, classify with the naive rules plus tool error; store and cache per SHA + tool version; 30 s worker-thread timeout; lazy; show under the simulation card (summary).
**What Kiro did:** verifier/realtools.py reuses reverify's new cell_diffs() generator, naive.cell_rules() for classification and the simulation's redacted examples; migration 006 adds lazarus_meta.real_tool_runs (the store and cache); GET /api/resurrections/{id}/real-tools; RealTools.tsx under the "Naive import simulation (model)" card. Pinned pyogrio 0.13.0, geopandas 1.2.1 (read_dataframe requires it), pandas 3.1.2, dbfread 2.0.7. The CSV round trip starts from the GDAL frame. Measured, not assumed: GDAL reads declared cp1252 as latin-1 (’ and € garbled); dbfread raises UnicodeDecodeError on undeclared files. Census: GDAL 34, dbfread error, CSV 14,798. Backend 414 passed, 1 skipped (run in a one-off backend container, so the database settings stayed inside it); frontend 160 passed; build OK.
**Correction:** none
**Kiro feature used:** chat
## Séance: guard fix and compact console
**Date:** 2026-12-03
**User prompt:** Fix first: SQL that references no resurrected table (e.g. SELECT * FROM (VALUES ...)) passed all rings, so the model could invent results. Ring 1 must require a resurrected-table reference ("answer must come from the archive, not the model"); meta-questions answered from schema metadata, labelled "from schema, no query run" (summary).
**What Kiro did:** validate() in tools/guarded_query.py (shared by the Séance and MCP) now counts real resurrected-table references, excluding CTE names, and blocks at Ring 1 when there are none. The engine prompt asks for "SCHEMA: <text>" on meta-questions; ask_engine returns it as schema_answer, the endpoint returns answer_kind "schema" with no SQL, no rows, no ring reached and no query_audit_log row, and the UI shows it with "from schema, no query run" and Inferred badges. Fixed revealedStates showing "waiting" when no ring ran. Tests that relied on table-less SQL (Ring 2 timeout, read-only role, timeout cap, audit-snippet redaction) now read a real table, keeping their checks; SELECT 1 and SELECT current_user moved from "allowed" to the new rejection test. Backend 433 passed, 1 skipped; frontend 161 passed; build OK.
**Correction:** Ring 1 (built in spec 04) allowed SELECTs that read no table, so model-authored literals could be shown as archive results. It now requires at least one resurrected-table reference. A SCHEMA: answer is still model text; it is labelled and never shown as a result table.
**Kiro feature used:** chat
**Date:** 2026-12-03
**User prompt:** Compact Séance layout: single-line input with docked Ask and SQL-mode pill; preset chips with real-outcome dots; rings as a 36px icon + three pills, auto-expanding on a block; results first with row count, measured time, engine badge and collapsed View SQL; one-line audit footer (summary).
**What Kiro did:** guarded_query now returns execution_ms (measured Ring 2 wall time) and audit_seq (INSERT … RETURNING seq; the ingestor already had SELECT). Rewrote SeanceConsole, Rings (strip) and AuditStrip (footer); new SqlBlock. Chip dots come from the result (blocked, flagged cells, else ran); no dot before a run. The Séance tests were rewritten for the new controls; the shell test's "Ask the archive" button is now "Ask". Backend 434 passed, 1 skipped; frontend 165 passed; build OK; live check on Census: "10 rows · 7.1 ms · No engine · preset", "Audit #1280 · chain intact ✓".
**Correction:** none
**Kiro feature used:** chat
## Ghost Diff: real tools as hero
**Date:** 2026-12-03
**User prompt:** Make the real-tool benchmark the Ghost Diff hero and remove the simulation card; headline names the worst tool and its count; certificate directly below; record-diff filter and next-affected dots from real-tool results; Graveyard headline from real-tool totals; no "naive import" wording in the UI (summary).
**What Kiro did:** realtools.py now stores every altered cell (redacted) and the records each tool left out, builds the headline/subline/proof bar from the results, and serves the union of affected rows; migration 007 adds comparison_version so older stored runs are re-run once. Ghost rows carry real (per tool) and real_missing instead of the simulation; the Graveyard runs the tools per archive and names the worst tool. NaiveHero removed; naive rules kept in code to classify real-tool differences; the /naive endpoint stays in the API but the UI no longer uses it. Hero, record-diff and Graveyard tests rewritten for the new data. Backend 437 passed, 1 skipped; frontend 167 passed; build OK. Live Census: "A pandas CSV round trip (default settings) silently altered 14,798 values in this file. Lazarus: 0."
**Correction:** none
**Kiro feature used:** chat
## Séance: on-demand charts
**Date:** 2026-12-03
**User prompt:** Deterministic charts from guarded query results only when the question has visual intent; the keyword requests, the data decides (stat, bars, line, donut, dot map, notes); flagged/redacted cells excluded; chart first with View table/View SQL; two chart presets; tests (summary).
**What Kiro did:** seance/intent.py detects visual intent and adds a query-shape hint to the engine prompt; guarded_query returns each column's Postgres type (Ring 2's prepared statement). frontend lib/chart.ts plans the chart from the rows and types (pure, tested); Chart.tsx draws own SVG (bars, line, donut, stat card, equirectangular dot map fitted to the points, no tiles), marks animate once (off with reduced motion). Flagged results get no chart; redacted or empty cells are left out and marked in the table. Presets "Chart the top 10 states by county count" and "Plot every county centre on a map" (Ring 2's 200-row limit applies, so the map shows 200 counties). Backend 462 passed, 1 skipped; frontend 187 passed; build OK. checkDots.test.tsx failed once under load and passed alone and on rerun (unrelated timing).
**Correction:** none
**Kiro feature used:** chat
## Visual polish: benchmark and certificate
**Date:** 2026-12-03
**User prompt:** Linear/Raycast-style polish of the real-tool benchmark and certificate: app-wide surface tokens, two-tone headline, aligned instrument table with pinned Lazarus row, recessed sample diff, certificate pill/accent/copy actions; investigate the "other" class; every number, error and version from data (summary).
**What Kiro did:** Tokens (page #09090B, cards #111114 + white/8 border + inset highlight, wells #0C0C0E) in tailwind/.panel/.well; RealTools hero rebuilt as a table (ⓘ versions/settings, class pills, bars scaled to the worst tool, dashed red bar and real error pill for a failed tool, Lazarus row from the re-checked proof); CertificateCard gets VERIFIED/FAILED pill, emerald accent and glow only when every check passed, copy proof/checksum, "Download manifest". Backend: headline_parts, error_type, encoding_used per tool (pyogrio/dbfread report it), new class number_format; COMPARISON_VERSION 3. Backend 464 passed, 1 skipped; frontend 191 passed; build OK.
**"Other" investigation (Census, before the new class):** GDAL 0, dbfread 0 (it fails), CSV round trip 5,888, all in INTPTLAT (3,229) and INTPTLON (2,659), both C fields. First 10: row 1 intptlat '+41.9158651'→'41.9158651'; row 1 intptlon '-096.7885168'→'-96.7885168'; row 2 intptlat '+46.2946377'→'46.2946377'; row 3 intptlat '+34.3592729'→'34.3592729'; row 4 intptlat '+40.7835474'→'40.7835474'; row 4 intptlon '-096.6886584'→'-96.6886584'; row 5 intptlat '+40.1764918'→'40.1764918'; row 5 intptlon '-098.0468422'→'-98.0468422'; row 6 intptlat '+18.1871483'→'18.1871483'; row 6 intptlon '-065.8711890'→'-65.871189'. All 5,888 are numerically equal and the Lazarus side is the exact source text, so none are Lazarus comparison errors: read_csv turned text into numbers (sign, zero padding and trailing zeros lost). Now classed number_format ("numeric text reformatted"); "other" on Census is 0. No "empty → NaN" class: blank text and null already count as equal.
**Correction:** none
**Kiro feature used:** chat
## PII: no ID redaction on numeric columns
**Date:** 2026-12-03
**User prompt:** Val Verde County's ALAND renders as [REDACTED:NHS]: never apply ID-pattern detectors to numeric (N/F) columns; in text columns require an NHS-shaped value and an identifier-hinting column name or explicit config; review other numeric-ID patterns (summary).
**What Kiro did:** pii.redact_sample takes numeric=True for N/F columns (only a PII-named column such as PHONE can withhold a number); NHS in text columns needs nhs/patient/id in the name or PII_NHS_COLUMNS, and a 10-digit or spaced 3-3-4 value passing Modulus 11. redact_cell detects numbers by type; callers (ghost, re-verify, verify, naive/real-tool examples, labels samples) pass the field type or the raw value. guarded_query rows no longer get a second free-text pass in the envelope, which had re-fired NHS on numeric cells. Free-text redact() (questions, messages) unchanged. SSN and phone patterns need separators or a leading 0/+, so they cannot fire on plain numbers; skipping all patterns on N/F columns covers them too. New tests incl. census ALAND (Val Verde) via guarded_query and the Ghost Diff; backend 480 passed, 1 skipped.
**Correction:** the spec 03 PII guard ran the NHS detector on any 10-digit value passing Modulus 11, including numeric land areas, so real values were withheld in the UI and engine payloads. It now only checks columns meant to hold identifiers.
**Kiro feature used:** chat
## Séance: result view switch with provenance report
**Date:** 2026-12-03
**User prompt:** Replace "View SQL" with a segmented Table · Chart · Report · SQL switch (Chart only when a chart applies; default Chart with visual intent, else Table; remembered for the session); Report from data only: summary of results, exact stats, chart, provenance, Markdown download; redacted/flagged cells counted, never in stats (summary).
**What Kiro did:** guarded_query returns the tables a query read and exact Decimal stats per numeric column (tools/stats.py: min/max/sum exact, mean to 28 significant digits, NULL/redacted/flagged cells left out and counted) plus a redacted-cell count; the Séance service adds provenance from lazarus_meta.resurrections and the latest certificate, the audit chain check and a timestamp. Frontend: shared Segmented switch, lib/report.ts (summary, stats, provenance, Markdown from one structure), Report view with copyable SHA-256 and "Download report (.md)"; engine labels moved to lib/engine.ts. The SQL-mode test now expects the Table default (new rule) with SQL one click away. checkDots.test.tsx flake fixed: it clicked the stamp before it had landed; it now waits for it. Backend 485 passed, 1 skipped; frontend 197 passed (twice); build OK.
**Correction:** none
**Kiro feature used:** chat
## Design consistency pass (all pages)
**Date:** 2026-12-03
**User prompt:** Audit the Altar, X-Ray, Ghost Diff, Séance and Graveyard against design.md and fix deviations only: shared surface tokens, hairlines, compact rows, tabular-nums, soft badges; theatre only on moments; one palette; no hardcoded examples or forbidden wording (summary).
**What Kiro did:** Tokens: bone/ash/dust are zinc greys, edge is a white/5 hairline, .label-caps is 11px uppercase tracking-wider, every .font-mono gets tabular-nums. One palette: X-Ray byte-map regions now emerald/zinc/amber/rose (were cyan, violet and a second red); schema type pills are neutral soft badges (were slate/teal/violet); chart and ring SVG greys and the CRT muted grey are zinc. Glow removed from the certificate status dots (a data surface); kept on the stamp, Sigil, rings and raw bytes. Shared components: Badge gains pass/fail tones (used by the certificate pill); the Ghost Diff field filter uses the shared Segmented switch. The X-Ray colour tests now derive expected colours from KIND_COLOUR instead of pinned literals. Audit found no hardcoded example values and no forbidden wording. Live page scan: no off-palette colours on any page. Frontend 197 passed; build OK.
**Correction:** none
**Kiro feature used:** steering, chat
## Restore the certificate stamp
**Date:** 2026-12-03
**User prompt:** Restore the tilted stamp ("0 RECORDS LOST · 0 VALUES ALTERED" emerald / "VERIFICATION FAILED · <CHECK>" red) in the Resurrection Certificate on both the Ghost Diff and X-Ray, centred above the stat strip, with the thump landing (instant under reduced motion); keep the "✓ VERIFIED · 3/3 checks ●●●" header pill; one shared Stamp component; tests (summary).
**What Kiro did:** components/Stamp.tsx holds the shared Stamp and the CertificateSummary header pill (badge + dots button); lib/ritual.ts stampFromChecks builds the outcome from the re-checked results. Both certificates now have the header pill, the stamp in a centred slot above the stat strip, and the check details below it. The stamp follows the re-check when there is one (the X-Ray falls back to the creating response or stored certificate, as before), and the Ghost Diff stamp also fails on a column-proof mismatch or a failed re-verify. New stamp.test.tsx covers pass and fail on both pages, a re-check overriding a stored pass, placement, the thump and reduced motion. Frontend 204 passed; build OK; live on Census both pages show the emerald stamp and "✓ Verified · 3/3 checks".
**Correction:** the visual polish (be94e15) dropped the stamp from the Ghost Diff certificate; restored as a shared component on both pages.
**Kiro feature used:** steering, chat
## Séance: visual report
**Date:** 2026-12-03
**User prompt:** Make the Séance Report a visual one-page brief per design.md: chart whenever the shape allows (intent only picks the default view), stat tiles with labelled largest/total/smallest and documented units, a summary naming the top label and the spread, a clickable proof chain (source → certificate → rings → engine → audit), column stats collapsed, Markdown with a text bar list; confirm blocked/flagged queries show SQL with the ring explanation (summary).
**What Kiro did:** lib/report.ts rebuilt (mainMetric from the rows, tiles, summary with max/min ratio, proof-chain nodes from the real provenance/rings/audit records, barList, Markdown with the same content); Report.tsx: tiles, summary, chart (its own plan: shape rules with any intent), "All column stats ▾", proof chain that expands per node (full SHA-256 with copy, ring details, SQL, local time) and stacks on narrow screens. Chart labels prefer a name-like text column (NAMELSAD over STATEFP). Units only from lib/units.ts (ALAND/AWATER m², per the TIGER/Line field definitions); aliases get none. Compact numbers keep one decimal when abbreviated (26.0B). Blocked queries already opened the ring details with the SQL; flagged (Ring 3) results did not: they now open with Ring 3's explanation and the SQL, the Ring 3 pill amber (new test; two older tests now use a clean, unflagged result for the collapsed case). Frontend 208 passed; build OK; live: water-area preset (no visual intent) charts in the Report, "Largest · Lake and Peninsula Borough · 26.0B m²".
**Correction:** a Ring 3-flagged query used to keep its ring explanation and SQL collapsed; fixed.
**Kiro feature used:** steering, chat
## Séance: visual report
**Date:** 2026-12-03
**User prompt:** Make the Séance Report a visual one-page brief per design.md: chart whenever the shape allows (intent only picks the default view), stat tiles with labelled largest/total/smallest and documented units, a summary naming the top label and the spread, a clickable proof chain (source → certificate → rings → engine → audit), column stats collapsed, Markdown with a text bar list; confirm blocked/flagged queries show SQL with the ring explanation (summary).
**What Kiro did:** lib/report.ts rebuilt (main metric from the rows, tiles, summary with the max/min ratio, proof-chain nodes from the real provenance, ring and audit records, a text bar list, Markdown with the same content); Report.tsx shows tiles, the summary, the chart (its own plan: shape rules with any intent), "All column stats ▾" and a proof chain that expands per node (full SHA-256 with copy, ring details, SQL, local time) and stacks on narrow screens. Chart labels prefer a name-like text column (NAMELSAD over STATEFP). Units only from lib/units.ts (ALAND/AWATER m², per the TIGER/Line field definitions); aliases get none. Abbreviated numbers keep one decimal (26.0B). Frontend 208 passed; build OK; live: the water-area preset (no visual intent) charts in the Report, "Largest · Lake and Peninsula Borough · 26.0B m²".
**Correction:** blocked queries already opened the ring details with their SQL, but a Ring 3-flagged query kept them collapsed. Flagged results now open with Ring 3's explanation and the SQL, the Ring 3 pill amber (new test; two older tests now use an unflagged result for the collapsed case).
**Kiro feature used:** steering, chat

## Navigation: remember current resurrection
**Date:** 2026-12-03
**User prompt:** Keep a current resurrection across tabs (URL hash + sessionStorage); the X-Ray tab opens it; "+ New resurrection" on the X-Ray goes to the Altar; Ghost Diff defaults to it and the Séance pre-selects its table; any picker updates it everywhere; a stale id falls back to the Altar quietly; tests (summary).
**What Kiro did:** lib/current.ts keeps the id in sessionStorage (try/catch) and broadcasts changes. App sets it from #/xray/<id> and #/ghost-diff/<id> (History links, the Ghost Diff picker, the jump after a resurrection) and drops a stored id the API reports as 404. Nav's "Altar & Hex X-Ray" links to #/xray/<current> or #/altar. X-Ray: "+ New resurrection" link next to Replay reveal; a 404 for the current id goes to #/altar quietly. Ghost Diff opens the current id (not the latest) and writes it into the URL. The Séance has a compact Archive picker (default: the current resurrection, "All archives" lifts the scope locally) and sends resurrection_id with questions. The X-Ray keyboard-order test now includes the new link's tab stop. New navigation.test.tsx (7 tests). Frontend 215 passed; build OK; live check passes each step.
**Correction:** none
**Kiro feature used:** chat

## Header and history drawer
**Date:** 2026-12-03
**User prompt:** One 56px top bar (wordmark · four tabs · live status dots with label on hover/focus · History button with clock and count); History as a full-height slide-over drawer (default closed, backdrop, closes on outside click/Esc/×/pick, focus trap, aria-modal, focus back to History); compact drawer rows; Altar sample chips through the existing demo endpoint (summary).
**What Kiro did:** Header now holds the wordmark, Nav and StatusBadges (dots with an aria-label, tooltip on hover and focus) and the History button (count = source files, test runs excluded). HistoryDrawer: fixed left w-80, translucent with backdrop-blur, dimmed backdrop, focus trap, Esc/×/backdrop/pick close it, focus returns to History, slide-in off with reduced motion. One fetch in App feeds the count and the drawer. Rows: filename, encoding pill, "7×" uploads, relative time (lib/time relativeTime: "Today, 07:25"), current row = emerald left bar + tint; grouping by SHA-256 and "Show test runs" kept. The left gutter is gone; content is centred. Altar: "Try a sample" chips (Census counties, Natural Earth countries, Haunted file) replace the single Census button; Natural Earth countries added to the existing demo allowlist (DEMO_FILES), no new endpoint. The drawer closes on a page change keyed on view+id (jsdom repeats hashchange for the same hash). Tabs scroll sideways on narrow screens so the status tooltips are not clipped. Tests: header.test.tsx (8), sample-chips test, a countries demo test; the old "Hide history" and "Try the Census archive" assertions now target the drawer's × and the chip. Backend 486 passed, 1 skipped; frontend 225 passed; build OK.
**Correction:** none
**Kiro feature used:** steering, chat

## Navigation: remember current resurrection (Part 2)
**Date:** 2026-12-03
**User prompt:** Same Part 2 as the previous request: current resurrection across tabs, X-Ray tab link, "+ New resurrection", Ghost Diff default, Séance pre-selection, picker propagation, quiet fallback.
**What Kiro did:** Already shipped in 5d27124 with navigation.test.tsx; re-checked with the new header and drawer: picking a History row sets the current id (and closes the drawer), the drawer marks the current row, all 7 navigation tests pass. No new commit needed for this part.
**Correction:** none
**Kiro feature used:** chat

## Altar polish
**Date:** 2026-12-03
**User prompt:** Altar as a moment page: canvas #07080A with an emerald radial glow behind the drop zone and a faint dot grid; hero card #0D0F12, white/8 border, inset highlight, 16px radius; smaller headline and tighter spacing so the circle, "Choose a file" and the chips fit above the fold at 1440×900 and 1366×768; emerald-only gradient "DB" with a soft glow; emerald glass "Choose a file"; rings pulse emerald on drag-over (instant with reduced motion); test (summary).
**What Kiro did:** Altar renders a fixed canvas layer (#07080A, dot grid at 3%, Altar only) and the hero card (.altar-card: #0D0F12 with the specified radial-gradient at 50% 62%, rounded-2xl, white/8 border, inset highlight). The glow is on the card, not the canvas: the opaque card would hide a canvas glow, and on the card the same gradient sits behind the drop circle. Headline text-4xl md:text-5xl zinc-100, "DB" emerald-300 → emerald-400 bg-clip-text with a drop-shadow, subtitle zinc-400, spacing tightened. "Choose a file" uses the emerald glass tint. The drag state keeps its pulse and adds a static emerald glow, so reduced motion still shows it at once. New e2e/altar-check.mjs (npm run e2e:altar): all in view at both sizes, with and without reduced motion, and drag-over toggles. Fixed e2e/ritual-check.mjs, which still clicked the removed "Try the Census archive" button (now the "Census counties" chip); both pass. Frontend 225 passed; build OK.
**Correction:** the ritual e2e check had been broken since the sample chips replaced the Census button (Header and history drawer commit); fixed here.
**Kiro feature used:** steering, chat

## Navigation: only user choices set the current resurrection

- **Date/time:** 2026-12-03
- **User prompt:** Bug: opening Ghost Diff with no current resurrection silently made the latest one current, so the Altar tab jumped to its X-Ray. Only explicit user actions may set it; Ghost Diff shows a "Pick a resurrection" empty state; add navigation tests; build must pass.
- **What Kiro did:** `GhostDiffPage.tsx` no longer defaults to the latest or calls `setCurrent`; new pick state with picker, 3 recent chips, and sample chips when History is empty. Six new tests in `navigation.test.tsx`; four test files now pass `id={ID}`. Frontend 231 passed, tsc and build OK.
- **Correction:** Ghost Diff defaulted to the latest resurrection and set it as current, so the Altar tab jumped to an X-Ray the user never chose; now only user actions set it.
- **Kiro feature used:** chat

## Navigation: reload starts fresh

- **Date/time:** 2026-12-03
- **User prompt:** "Change: keep the current resurrection only in memory and the URL hash, not sessionStorage, so a full page reload with no id in the URL starts fresh at the Altar. Links with an id (#/xray/<id>, #/ghost-diff/<id>) still open that resurrection. Update tests. Commit "Navigation: reload starts fresh", push."
- **What Kiro did:** `lib/current.ts` now holds the id in a module variable (no sessionStorage); `test/setup.ts` resets it after each test. Navigation tests simulate a real reload with `vi.resetModules()`: bare tab starts at the Altar, id links open their resurrection. Frontend 233 passed, tsc and build OK; live check after rebuilding the frontend container.
- **Correction:** The previous fix still restored a stored id after a reload (including ones saved by the old bug), so the user saw no change; the current id is no longer stored.
- **Kiro feature used:** chat

## Historic England sample (OGL)

- **Date/time:** 2026-12-03
- **User prompt:** Add the Historic England Scheduled Monuments .dbf (OGL v3.0) with ATTRIBUTION.md and README credit; resurrect it and report real results; add an Altar sample chip with facts from the data; check it shows in the Graveyard; check the production seed; tests; commit "Add Historic England sample (OGL)", push.
- **What Kiro did:** Moved the file into `sample-data/graveyard/` (it was in `sample-data/`) and added `ATTRIBUTION.md` and a README Data sources section. Results: 20,006 records, 10 fields, header date 2026-12-03. Encoding utf-8 (Detected): the language-driver byte is 0x00 and the file decodes strictly as UTF-8 (24 non-ASCII bytes, e.g. curly apostrophes). The first run failed the round trip on `area_ha`. Root cause: `export_dbf` wrote N/F values as `float` rounded to the declared 11 decimals, but the file stores values such as `2.14314221291e-01` (12 significant digits). The exporter now writes the exact value (fixed point, else scientific, else it refuses) and never rounds. After the fix: record count, SHA-256 checksum and round trip all pass. Real tools: GDAL 7 values altered, pandas CSV round trip 7 (all UTF-8 curly quotes read as cp1252), pandas + dbfread refused the file (UnicodeDecodeError, ascii). Lazarus refused nothing. Altar chip reads its facts from `/api/graveyard`, whose file facts are now cached per path/size/mtime. Backend 493 passed (1 skipped), frontend 235, build and e2e:altar OK.
- **Correction:** none
- **Kiro feature used:** chat, property-based testing

## Spec 08: production deploy

- **Date/time:** 2026-12-03
- **User prompt:** Spec 08-deploy: single Ubuntu 24.04 VM (GCP e2-medium) with docker-compose.prod.yml (postgres, backend, PostGraphile v4 pinned, Caddy on 80/443), multi-stage frontend served by Caddy, automatic HTTPS for SITE_HOST, forwarded-IP rate limiting, healthchecks, .env.prod.example, first-boot seed, 50 MB limit and timeouts, scripts/deploy.sh, DEPLOY.md, compose config and local smoke checks; host 34-39-122-134.sslip.io.
- **What Kiro did:** Spec docs in `.kiro/specs/08-deploy-and-submission/`. Added `docker-compose.prod.yml`, `deploy/Caddyfile`, `frontend/Dockerfile.prod`, `backend/db/prod/postgraphile-watch.sql` (PostGraphile runs as lazarus_readonly only; watch fixtures installed once by the superuser at first boot), `backend/app/seed.py` + tests, `.env.prod.example`, `scripts/deploy.sh`, `DEPLOY.md`. Smoke run (localhost, internal TLS): SPA + fallback, /api/health ok, /graphql with seeded tables and no mutations, watch picks up a new table, spoofed X-Forwarded-For still hits 429, 52 MiB → 413 at Caddy, 50.5 MiB → 413 from the backend, seed ran once (4 files verified), dump/restore tested. Backend 498 passed (1 skipped).
- **Correction:** none
- **Kiro feature used:** spec

## Navigation: New resurrection clears the current file

- **Date/time:** 2026-12-03
- **User prompt:** Bug: "+ New resurrection" opened the Altar but the Ghost Diff tab still showed the previous resurrection until a reload. Clear the current id on "+ New resurrection", make a new upload or sample current everywhere at once, and make Ghost Diff follow current-id changes while mounted.
- **What Kiro did:** `XRay.tsx`: "+ New resurrection" calls `setCurrent(null)`. `GhostDiffPage.tsx` follows the live current id, refetches on every change and drops a cleared id from the URL. `SeanceConsole.tsx` refetches its archive list when the current id changes. Five new navigation tests; the two "+ New resurrection" ones fail without the fix. `test/setup.ts` and the navigation test helpers now wait for jsdom's late `hashchange` events. Frontend 239 passed, tsc and build OK; browser check on the rebuilt dev stack.
- **Correction:** "+ New resurrection" only changed the URL and kept the previous current id, and Ghost Diff read the id once at mount, so it kept showing the old file. Now the link clears it and every page follows changes at once. The existing test that expected the id to be kept now expects it cleared.
- **Kiro feature used:** chat

## Spec 10: projects

- **Date/time:** 2026-12-03
- **User prompt:** Spec 10-projects on branch feature/projects: projects grouping several .dbf files (data model + API, project page, project context everywhere, honesty notes); commit per task, merge only after approval.
- **What Kiro did:** Task A: spec docs in `.kiro/specs/10-projects/`; migration `008-projects.sql` (projects table, nullable `resurrections.project_id`); `project_id` through loader and pipeline; `app/projects/` API (create, detail with per-file status and totals, summary, demo id, multi-file upload), rate limit, `security_events` audit rows; single-file dedupe and listing limited to project-less files. 14 new tests; backend 512 passed (1 skipped).
- **Correction:** none. Deviations flagged to the user: demo project named "Demo project: heritage archives" (no file is from Census 2000); projects are unlisted but their tables stay readable via the public GraphQL API, so History lists only projects this browser opened.
- **Kiro feature used:** spec
- **Date/time:** 2026-12-03
- **User prompt:** "yes" (continue with Spec 10 Task B: project page, Altar "Create a project", History projects, demo project seed).
- **What Kiro did:** Routes `#/project/<id>` and `#/project/<id>/file/<rid>`; `ProjectPage` (totals strip, multi-file drop zone with one request per file, compact file table with verification dots, time of death, tool totals); `ProjectCrumb` above a project file's X-Ray; Altar `ProjectStart` (create, open the demo project); History "Projects" section from `lib/projects.ts` (this browser's projects); seed adds the demo project (`seed_key` demo, idempotent). Browser check found the project form nested inside the Altar upload form (Create reloaded the page); it is now a group, with a test for no nested forms. Frontend 249 passed, backend 512 passed (1 skipped), tsc, build and e2e:altar OK.
- **Correction:** none
- **Kiro feature used:** spec
- **Date/time:** 2026-12-03
- **User prompt:** "yes" (continue with Spec 10 Task C: current project, breadcrumb and switcher in X-Ray, Ghost Diff and Séance, Séance scoped to the project's tables), then: run the backend suite in two halves and commit if both pass.
- **What Kiro did:** Current project in `lib/current.ts`; `ProjectBar` (breadcrumb plus switcher limited to the project) in X-Ray, Ghost Diff and Séance. Ring 1 `scope` in `guarded_query`, so tables outside the project are blocked with "'x' is not in this project"; the engine schema covers every project table; `project-counts` preset with quoted filenames. Fixed the engine retry wording and limited `demo_tamper.py` to the single-file Census table. Frontend 254 passed, tsc and build OK; backend in two halves: 418 passed (1 skipped) and 100 passed.
- **Correction:** The user diagnosed the interrupted full backend runs as the command time limit (not a manual stop) and asked for two halves. One half-1 failure (health 503 after table churn) passed when ordered first; one half-2 failure came from an interrupted run still running in the background, and passed on rerun.
- **Kiro feature used:** spec
- **Date/time:** 2026-12-03
- **User prompt:** "... If both halves pass, tick Task C, log it, commit, push the branch, then do Task D." (Task D: the unlisted note, no accounts, no deletion.)
- **What Kiro did:** Project page note (amber, `role="note"`): "Projects are unlisted, not private: anyone with this link can view them. Their tables can also be read through the public read-only GraphQL API." A test checks the note and that no delete or remove control exists; the backend test already checks that there are no DELETE, PUT or PATCH routes under `/api/projects`. Frontend 255 passed, tsc and build OK; backend halves 418 passed (1 skipped) and 100 passed; browser check of the note, the project Séance scope, the record-count preset chart, and Ring 1 blocking a table outside the project.
- **Correction:** none
- **Kiro feature used:** spec
- **Date/time:** 2026-12-03
- **User prompt:** "yes let'd go" (approval to merge `feature/projects` into `main`).
- **What Kiro did:** Merged `feature/projects` (Spec 10 Tasks A to D) into `main` with a merge commit; `main` had not moved since the branch was created, so the merged tree is exactly the tested branch (frontend 255 passed, backend halves 418 passed (1 skipped) and 100 passed, tsc and build OK).
- **Correction:** none
- **Kiro feature used:** spec
## Altar: sweep and proof strip

- **Date/time:** 2026-12-03
- **User prompt:** Altar polish on main: keep "Create a project" and the sample chips; chip subtitles generated from the files (record count · encoding); slow emerald conic sweep, faster with "Release to resurrect" on drag-over, none with reduced motion; a three-claim strip at the bottom of the hero card; no unsupported claims; everything above the fold at 1440×900 and 1366×768.
- **What Kiro did:** New `GET /api/demo/samples` (facts read by the Lazarus parser, cached per file) replaces the Altar's Graveyard request; every chip shows "N rows · ENCODING" from it, or no facts when unknown. `altar-sweep` (8 s, 1.6 s while dragging, hidden with reduced motion); `ProofStrip` with the three claims; tighter layout (300 px circle, one control row with "Create a project"), so the card ends at y=708. Tests for chip facts, drag state, strip claims, absent claims and the new endpoint; `e2e:altar` extended (fits, sweep, facts). Frontend 258 passed, tsc, build and e2e:altar OK; backend halves 420 passed (1 skipped) and 100 passed.
- **Correction:** none
- **Kiro feature used:** chat
## Verified SQL export

- **Date/time:** 2026-12-03
- **User prompt:** Verified SQL export on main: `GET /api/resurrections/{id}/export.sql` (header comment, CREATE TABLE with the same types, COMMENT ON COLUMN with the .dbf type and encoding provenance, COPY data with `_lazarus_row` and `_lazarus_deleted`, read as lazarus_readonly, verified only (409 otherwise), rate-limited); a proof test loading it into a fresh schema; "Download verified SQL" next to "Download manifest".
- **What Kiro did:** `verifier/export_sql.py` (Postgres writes the data with `COPY (SELECT ...) TO STDOUT`; refuses with 409 unless the certificate is verified and the table still matches its checksum); `app/version.py`; the endpoint with its own rate limit; the UI link (verified certificates only). Tests: census and countries exports load into a fresh schema with the certificate's checksum; quotes, tabs, backslashes, line breaks, `\.` and non-ASCII survive; 409 for no certificate and for a tampered table; 404; rate limit; deterministic apart from the export time. Frontend 258 passed, tsc and build OK; backend 420 passed (1 skipped), 58 and 48 passed; the Historic England export loaded with real psql (20,006 records).
- **Correction:** none
- **Kiro feature used:** chat
- **Date/time:** 2026-12-03
- **User prompt:** Follow-up to "Verified SQL export": no wall-clock time in the header (use the resurrection's created_at) and byte-identical exports; BEGIN; ... COMMIT; around the whole file; unqualified table names, with the proof test loading via search_path; COPY ended by \. on its own line, rows in _lazarus_row order.
- **What Kiro did:** `export_sql.py`: the header's "Exported at" (wall clock) is now "Resurrected" (`created_at` from `lazarus_meta.resurrections`). The other three points already held in the code; new tests pin them: two exports, 1.1 s apart, are byte-identical; BEGIN;/COMMIT; are the first and last statements; no schema in the SQL; the \. line and ascending `_lazarus_row`; the proof test loads through search_path only. Backend 420 passed (1 skipped), verifier 60, parsers 48; frontend 258, tsc and build OK.
- **Correction:** The first export put the wall-clock export time in the header, so two downloads differed; it now uses the resurrection's own time.
- **Kiro feature used:** chat
## Landing de-clutter

- **Date/time:** 2026-12-03
- **User prompt:** Landing de-clutter on main: encoding override and Resurrect hidden until a file is chosen (short fade); three one-click sample chips in one row (Historic England, Natural Earth, Haunted file) with record counts from the files; one muted project link under the samples; the three status dots replaced by a "n/3 checks live" pill listing each check on hover or focus.
- **What Kiro did:** `Altar.tsx`: `ALTAR_SAMPLES` (three short labels, `lg:flex-nowrap`), subtitles "N rows" from `/api/demo/samples`, `upload-controls` only once a file is chosen (`fade-in`, instant with reduced motion), `ProjectStart` as one muted line ("Several related files? Create a project · Open the demo project →"). `StatusBadges.tsx`: one pill (emerald / amber / rose), a button with `aria-expanded`, and a panel on hover, focus or click (Esc closes) listing the three checks with their state in text. Tests updated for the changed requirements and new ones added; `e2e:altar` checks one chip row, hidden controls and the project link at 1440×900 and 1366×768. Frontend 262 passed, tsc, build and e2e:altar OK.
- **Correction:** none. Noted to the user: the Census sample leaves the Altar; it stays reachable from the Ghost Diff and the Séance, but the Graveyard lists only `sample-data/graveyard/`.
- **Kiro feature used:** chat
## Certificate: compact layout

- **Date/time:** 2026-12-03
- **User prompt:** Ghost Diff: compact the Resurrection Certificate: one header row (title, pill, n/n checks + dots, real results, badge, actions); stat strip and a ~60% stamp in one body row; a slim checksum line; column-level proof collapsed unless a column failed; one footer row (Re-verify, Try to rewrite history, audit chain); no "fuzz", "cryptographic", "attestation" or "signed" except "unsigned".
- **What Kiro did:** Rewrote `CertificateCard.tsx` and `CertificatePending` (same shape, so nothing jumps): records lost from header vs table rows, "0 values altered" only when verified; `ColumnProof` (auto-opens in red on failure); the stamp is the shared component inside a `scale-[0.6]` wrapper (thump kept, instant with reduced motion; X-Ray unchanged); `Reverify` renders the single footer row with the chain passed in. Tests updated for the changed layout, plus new ones for failing results, an expanded failed proof and the "fuzz" ban. Frontend 264 passed, tsc and build OK; browser check: card 301 px, one footer row.
- **Correction:** The requested tooltip "W3C PROV-style JSON-LD, not signed" contained "signed", which point 6 and the existing test forbid; it reads "W3C PROV-style JSON-LD, unsigned" (flagged to the user).
- **Kiro feature used:** chat
## Ghost Diff: final polish

- **Date/time:** 2026-12-03
- **User prompt:** Final Ghost Diff polish: certificate header on one line (title, pill, "3/3 checks" + labelled dots, one right-aligned "Export ▾" menu: Verified SQL, Manifest (unsigned), Copy proof); checksum as "sha256: <first 8>…<last 8>" with the full value on hover and Copy; no page subtitle; the .cpg line as the eyebrow "Default settings · .dbf without .cpg"; records × fields as the headline's tooltip; no forbidden words.
- **What Kiro did:** `ExportMenu` (menu button: Enter/Space/ArrowDown open, arrows move, Esc closes and returns focus, click outside closes; Verified SQL disabled unless verified) in a `lg:flex-nowrap` header; `shortSha`; `eyebrow()` from the tools' `cpg_present`; headline `title` with records × fields; page subtitle removed. Results text and the hash-based badge left the header, as the requested header list omits them. Tests updated. Frontend 264 passed, tsc and build OK; browser check: one 28 px header line at 1366 and 1440.
- **Correction:** none. The manifest tooltip stays "W3C PROV-style JSON-LD, unsigned" (no bare "signed").
- **Kiro feature used:** chat
## Ghost Diff: copy edit

- **Date/time:** 2026-12-03
- **User prompt:** Ghost Diff copy edit, text only: eyebrow "REAL TOOLS · DEFAULTS · .DBF WITHOUT .CPG"; headline "Standard tools altered N values. Lazarus: 0." (or "read this file correctly"); "<n> cells compared" footer; failed-tool pill shows the error type only; Lazarus "verified ✓"; "Certificate" header with a small "hash-based" badge; stat strip Rows / Columns / Property tests / Dormant; stamp "0 LOST · 0 ALTERED" / "FAILED · <CHECK>"; "Column proof · n/n ✓"; "Re-verify"; "Audit #n · chain intact ✓"; "Record diff · row 1 of N".
- **What Kiro did:** Text edits in `RealTools.tsx` (headline composed from the tool totals, falling back to the backend text when no tool ran), `CertificateCard.tsx`, `Reverify.tsx`, `RecordDiff.tsx` and the shared stamp text in `lib/ritual.ts` (the X-Ray stamp changes too, so the two stay identical). The full title "Resurrection Certificate" and the last-touched date moved into tooltips. Tests updated for the changed text only (plus "fuzz" in the hero's forbidden-word check). Frontend 264 passed, tsc and build OK; browser check of every string on a real resurrection.
- **Correction:** none
- **Kiro feature used:** chat
## Ghost Diff: segmented bars and cleaner labels

- **Date/time:** 2026-12-03
- **User prompt:** Benchmark polish: per-tool bars split by damage class (encoding rose, leading zeros amber, number format amber-300, other zinc) with counts on hover and a legend in the VALUES header; eyebrow "BENCHMARK · DEFAULT SETTINGS · NO .CPG"; "<n> cells compared" as a top-right badge; sample labels "<tool> · <encoding>" and "Lazarus · <encoding> · row · COLUMN"; control characters as boxed hex chips; picker shows only the source filename.
- **What Kiro did:** `RealTools.tsx`: `segmentsOf` (a dropped deleted record counts one value per field, so the segments sum to the tool's total), `SEGMENT_TONE` (float with number format, deleted with other), the legend, the eyebrow, the badge, `Printable`/`valueParts` (hex chips; tooltips use [86]). Chips in the record diff too; the picker shows the filename with the table in a tooltip. Found and fixed: `tailwind.config.js` defined `amber` as a single colour, which removed Tailwind's amber shades, so every `amber-<n>` class (status pill "partial", project totals, unlisted note) produced no CSS; `amber` is now the default scale plus `DEFAULT: #F2B84B`. Frontend 267 passed, tsc and build OK; browser check on Census and Historic England.
- **Correction:** none (the amber classes were Kiro's own earlier bug, found here).
- **Kiro feature used:** chat
## Offline verifier

- **Date/time:** 2026-12-03
- **User prompt:** Offline verifier: `tools/verify.py` (standard library only, Python 3.9+, no Lazarus imports) hashes the .dbf, parses it and the export's COPY block itself, recomputes the canonical checksum, compares count, every value and the checksum, and prints PASS/FAIL with the first mismatch; `docs/canonical-form.md` linked from the README; "Offline verifier (verify.py)" in the Export menu with the command as a tooltip; tests on census, countries and Historic England, a tampered export, a different .dbf, and a clean standard-library environment.
- **What Kiro did:** `tools/verify.py` (348 lines); `docs/canonical-form.md` (the full spec); a README section. The export header gains "Encoding:" (the verifier decodes with it) and a "Verify offline" line. `GET /api/offline-verifier/verify.py` serves the file (`tools/` mounted read-only in both compose files); the Export menu item's tooltip shows the exact command. `tests/verifier/test_offline_verifier.py` runs it with `python -I -S` and an empty environment, and checks that it imports only the standard library and parses as Python 3.9. Backend: rest 420 passed (1 skipped), verifier 70, parsers 48; frontend 268, tsc and build OK. Run from the Windows host: Historic England passes (240,072 cells); a one-letter change fails at row 1, column name.
- **Correction:** none
- **Kiro feature used:** chat
## Séance: view resets per answer

### 2026-12-04 05:36
- **User prompt:** Séance: reset the result view for every new answer (remove the session memory of the last view); defaults Chart/Table, blocked or flagged on SQL, typed SQL on Table; remove the sessionStorage key.
- **What Kiro did:** SeanceConsole.tsx: removed the view key and its storage write, added defaultView(result, charted), clears any stored lazarus:seance:view on load, keys ResultPanel on executed_at too. New seanceView.test.tsx (6 tests); updated 3 tests that encoded the old memory. Vitest 274 passed; tsc and build OK.
- **Correction:** The Séance remembered the last chosen view in sessionStorage across answers, so a new answer could open on SQL; each result now opens on its own default.
- **Kiro feature used:** chat, steering

### 2026-12-04 05:47
- **User prompt:** Séance: simplify result views to Report · Table · SQL (chart only inside Report), every successful answer opens on Report, blocked/flagged on the ring explanation with SQL; reset per answer; no sessionStorage view key.
- **What Kiro did:** SeanceConsole.tsx: removed the Chart view, VIEWS = Report · Table · SQL, defaultView → report (sql when blocked/flagged); Report shows the chart whenever the shape allows, or the no-chart note when a chart was asked for. NO_NUMERIC_NOTE now points to the table. Rewrote seanceView.test.tsx (9 tests), updated chart/report/console tests. Vitest 278 passed; tsc and build OK.
- **Correction:** The previous change kept a separate Chart view and opened answers on Table or Chart; the user wanted the chart only inside Report and every successful answer to open on Report.
- **Kiro feature used:** chat, steering

### 2026-12-04 05:53
- **User prompt:** Flagged results: remove the separate "Flagged query SQL" block from the ring details; flagged results open on the SQL view with the ring explanation above it, SQL shown only there; blocked results keep their SQL in the explanation.
- **What Kiro did:** Rings.tsx: dropped the flagged SqlBlock (blocked SQL unchanged). Updated seance.test.tsx and seanceView.test.tsx to assert one SQL block, in the SQL view below the explanation. Vitest 278 passed; tsc and build OK.
- **Correction:** Flagged results showed their SQL twice (ring details and SQL view); now once.
- **Kiro feature used:** chat, steering

## Spec 11: ingest

### 2026-12-04 06:40 Task A: instant header peek
- **User prompt:** Spec 11-ingest (tasks A-F, flags, limits, security events); Task A: client-side header peek in the drop circle.
- **What Kiro did:** Spec docs in .kiro/specs/11-ingest; lib/peek.ts (two Blob slices, capped at min(header_length, 65,535) bytes and 255 fields, never throws); Altar shows rows · columns · dialect · last updated · declared encoding, or 'Not a readable .dbf header' with Resurrect disabled. Parity fixture (real headers + server facts) checked by a backend test and a frontend test. Vitest 294 passed, build OK; backend parity 4 passed.
- **Security decisions:** no network call; file name rendered as text; every read bounds-checked; fields wider than the record or a size short of header + rows x record length are refused. Test helpers now pick a real minimal .dbf (tinyDbf) instead of zero bytes.
- **Correction:** none
- **Kiro feature used:** spec, steering

### 2026-12-04 07:14 Task B: .cpg sidecar pairing
- **User prompt:** Spec 11 Task B: accept a .dbf with its .cpg (flag INGEST_CPG); precedence override > .cpg > header > detection; allowlist; SHA-256 on certificate and manifest.
- **What Kiro did:** app/ingest (limits, security events, cpg allowlist, features endpoint), flags in config/prod compose/.env examples, migration 009 (sidecar_files, resurrections.sidecars/provenance), parse_dbf declared_encoding, Altar pairing + certificate sidecar line. Backend 455+70+52 passed; vitest 33 files passed; build OK.
- **Security decisions:** .cpg read at most 65 bytes; only allowlisted codec names reach a decoder (never codecs.lookup on file text); rejection reasons never quote the file; events hold kind/size/name only. A wrong-but-valid .cpg cannot be caught by strict decoding, so a warning is added when bytes are also valid UTF-8. Sidecar listings are not in the certificate row's hash (audit tables are admin-owned).
- **Correction:** none
- **Kiro feature used:** spec, steering

### 2026-12-04 07:22 Task C: CLI
- **User prompt:** Spec 11 Task C: lazarus resurrect / verify CLI in backend/cli, exit codes 0/1/2, TLS always verified, no secrets as arguments, --force for --cert, timeouts.
- **What Kiro did:** backend/cli (pyproject entry point lazarus = lazarus.cli:main, stdlib only, tools/verify.py vendored byte-identical), README Command line section. tests/cli: 25 passed against the real app under uvicorn and stub servers (failed verification, HTTP 500, redirect, non-JSON, slow, unreachable, self-signed TLS), real and tampered export.
- **Security decisions:** ssl.create_default_context only (trust via the standard SSL_CERT_FILE, never a flag); http only for loopback; redirects refused; responses capped at 32 MB; LAZARUS_TOKEN from env only, never printed or written; --cert created exclusively unless --force (then atomic replace).
- **Correction:** none
- **Kiro feature used:** spec, steering

### 2026-12-04 07:51 Task D: dBASE III memo (.dbt)
- **User prompt:** Spec 11 Task D: read M fields from a dBASE III .dbt (flag INGEST_MEMO_DBT), bounds-checked, limits, memo in checksum/proofs/re-verify/round trip, .dbt SHA-256 on the certificate.
- **What Kiro did:** app/ingest/dbt.py (reader checks + MemoWriter), parse_dbf memo=, M type in normaliser/loader/exporter (0x83 + .dbt)/round trip/re-verify (stored .dbt)/ghost chips/benchmark (tools get the .dbt; runs keyed by both hashes); Altar .dbt pairing. tests/ingest/test_dbt.py (21, hand-built fixtures, dbfread oracle, tamper re-verify). Backend 501+70+52, vitest 34 files, build OK.
- **Security decisions:** every pointer checked (block 0 = header, past end, non-digits, dBASE IV FF FF 08 00 block); reads capped at 1 MB per memo and 50 MB per .dbt; NUL in memo refused (Postgres text); dBASE IV/FoxPro versions and .fpt refused; memo refusals logged as security_events without contents. Offline verifier does not cover memo tables (documented).
- **Correction:** none
- **Kiro feature used:** spec, steering, property-based testing (oracle parity)

### 2026-12-04 08:02 Task E: zip to project
- **User prompt:** Spec 11 Task E: POST /api/projects/import-zip (flag INGEST_ZIP), 'Resurrect as project' on the Altar, zip limits and name rules, sidecar pairing, per-file results, 'n of m verified'.
- **What Kiro did:** app/ingest/zipsafe.py (plan-then-extract, streamed caps, temp dir always removed), import-zip endpoint (project named after the zip, provenance kind zip with zip SHA-256 and entry), Altar zip card with summary, failures and ignored entries; project totals now read 'n of m verified'. tests/ingest/test_zip.py 24 passed; backend group 525 passed; vitest 35 files; build OK.
- **Security decisions:** every entry checked before any byte is extracted; names flattened to sanitised base names, duplicates refused after case-folding; nested archives refused by extension and by magic bytes; actual bytes counted against min(type limit, compressed x 100) and the 200 MB total, so a lying header is caught while streaming; a refused zip creates no project and writes one security event (names, never contents).
- **Correction:** none
- **Kiro feature used:** spec, steering

### 2026-12-04 08:14 Task F: paste a link
- **User prompt:** Spec 11 Task F: POST /api/resurrect-url (flag INGEST_URL) with full SSRF defences, 'or paste a link' field, provenance on the certificate.
- **What Kiro did:** app/ingest/fetch.py (URL rules, exact host allowlist, own DNS + address checks, pinned-IP TLS with SNI/Host, redirect re-validation, streamed 50 MB cap, 10 s connect / 30 s total, magic bytes), endpoint with per-client 5/h and global limits (zip links go through the Task E import), Altar link field, certificate 'Retrieved from' line. tests/ingest/test_url.py 43 passed (mocked network plus one real TLS check on 127.0.0.1:443). Backend 568+70+52, vitest 36 files, build OK.
- **Security decisions:** any non-global address refuses (IPv4-mapped, 6to4 and Teredo forms unwrapped); IP literals never match the allowlist; redirects re-run every rule including DNS; Accept-Encoding identity; content type and extension ignored; URL provenance (final URL, resolved IP, redirects) stored with the resurrection.
- **Correction:** none
- **Kiro feature used:** spec, steering

### 2026-12-04 08:15 Spec 11 finish: security-ingest.md
- **User prompt:** At the end, write docs/security-ingest.md: the threat model, every limit and why, and which flags are on in production.
- **What Kiro did:** docs/security-ingest.md (threat model table, every limits.py value with its reason, non-numeric rules per task, what the certificate hash does and does not cover, flag table: production CPG on, ZIP/URL/MEMO_DBT off). Final runs: backend 568+70+52 passed, vitest 36 files passed, build OK. Not merged: waiting for approval.
- **Correction:** none
- **Kiro feature used:** spec, steering

## Fix production frontend build

### 2026-12-04 08:53
- **User prompt:** Production build fails on the server: npm run build type-checks tests, and two tests import a fixture from backend/, outside the frontend build context. Exclude tests from the build, move the fixture into the frontend with a generator and an identity test, fix the typing, and add a prod-image build check.
- **What Kiro did:** frontend/tsconfig.build.json (no tests, test helpers or fixtures) used by npm run build; npm test now runs tsc on everything, then vitest. backend/scripts/make_header_peek_fixtures.py writes both fixture copies; frontend/src/test-fixtures/headerPeek.ts types them; backend test asserts the copies are byte-identical. scripts/check-prod-build.sh/.ps1 build docker-compose.prod.yml from a git archive of the commit: it reproduced the server's TS2307/TS7006/TS2345 failure on 3c04318 and passes on the fix. npm test 36 files, build OK, backend parity 8 passed.
- **Correction:** Spec 11 tests passed locally, but the production build context (./frontend only) was never tested: two frontend tests imported a backend/ file, and the prod build type-checked tests. The prod images are now built from a clean export before pushing.
- **Kiro feature used:** chat, steering

## X-Ray: findings, encoding telemetry, anatomy bar

### 2026-12-04 09:57
- **User prompt:** X-Ray: findings card (deleted records, text flagged as possible instructions, trailing bytes, leading zeros, each with View in hex), encoding footer from the parser, file anatomy bar; values only from existing parser/scanner outputs.
- **What Kiro did:** backend verifier/findings.py + GET /findings (cached per source) and GET /bytes (1 KB excerpts of the stored source, read-only); frontend AnatomyBar, FindingsCard, HexExcerpt, HeaderFacts telemetry footer. Tests: tests/verifier/test_findings.py (injection fixture flagged cell and deleted row, deleted flags, trailing bytes, leading zeros, clean file, anatomy sums and telemetry recounts on census, countries, Historic England, API); findings.test.tsx (12). Backend verifier 82 passed; npm test 37 files; npm run build OK; docker compose -f docker-compose.prod.yml build OK (scripts/check-prod-build).
- **Correction:** none
- **Kiro feature used:** chat, steering

## Verified Parquet export

### 2026-12-04 11:29
- **User prompt:** GET /api/resurrections/{id}/export.parquet (pyarrow, pinned): exact types, _lazarus_row/_lazarus_deleted, metadata (source, SHA-256, encoding, provenance, checksum, records, certificate, version; not signed), verified only (409), rate-limited; proof test on census, countries, Historic England; deterministic; Export menu item.
- **What Kiro did:** verifier/export_parquet.py (pyarrow==26.0.1); export_sql's checks moved into verified_table() and shared; route with the SQL export's rate limiter; 'Parquet' in Export menu. tests/verifier/test_export_parquet.py: checksum from the read-back Parquet equals the certificate for the three samples, same bytes twice, types, tamper 409, rate limit (18 passed with the SQL export tests); npm test 37 files.
- **Decision:** N/F use decimal128 at the declared N(length,decimals) when every value has that scale (else the common scale, never rounded); a column whose values carry different scales is written as exact decimal text and labelled in lazarus.column_types, because Postgres NUMERIC keeps each value's scale and the canonical checksum counts it.
- **Correction:** none
- **Kiro feature used:** chat, steering

## MCP: reverify tool

### 2026-12-04 11:42
- **User prompt:** Add reverify to the lazarus-db MCP server (table name or resurrection id; ok, mismatch count, up to 20 PII-redacted mismatches in the untrusted-data envelope; read-only, rate-limited); custom agent, Power docs, README; tool list now 7.
- **What Kiro did:** app/tools/reverify_tool.py reuses verifier/reverify.py and the API's rate-limit settings; server registers it read-only; archivist agent tools and allow rule, Power INSTRUCTIONS, .kiro/settings/mcp.json autoApprove, README MCP table. tests/mcp_server/test_mcp_reverify.py: untouched table passes (name, id, resurrected.name), tampered demo copy names row 1 / name, 20-mismatch cap, errors, rate limit; tool list asserts 7. Backend 572+86+52 passed; npm run build OK; prod images built.
- **Also:** .gitattributes pins tools/verify.py and its CLI copy to LF; on this Windows checkout the copy had CRLF and the byte-identity test failed (the files were identical in git).
- **Correction:** none
- **Kiro feature used:** MCP, custom agent, steering

## README: submission-ready

### 2026-12-04 13:52
- **User prompt:** README fixes for submission: new first line, live demo and video lines, Run it locally, What it does as the app is today, Natural Earth and Census data credits, accurate Known limits and Roadmap.
- **What Kiro did:** README only: new lead line (fixed-width only in Roadmap), demo/video lines (video a placeholder), Run it locally (.env values, LLM_API_KEY optional, compose, URLs, backend and frontend test commands, prod build check, DEPLOY.md), What it does, data credits, Known limits (.cpg, inputs off in production), Roadmap, MCP row now 7 tools. Checked the documented backend test command (parsers 52 passed) and the GraphiQL URL.
- **Correction:** none
- **Kiro feature used:** chat, steering

## Fix: zip import sets the current project and file

### 2026-12-04 14:47
- **User prompt:** After a zip import (link or upload), Ghost Diff and the Seance show nothing: fetchLink and importAsProject never set the current project or file. Set the project, then the first resurrected and verified file; no file if none verified; single-file paths unchanged; add a test.
- **What Kiro did:** Altar.tsx: followImport(result) after both zip paths: setCurrentProject(project_id), then setCurrent(first result with status resurrected and round_trip_verified, its resurrection_id) or null. Tests: AltarUrl.test.tsx (link: project + first verified file; none verified: project only), AltarZip.test.tsx asserts the same for an upload. npm test 37 files passed; production images built.
- **Correction:** Zip imports showed their result card but left no current project or file, so the other tabs had nothing to follow.
- **Kiro feature used:** chat

## Rename product to Ecto DB (visible branding only)

### 2026-12-04 21:49
- **User prompt:** Rename the product from Lazarus DB to Ecto DB, user-visible branding only; keep every identifier (packages, DB roles/schemas, Docker names, env vars, CLI, MCP server, agent, power, routes, storage keys, verify.py output).
- **What Kiro did:** Visible text in the frontend (title, header and Altar logo, API errors, Ghost Diff, Graveyard, projects, refusal card) and the backend strings the UI shows (headlines, refusal reasons, OpenAPI title, MCP instructions prose, file-drop hook output); README (title plus 'Formerly Lazarus DB' line), DEPLOY.md, docs/canonical-form.md, docs/security-ingest.md; one line in product.md. Tests updated to expect Ecto. Backend 572+86+52 passed; vitest 326 passed; npm run build OK; production images built.
- **Kept on purpose:** export file contents (SQL header, Parquet note and lazarus.* keys, manifest labels) as machine-read formats; the fetch User-Agent; repo URLs/paths; code comments.
- **Correction:** none
- **Kiro feature used:** chat, steering
