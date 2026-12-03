# Spec 06: Ghost Diff & Certificate

## Overview

Show, with real data, what Lazarus preserved and what a naive import would have broken, and let anyone re-check a resurrection against its source file later. Specs 01 to 05 are complete.

What this spec reuses:
- the spec 02 parser, normaliser, loader, verifier and round-trip exporter;
- the spec 04 tool layer (`read_certificate`, PII redaction, envelope);
- the spec 05 rate limiter and demo endpoint.

Anything simulated is labelled "Naive import simulation".

Tasks run in priority order (A to F). Each task is committed and pushed on its own, so work can stop after any task.

---

### R1: Keep the source file (Task A)

| ID | Requirement |
|----|-------------|
| R1.1 | Migration `005-source-files.sql` adds `lazarus_meta.source_files (sha256 PK, filename, bytes bytea, created_at)`. |
| R1.2 | The loader writes the source file in the same transaction as the table and the `lazarus_meta.resurrections` row. Files are deduplicated by SHA-256: a second upload of the same bytes adds no row. The 50 MB limit is unchanged. |
| R1.3 | `POST /api/resurrect` with bytes whose SHA-256 already has a verified resurrection (table present, latest certificate `round_trip_verified`) returns it with `already_resurrected: true` and its `created_at`, and creates nothing. `force=true` resurrects again. A fresh resurrection returns `already_resurrected: false`. |
| R1.4 | The Altar shows "Already resurrected on <date> · certificate ✓" with "Open X-Ray" and "Resurrect again" (force). |
| R1.5 | At startup, sample files (`sample-data/*.dbf`, `sample-data/graveyard/*.dbf`) that match an existing resurrection's SHA-256 are stored in `source_files` if missing, so resurrections made before this spec can be re-verified. Nothing else is backfilled. |

### R2: Column-level proof (Task B)

| ID | Requirement |
|----|-------------|
| R2.1 | `GET /api/resurrections/{id}/proof` re-parses the stored source (with the resurrection's encoding) and normalises it. It reads the current table back as `lazarus_readonly`. For each data column it compares the two sides on: non-null count, null count, distinct count, numeric sum (Decimal; N/F columns that did not fall back to text only), and a per-column SHA-256 of normalised values in row order. |
| R2.2 | It also re-checks the three verification checks against the stored source: record count, table checksum, and the DBF round-trip export, using the verifier's own functions. It includes the latest certificate and the `verify_chain` result from the tool layer's `read_certificate`. `all_match` is true only if every metric of every column and every check matches. |
| R2.3 | 409 when the source file is not stored; 404 for an unknown id. |

### R3: Naive import simulation (Task C)

| ID | Requirement |
|----|-------------|
| R3.1 | `GET /api/resurrections/{id}/naive` simulates a naive import of the same bytes. It applies documented rules, each compared with the Lazarus value: |
|      | 1. Undeclared encoding read as cp1252. This applies when the header's language-driver byte declares no code page. C values are decoded as cp1252, with undecodable bytes replaced. |
|      | 2. C values made only of the digits 0-9 are converted to integers (leading zeros lost). |
|      | 3. N/F values are converted to float64 and formatted back with the shortest repr. A value counts as altered if it is numerically different. |
|      | 4. Deleted records are dropped. |
| R3.2 | Per rule: the count of altered values (or of dropped records for rule 4), and up to 3 real examples (row, column, Lazarus value → naive value), PII-redacted by column. |
| R3.3 | `naive_altered_total` counts distinct cells changed by rules 1-3, plus every field value in dropped records. `lazarus_altered` is 0 only when the latest certificate is `round_trip_verified`; otherwise it is null. |
| R3.4 | Headline: "A naive import would have silently altered N values in this archive. Lazarus altered 0." If N is 0, the headline says honestly that this archive has nothing a naive import would have broken. The response is labelled "Naive import simulation". |

### R4: Ghost Diff & Certificate page (Task D)

| ID | Requirement |
|----|-------------|
| R4.1 | `GET /api/resurrections/{id}/ghost?row=N&limit=20` returns up to 20 records starting at `_lazarus_row` N. For each field it gives: the raw bytes (hex, withheld for PII), the raw decoded string (padding kept), the typed value read from Postgres, and change chips (e.g. "padding removed", "YYYYMMDD → date", "Decimal", "detected UTF-8", "blank → NULL", "kept as text"). All values are PII-redacted. |
| R4.2 | `GET /api/resurrections/{id}/manifest` returns an unsigned W3C PROV-style JSON-LD verification manifest. Source file entity (SHA-256) → parse and normalise activity → table entity (checksum, counts, column proofs, property-test count). Served as a download. |
| R4.3 | The page replaces the placeholder. It has a resurrection picker (default: latest), then: |
|      | - **Hero:** the naive-import headline. |
|      | - **Naive vs Lazarus:** a side-by-side of the first affected value. |
|      | - **Before/after slider:** one per record (first 20, searchable by row number). The left side is raw (CRT style) and the right side is typed (crisp), with change chips. |
|      | - **Certificate:** record counts, the three checks, the table checksum, the property-test count, "Last touched … · dormant N years", a column-proof grid (tick per column per metric), the audit chain status, and "Download verification manifest". |

### R5: Tamper detection (Task E)

| ID | Requirement |
|----|-------------|
| R5.1 | `POST /api/resurrections/{id}/reverify` re-parses the stored source and compares every cell (and the row set) with the current table. It returns `ok`, counts, and at most 20 mismatches `{_lazarus_row, column, expected, actual}`, PII-redacted. A mismatch is logged to `security_events` (`tamper_detected`). Rate-limited per IP. |
| R5.2 | When re-verify finds a mismatch, the certificate cracks and turns red, naming the row and column. |
| R5.3 | `backend/scripts/demo_tamper.py` (dev/demo only) refuses to run unless `DEMO_TAMPER=1`, and uses `SUPERUSER_DATABASE_URL`. It copies the census demo table to a dedicated `<table>_tampered` table with its own `lazarus_meta` row (labelled as a tampered demo copy), changes one value, and prints the row and column. It never touches the original. |
| R5.4 | `POST /api/demo/rewrite-history` attempts an UPDATE on the latest certificate row as `lazarus_ingestor` (inside a transaction that is always rolled back). It returns Postgres's refusal message and logs a `security_events` row. Rate-limited. |

### R6: The Graveyard (Task F)

| ID | Requirement |
|----|-------------|
| R6.1 | `GET /api/graveyard` lists the `.dbf` files directly in `sample-data/graveyard/`. For each file: era (header last-update date), encoding and source, record count, resurrection and certificate status, and the naive-import total. Files that fail to parse are listed with the parse error. |
| R6.2 | Aggregate headline: "Across K real archives, naive imports would have altered T values. Lazarus: 0." K counts parsed files and T is the real sum. With no files, the page says the graveyard is empty. |
| R6.3 | The demo endpoint accepts `name=graveyard:<file>` for files listed there (no paths). One click resurrects or reuses the file and opens its X-Ray. |

### R7: Tests

| ID | Requirement |
|----|-------------|
| R7.1 | Source dedupe and idempotent uploads (`already_resurrected`, `force`). |
| R7.2 | Column proofs match for a generated fixture, the injection fixture and Census. |
| R7.3 | Naive simulation counts on a hand-built DBF with known answers (cp1252 mojibake, leading zeros, float precision, deleted record). |
| R7.4 | Re-verify passes on an untouched table and names the exact row and column on a tampered copy; rewrite-history is refused. |
| R7.5 | Graveyard with 0 and with 2 files. |
| R7.6 | Frontend: slider, crack state, proof grid, already-resurrected notice, graveyard. All existing tests pass; `npm run build` passes. |
