# Spec 02 — Tasks

Work through these in order. Do not start the next task until the current one's acceptance check passes. Spec 01 code and tests must not change.

---

## Task 1 — Binary DBF parser (R1)

**Files:** `backend/app/parsers/__init__.py`, `backend/app/parsers/dbf.py`

- [ ] Define `ByteSpan`, `FieldDescriptor`, `ParseResult` dataclasses and `MemoFieldError`.
- [ ] Implement `parse_dbf(data: bytes) -> ParseResult`: unpack 32-byte header; read field descriptors until terminator; raise `MemoFieldError` on type `M`; decode records using encoding from language-driver byte table (R1.7); include deleted records with `deleted=True`; build byte map covering all R1.3 spans.
- [ ] Language-driver table: `0x01→cp437`, `0x02→cp850`, `0x03→cp1252`, `0x57→cp1252`, `0x64→cp852`, `0x65→cp866`, `0xC8→cp1250`; `0x00`/unknown → `cp1252` + `encoding_source="Assumed"`.

**Acceptance:** `python -c "from app.parsers.dbf import parse_dbf"` runs without error inside the backend container (or locally). Unit tests in Task 8 cover all branches.

---

## Task 2 — Deterministic normaliser (R2)

**Files:** `backend/app/parsers/normalise.py`

- [ ] Define `NormalisedField` and `NormalisedResult` dataclasses.
- [ ] Implement `normalise(parse_result: ParseResult) -> NormalisedResult` with per-type rules (R2.1–R2.4) and two-pass safe fallback (R2.5).
- [ ] C: `rstrip(' ')` only. N/F: `Decimal`; blank → `None`. D: `datetime.date`; blank/all-zero → `None`. L: mapping dict; `?`/space → `None`. Fallback: any parse error in a column → entire column stored as TEXT with original decoded strings, `fallback=True`.

**Acceptance:** Unit tests in Task 8 pass for all type/edge combinations including the fallback path.

---

## Task 3 — Migration and Dockerfile update (R3)

**Files:** `backend/db/migrations/001-lazarus-meta.sql`, `backend/Dockerfile`

- [ ] Write `001-lazarus-meta.sql`: create schema `lazarus_meta` owned by `lazarus_ingestor`; grant USAGE to `lazarus_readonly`; create `lazarus_meta.resurrections` with all R3.2 columns; grant SELECT to `lazarus_readonly`. All `IF NOT EXISTS`.
- [ ] Add `COPY db/ db/` to `backend/Dockerfile` before `COPY app/ app/`.
- [ ] In `backend/app/main.py` lifespan (after `open_pools`): read and execute the migration SQL via `ingestor_pool`. Catch and log errors but do not crash startup.

**Acceptance:** `docker compose up -d --build backend` and `psql $TEST_SUPERUSER_DATABASE_URL -c '\d lazarus_meta.resurrections'` shows the table. `GET /api/health` still returns `"status":"ok"`.

---

## Task 4 — DBF exporter (R6)

**Files:** `backend/app/parsers/export_dbf.py`

- [ ] Implement `export_dbf(fields: list[FieldDescriptor], records: list[dict], encoding: str, lang_driver_byte: int) -> bytes`.
- [ ] Build 32-byte file header (version=0x03, today's date, record count, header_length, record_length, lang_driver_byte).
- [ ] Write 32-byte field descriptors for each field, then terminator `0x0D`.
- [ ] For each record: deletion flag (`b'*'` or `b' '`); encode each field value to the correct byte width using the original encoding (C: encode + pad/truncate; N/F: formatted numeric string; D: `YYYYMMDD` or 8 spaces; L: T/F/?).
- [ ] `None` values: N/F → all spaces; D → 8 spaces; L → `b'?'`.

**Acceptance:** `export_dbf(fields, records, encoding, ldb)` produces bytes that `parse_dbf` re-parses to raw strings identical to the input records (verified by Task 8 unit tests).

---

## Task 5 — Loader (R4)

**Files:** `backend/app/parsers/loader.py`

- [ ] Implement `async def load(normalised: NormalisedResult, parse_result: ParseResult, filename: str, raw_bytes: bytes, ingestor_pool: Pool) -> LoadResult`.
- [ ] Sanitise filename to table name (R4.1); check collision; find free name.
- [ ] `CREATE TABLE resurrected.{table_name}` with correct PG types (R4.4) plus `_lazarus_row INT NOT NULL` and `_lazarus_deleted BOOLEAN NOT NULL`.
- [ ] Insert all rows (R4.5) using `conn.copy_records_to_table` or `executemany`.
- [ ] Insert into `lazarus_meta.resurrections` (R4.6).
- [ ] Return `LoadResult` with `table_name`, `resurrection_id`, `row_count_loaded`, `column_names`.

**Acceptance:** Calling `load(...)` against the running database creates the table in `resurrected`, inserts a row in `lazarus_meta.resurrections`, and the new table appears in GraphQL without restart.

---

## Task 6 — Verifier (R5)

**Files:** `backend/app/verifier/__init__.py`, `backend/app/verifier/verify.py`

- [ ] Implement `canonical_checksum(records: list[dict]) -> str`: sort by `_lazarus_row`, sort keys, `Decimal`→str, `date`→ISO, `None`→null, SHA-256 hex.
- [ ] Implement `async def verify(load_result, parse_result, normalised, ingestor_pool, readonly_pool) -> VerificationResult`.
- [ ] Check 1 — record count (R5.1).
- [ ] Check 2 — compute source checksum from Python normalised records; read back table via `readonly_pool`; compute table checksum; compare (R5.2).
- [ ] Check 3 — export → re-parse → normalise → compare element-by-element (R5.3).
- [ ] Always write `lazarus_audit.resurrection_certificates` row via `ingestor_pool` (R5.4); set `round_trip_verified` only if all three pass (R5.5).
- [ ] Return `VerificationResult` (R5.6).

**Acceptance:** Calling the full pipeline on `injection_fixture.dbf` returns `round_trip_verified=True` and writes a certificate row. `verify_chain` returns NULL.

---

## Task 7 — REST API and main.py wiring (R7)

**Files:** `backend/app/parsers/router.py`, `backend/app/main.py`

- [ ] Implement `POST /api/resurrect` (R7.1): read file bytes; 50 MB limit (HTTP 413); parse → normalise → load → verify; return structured JSON; HTTP 422 on `MemoFieldError`/`ValueError`.
- [ ] Implement `GET /api/resurrections` (R7.2): query `lazarus_meta.resurrections` via `readonly_pool`, exclude `raw_header_bytes`, order by `created_at DESC`.
- [ ] Implement `GET /api/resurrections/{id}` (R7.3): return full row with `raw_header_bytes` base64-encoded; HTTP 404 if not found.
- [ ] In `main.py`: import and register `parsers_router`; remove placeholder comment.

**Acceptance:** `docker compose up -d --build backend`; `curl -F "file=@sample-data/injection_fixture.dbf" http://localhost:8000/api/resurrect` returns HTTP 200 with `round_trip_verified: true`. `GET /api/resurrections` lists at least one entry. `GET /api/health` still returns `"status":"ok"`.

---

## Task 8 — Tests and fixtures (R8)

**Files:** `backend/tests/helpers/dbf_writer.py`, `backend/tests/parsers/`, `backend/tests/verifier/`, `sample-data/make_fixtures.py`, `backend/requirements-dev.txt`

- [ ] `backend/requirements-dev.txt`: add `dbfread`.
- [ ] `backend/tests/helpers/dbf_writer.py`: `make_dbf(fields, records, encoding, deleted_flags, lang_driver_byte) -> bytes`.
- [ ] `backend/tests/parsers/test_parser.py`: unit tests (header, fields, encoding, deleted, MemoFieldError, byte map); Hypothesis property (a) — parity with `dbfread`.
- [ ] `backend/tests/parsers/test_normalise.py`: unit tests for all types, blank/null, fallback; Hypothesis property (c) — DBF round-trip.
- [ ] `backend/tests/parsers/test_export.py`: unit tests for export; Hypothesis property (d) — record count.
- [ ] `backend/tests/verifier/test_verifier.py`: Hypothesis property (b) — checksum round-trip; injection_fixture end-to-end (R8.8); TIGER skip test (R8.9).
- [ ] `sample-data/make_fixtures.py`: generate `injection_fixture.dbf` (two records: injection string + £ sign; one deleted).
- [ ] Run `python sample-data/make_fixtures.py` to generate the fixture before tests.
- [ ] Install dev deps: `py -m pip install dbfread`.
- [ ] `pytest backend/tests/parsers backend/tests/verifier -q` passes on the fast Hypothesis profile.

**Acceptance:** All tests in `backend/tests/parsers/` and `backend/tests/verifier/` pass. `pytest backend/tests/test_foundation.py -q` still passes unchanged.

---

## Task 9 — Integration and final checks (R9)

- [ ] Run `pytest backend/tests/ -q` (all specs). Every test passes.
- [ ] `GET /api/health` returns `"status":"ok"` with all booleans true.
- [ ] `POST /api/resurrect` on `injection_fixture.dbf`: HTTP 200, `round_trip_verified=true`.
- [ ] New table appears in PostGraphile GraphQL schema (no restart).
- [ ] `SELECT lazarus_audit.verify_chain(t)` returns NULL for all three audit tables.
- [ ] Tick all checkboxes in this file.

**Acceptance:** All items above confirmed. Spec 02 is done.

---

## Spec 02 done when

All task acceptance checks above pass, `pytest backend/tests/ -q` exits 0, `GET /api/health` returns `"status":"ok"`, and `POST /api/resurrect` on `injection_fixture.dbf` returns `round_trip_verified: true`.
