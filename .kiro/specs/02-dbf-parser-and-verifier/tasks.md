# Spec 02 — Tasks

Work through these in order. Do not start the next task until the current one's acceptance check passes. The spec 01 test suite must pass at the end of every task.

---

## Task 1 — Binary DBF parser (R1)

**Files:** `backend/app/parsers/__init__.py`, `backend/app/parsers/dbf.py`

- [x] Define `ByteSpan`, `FieldDescriptor`, `ParseResult` dataclasses; `MemoFieldError` and `ParseError` exceptions. `ParseResult` includes a `warnings: list[str]` field.
- [x] Implement `parse_dbf(data: bytes, encoding_override: str | None = None) -> ParseResult`.
- [x] Header: unpack 32 bytes; build byte map for all 8 named header fields (R1.3a).
- [x] Field descriptors: read 32-byte blocks from offset 32 until `0x0D` terminator or `header_length - 1`; raise `MemoFieldError` on type `M`; add byte map entries per field (R1.3b); add terminator and first-record byte map entries (R1.3c–d).
- [x] Size validation (R1.9): raise `ParseError` if file is shorter than `header_length + record_count × record_length`; append a warning (do not raise) if extra trailing bytes are present beyond one optional `0x1A`.
- [x] Encoding resolution priority (R1.7): User-Specified override → Header-Extracted from language-driver table → Detected (strict UTF-8 success + any byte > 0x7F) → Assumed (cp1252). Set `encoding_source` accordingly.
- [x] Records: iterate from `header_length`; decode each field with `errors='strict'`; on `UnicodeDecodeError` raise `ParseError` naming record number, field name, offending byte (hex), and suggesting the encoding override (R1.10).
- [x] C fields after decoding: strip trailing spaces and trailing NULs; raise `ParseError` on embedded NUL (R2.1).

**Acceptance:** `python -c "from app.parsers.dbf import parse_dbf, MemoFieldError, ParseError"` runs without error. Unit tests in Task 8 cover all branches.

---

## Task 2 — Deterministic normaliser (R2)

**Files:** `backend/app/parsers/normalise.py`

- [x] Define `NormalisedField` and `NormalisedResult` dataclasses.
- [x] Implement `normalise(parse_result: ParseResult) -> NormalisedResult`.
- [x] C: `rstrip(' \x00')` (trailing spaces and NULs); raise `ParseError` on embedded NUL (R2.1). N/F: `Decimal`; blank → `None`. D: `datetime.date`; blank/all-zero → `None`. L: dict mapping; `?`/space → `None`.
- [x] Two-pass safe fallback (R2.5): on any parse error in a column, re-store every row of that column as the original decoded string with `fallback=True`. Never coerce bad values to `None`.
- [x] Column names are lowercased DBF field names.

**Acceptance:** Unit tests in Task 8 pass for all type/edge combinations including the fallback path.

---

## Task 3 — `lazarus_meta` schema + migration + Dockerfile (R3)

**Files:** `backend/db/init.sh` (additive), `backend/db/migrations/001-lazarus-meta.sql`, `backend/Dockerfile`

- [x] Append `lazarus_meta` schema block to `backend/db/init.sh` (after the existing Task 5 `echo` line): `CREATE SCHEMA IF NOT EXISTS lazarus_meta AUTHORIZATION lazarus_ingestor; GRANT USAGE ON SCHEMA lazarus_meta TO lazarus_readonly; ALTER DEFAULT PRIVILEGES FOR ROLE lazarus_ingestor IN SCHEMA lazarus_meta GRANT SELECT ON TABLES TO lazarus_readonly;` — run as superuser.
- [x] Write `001-lazarus-meta.sql`: create `lazarus_meta.resurrections` table (tables only; no schema creation). All `IF NOT EXISTS`. No `OWNER TO` or `GRANT` needed — `lazarus_ingestor` owns anything it creates; default privileges above handle SELECT.
- [x] Add `COPY db/ db/` and `COPY .verification/ .verification/` to `backend/Dockerfile` before `COPY app/ app/`.
- [x] Create `backend/.verification/.gitkeep` so the directory is tracked before `pbt_summary.json` is generated.
- [x] In `backend/app/main.py` lifespan (after `open_pools`): read and execute the migration SQL via `ingestor_pool`. Log errors but do not crash.
- [x] Recreate the dev database: `docker compose down -v && docker compose up -d --build`.

**Acceptance:** `psql $TEST_SUPERUSER_DATABASE_URL -c '\d lazarus_meta.resurrections'` shows the table. `GET /api/health` returns `"status":"ok"`. `pytest backend/tests/test_foundation.py -q` still passes unchanged.

---

## Task 4 — DBF exporter (R6)

**Files:** `backend/app/parsers/export_dbf.py`

- [x] Implement `export_dbf(fields: list[FieldDescriptor], records: list[dict], encoding: str, lang_driver_byte: int) -> bytes`.
- [x] 32-byte header: version=`0x03`, today YY/MM/DD, record_count, header_length=`32 + 32*n + 1`, record_length=`1 + sum(f.length)`, lang_driver_byte.
- [x] 32-byte field descriptors + `0x0D` terminator.
- [x] Records: deletion flag (`b'*'` if `_lazarus_deleted` else `b' '`) + field bytes encoded/padded to exact lengths.
- [x] C: encode + right-pad with spaces, truncate at `field.length`; `None` → spaces. N/F: formatted numeric string; `None` → spaces. D: `YYYYMMDD`; `None` → 8 spaces. L: `b'T'`/`b'F'`; `None` → `b'?'`.
- [x] Language-driver byte reverse lookup: use `ENCODING_TO_LANG_DRIVER` from `dbf.py`; unknown encoding → `0x00`.

**Acceptance:** `export_dbf` output fed back to `parse_dbf` returns raw string values identical to the input (verified by Task 8 unit tests).

---

## Task 5 — Loader (R4)

**Files:** `backend/app/parsers/loader.py`

- [x] Define `LoadResult` dataclass.
- [x] Implement `async def load(normalised, parse_result, filename, raw_bytes, ingestor_pool) -> LoadResult`.
- [x] Sanitise filename to table name (R4.1): alphanumeric + underscores, lowercased, max 59 chars, no leading digit; fallback to `dbf_table`.
- [x] Collision check: query `information_schema.tables`; try `name`, `name_2`, … `name_999`.
- [x] Quote all identifiers with `_qi(name)` (double-quote, escape internal double-quotes).
- [x] Single transaction (R4.9): `CREATE TABLE resurrected.{_qi(table_name)}` with correct PG types (TEXT/NUMERIC/DATE/BOOLEAN) + `_lazarus_row INT NOT NULL` + `_lazarus_deleted BOOLEAN NOT NULL`; `copy_records_to_table` (COPY, not executemany); `INSERT INTO lazarus_meta.resurrections RETURNING id`. Roll back all on failure.
- [x] `raw_header_bytes = raw_bytes[:4096]`.

**Acceptance:** `load(...)` on a small generated DBF creates the table in `resurrected`, inserts into `lazarus_meta.resurrections`, and the new table appears in GraphQL without restart. A forced failure leaves no table and no metadata row.

---

## Task 6 — Verifier (R5)

**Files:** `backend/app/verifier/__init__.py`, `backend/app/verifier/verify.py`

- [x] Implement `canonical_checksum(records: list[dict], column_names: list[str]) -> str`: data columns in declaration order then `_lazarus_row` then `_lazarus_deleted`; sort rows by `_lazarus_row`; `Decimal`→str, `date`→ISO, `bool`→JSON boolean, `None`→null; SHA-256 hex over UTF-8 JSON (R5.2).
- [x] Postgres read-back query selects data columns in declaration order then `_lazarus_row`, `_lazarus_deleted` — matching the Python-side column ordering exactly.
- [x] Implement `_read_pbt_summary() -> dict`: read `backend/.verification/pbt_summary.json`; return `{total_examples:0, profile:None, last_run:None}` on any error.
- [x] Define `VerificationResult` dataclass (R5.6 + `pbt_examples`, `pbt_profile`, `pbt_last_run`).
- [x] Implement `async def verify(load_result, parse_result, normalised, ingestor_pool, readonly_pool) -> VerificationResult`.
- [x] `property_test_example_count` from `pbt_summary["total_examples"]`.

**Acceptance:** Full pipeline on `injection_fixture.dbf` returns `round_trip_verified=True` and writes a certificate. `verify_chain` returns NULL.

---

## Task 7 — REST API and main.py wiring (R7)

**Files:** `backend/app/parsers/router.py`, `backend/app/main.py`

- [x] Implement `POST /api/resurrect(file, encoding=None)` (R7.1): 50 MB limit → HTTP 413; `MemoFieldError`/`ParseError`/`ValueError` → HTTP 422; full pipeline; return structured JSON including `property_tests: {example_count, profile, last_run}`.
- [x] Implement `GET /api/resurrections` (R7.2): `readonly_pool`, exclude `raw_header_bytes`, `ORDER BY created_at DESC`.
- [x] Implement `GET /api/resurrections/{id}` (R7.3): full row, `raw_header_bytes` base64-encoded; HTTP 404 if absent.
- [x] In `main.py`: import and register `parsers_router`; remove placeholder comment.

**Acceptance:** `docker compose up -d --build backend`. `curl -F "file=@sample-data/injection_fixture.dbf" http://localhost:8000/api/resurrect` returns HTTP 200, `round_trip_verified: true`. `GET /api/resurrections` lists at least one entry. `GET /api/health` returns `"status":"ok"`.

---

## Task 8 — Tests, fixtures, and pbt_summary (R8)

**Files:** `backend/tests/helpers/dbf_writer.py`, `backend/tests/parsers/`, `backend/tests/verifier/`, `backend/tests/conftest.py` (update), `sample-data/make_fixtures.py`, `backend/requirements-dev.txt`, `backend/.verification/pbt_summary.json`

- [x] `backend/requirements-dev.txt`: `dbfread`.
- [x] Install: `py -m pip install dbfread`.
- [x] `backend/tests/helpers/dbf_writer.py`: `make_dbf(fields, records, encoding, deleted_flags, lang_driver_byte) -> bytes`.
- [x] `sample-data/make_fixtures.py`: generate `injection_fixture.dbf` (R8.7); run it: `py sample-data/make_fixtures.py`.
- [x] `backend/tests/parsers/test_parser.py`: unit tests + Hypothesis property (a).
- [x] `backend/tests/parsers/test_normalise.py`: unit tests + Hypothesis property (c).
- [x] `backend/tests/parsers/test_export.py`: unit tests + Hypothesis property (d).
- [x] `backend/tests/verifier/test_verifier.py`: Hypothesis property (b); `test_canonical_checksum_column_order`; `test_injection_fixture`; `test_tiger_county`; `test_failed_load_rollback`.
- [x] Update `backend/tests/conftest.py`: add `pytest_sessionfinish` hook to write `backend/.verification/pbt_summary.json`.
- [x] Run `py -m pytest backend/tests/parsers backend/tests/verifier -q` (fast profile) — all pass.
- [x] Run `HYPOTHESIS_PROFILE=full py -m pytest backend/tests/parsers backend/tests/verifier -q` — all pass; commit the generated `pbt_summary.json`.

**Acceptance:** All tests in `backend/tests/parsers/` and `backend/tests/verifier/` pass on the fast profile. `pytest backend/tests/test_foundation.py -q` still passes unchanged. `backend/.verification/pbt_summary.json` exists and is committed.

---

## Task 9 — Integration and final checks (R9, R10)

- [x] `pytest backend/tests/ -q` — all spec 01 and spec 02 tests pass.
- [x] `GET /api/health` returns `"status":"ok"` with all booleans true.
- [x] `POST /api/resurrect` on `sample-data/injection_fixture.dbf`: HTTP 200, `round_trip_verified=true`.
- [x] `POST /api/resurrect` on `sample-data/tl_2019_us_county.dbf`: HTTP 200, `round_trip_verified=true`, `encoding="utf-8"`, `encoding_source="Detected"`, `row_count=3233`, table in GraphQL schema.
- [x] `SELECT lazarus_audit.verify_chain(t)` returns NULL for all three audit tables.
- [x] Tick all checkboxes in this file.

**Acceptance:** All items above confirmed. Spec 02 is done.

---

## Spec 02 done when

`pytest backend/tests/ -q` exits 0; `GET /api/health` returns `"status":"ok"`; `POST /api/resurrect` on `injection_fixture.dbf` returns `round_trip_verified: true`; `POST /api/resurrect` on `tl_2019_us_county.dbf` returns `round_trip_verified: true`, `encoding="utf-8"`, `encoding_source="Detected"`, 3233 rows.


---

## Follow-up: fail loudly on unsupported dialects

- [x] Field types other than C, N, F, D, L raise `UnsupportedFieldTypeError` naming the field, its type letter and the dialect; memo fields raise `MemoFieldError` explaining the .dbt/.fpt sidecar. Binary fields are never decoded as text.
- [x] The UI shows a "Lazarus refused this file" card listing each reason; README "Known limits".
- [x] Tests: hand-built DBFs with 'Y', 'I' and 'M' fields produce the right refusal; all existing tests pass.
