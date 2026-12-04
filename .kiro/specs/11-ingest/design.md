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
Sidecar SHA-256s and URL provenance are stored on `lazarus_meta.resurrections` (migration 009) with the sidecar bytes in `lazarus_meta.sidecar_files`, and are listed with the certificate (`/proof`, `read_certificate`) and in the manifest. The certificate table itself is owned by `lazarus_admin` and cannot be altered by the ingestor's migrations, so these listings are not part of the certificate row's hash; rejections are, as `security_events` rows.
