# Spec 11: Design

## Layout
- `backend/app/ingest/limits.py`: every limit (P6), as module constants. Tests import them.
- `backend/app/ingest/security.py`: `record_rejection(pool, type, reason, size, source)` writes one `security_events` row (no file contents).
- `backend/app/config.py`: `ingest_cpg`, `ingest_zip`, `ingest_url`, `ingest_memo_dbt` (default on); `docker-compose.prod.yml` and `.env.prod.example` set CPG on, the rest off. `GET /api/ingest/features` tells the UI which inputs exist.
- `backend/app/ingest/cpg.py`: `.cpg` parse against the codec allowlist.
- `backend/app/ingest/dbt.py`: dBASE III `.dbt` reader and writer.
- `backend/app/ingest/zipsafe.py`: zip reader with streamed limits and name rules.
- `backend/app/ingest/fetch.py`: URL validation, DNS pinning, redirect re-validation, streamed caps.
- `backend/cli/lazarus/`: the CLI, standard library only (`urllib`, `ssl` default context).
- `frontend/src/lib/peek.ts`: the browser header peek.

## Encoding precedence
`parse_dbf(data, encoding_override, declared=None)`: user override ("User-Specified") > `.cpg` ("Sidecar-declared (.cpg)") > language-driver byte ("Header-Extracted") > detection ("Detected"/"Assumed"). Decoding is strict in every case.

## Provenance
Sidecar SHA-256s and URL provenance are stored on `resurrections` (new forward-only migration) and copied into the certificate payload and the manifest, so they sit inside the append-only, hash-chained audit log.
