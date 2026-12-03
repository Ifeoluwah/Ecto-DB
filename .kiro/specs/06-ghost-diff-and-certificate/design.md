# Spec 06: Design

## Layout

```
backend/db/migrations/005-source-files.sql
backend/app/verifier/
  source.py      # store_source(), load_source(ctx, id) -> Source(row, data, parse, normalised)
  proof.py       # column_proof(), recheck()
  naive.py       # simulate(parse, data) (pure)
  reverify.py    # compare(source, table rows)
  manifest.py    # build_manifest() (pure)
  ghost.py       # ghost_rows() + chips (pure + read-back)
  router.py      # /proof /naive /ghost /manifest /reverify
backend/app/graveyard/router.py      # GET /api/graveyard
backend/app/demo/router.py           # + graveyard names, rewrite-history
backend/scripts/demo_tamper.py
frontend/src/components/GhostDiff/   # page, slider, certificate, proof grid
frontend/src/components/Graveyard/
```

## Reuse

| Need | Existing code |
|------|---------------|
| Parse and normalise | `parse_dbf(data, encoding_override=row.encoding)`, `normalise()` |
| Table checksum | `verifier.verify.canonical_checksum` |
| Round-trip check | `verify.round_trip_check()`, extracted unchanged from `verify()` |
| Certificate and chain | `tools.catalog.read_certificate` |
| Redaction | `tools.envelope.redact_cell`, `privacy.pii` |
| Verified lookup by SHA-256 | `demo.router.find_verified` (+ `created_at`) |
| Rate limit | `demo.ratelimit.RateLimiter`, `demo.router.client_key` |
| Header date and dormancy (UI) | `lib/byteMap.headerFacts`, `lib/time.dormancy` |

## Source storage

The migration creates the table as `lazarus_ingestor` (the migrations run through the ingestor pool), so default privileges give `lazarus_readonly` SELECT. It is outside schema `resurrected`, so PostGraphile and `guarded_query` cannot see it. The loader adds the following to its existing transaction:

`INSERT INTO lazarus_meta.source_files (sha256, filename, bytes) VALUES (...) ON CONFLICT (sha256) DO NOTHING`.

Idempotency lives in the POST handler, not in `resurrect_bytes`, so the MCP tool and the verifier behave as before.

## Column proof

The source side comes from the re-parsed, normalised records. The table side is `SELECT <cols>, _lazarus_row FROM t ORDER BY _lazarus_row` as readonly, with counts and sums from SQL (`count(c)`, `count(*) - count(c)`, `count(DISTINCT c)`, `sum(c)`). Both column hashes are computed in Python: SHA-256 of the canonical JSON list of values in row order, with the same JSON rules as `canonical_checksum`. The SQL aggregates are an independent cross-check on the Python read-back.

## Naive simulation

The simulation is pure and works on `(ParseResult, normalised records, data)`.
- Rule 1 needs the raw bytes: `raw_records[i][field]` decoded as cp1252 with `errors="replace"`, then right-stripped of spaces and NULs, the same way Lazarus strips C fields.
- Rules 2 and 3 work on the Lazarus values.
- Rule 4 counts deleted records, and the cells of those records are added to the total.

Results are cached per process by `(sha256, encoding)`.

## Re-verify

The stored source and the current table are compared:
- Rows are matched on `_lazarus_row`. A missing row is reported with column `*` and actual "missing"; an extra row with expected "absent".
- Values are compared as Python values, exactly as the checksum would see them.
- `_lazarus_deleted` is compared too.

## Tamper copy

The tamper script works like this:
- **Copy:** using the superuser, `CREATE TABLE resurrected."<t>_tampered" AS SELECT * FROM resurrected."<t>"`, then `ALTER ... OWNER TO lazarus_ingestor` and `GRANT SELECT ... TO lazarus_readonly`. It inserts a `lazarus_meta.resurrections` row copied from the original, with `source_filename = "<file> (tampered demo copy)"`.
- **Change:** it updates the `name` column of `_lazarus_row = 1`.
- **Rerun:** a rerun drops and rebuilds the copy, and only the copy.

The copy has no certificate, so `find_verified`, the presets and the demo reuse ignore it. The Séance scope prefers verified resurrections for each SHA-256.

## Rewrite history

The ingestor runs `UPDATE lazarus_audit.resurrection_certificates SET loaded_record_count = loaded_record_count WHERE seq = $1` inside a transaction that is always rolled back. The `seq` is read as readonly. Whatever error Postgres raises (missing privilege, or the append-only trigger) is returned verbatim with its SQLSTATE.

## Frontend

The Ghost Diff page:
- **Picker:** from `GET /api/resurrections`, latest per source.
- **Data:** `GET /proof`, `/naive` and `/ghost` are fetched together.
- **Slider:** each record is a horizontal range input (0-100) that clips the raw layer over the typed layer, both rendered as a field grid.
- **Re-verify:** sets `cracked` on the certificate, which adds a red border, a crack SVG and the mismatch list.

The Graveyard page is a table of cards with an "Open X-Ray" button that calls the demo endpoint.
