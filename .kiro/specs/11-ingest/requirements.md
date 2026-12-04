# Spec 11: Ingest (minimum viable new ways in, built safely)

## Principles (every requirement)

- P1. Every input is untrusted: files, file names, zip contents, URLs, response headers, sidecars, memo blocks, CLI arguments.
- P2. Fail closed with a clear reason. Never guess, never silently skip, never partially import without saying so.
- P3. Same guarantees as today: strict decoding; verification (count, checksum, round trip, column proofs); append-only, hash-chained audit log. New inputs never bypass them.
- P4. Feature flags in config, read at startup: `INGEST_CPG`, `INGEST_ZIP`, `INGEST_URL`, `INGEST_MEMO_DBT`. Dev default: all on. Production (`docker-compose.prod.yml`, `.env.prod.example`): CPG on, ZIP off, URL off, MEMO_DBT off. The UI hides disabled features.
- P5. Every rejection of a suspicious input writes a `security_events` row (type, reason, size, source; never file contents).
- P6. All limits live in one config module (`backend/app/ingest/limits.py`); tests reference them.

## R1. Instant header peek (Task A)
1. On choosing a `.dbf`, the browser reads only the first 32 bytes and the field descriptors (File.slice) and shows in the drop circle: filename · rows · columns · dialect (version byte) · last updated · encoding "declared: <codec>" or "not declared (0x00)".
2. Parsing is defensive (try/catch); the descriptor read is capped at min(header_length, 65,535) bytes and at 255 fields; the file name renders as text; no network call.
3. A file whose header cannot be read (not a dBASE header, truncated, more than 255 fields) shows "Not a readable .dbf header" and Resurrect is disabled.
4. The values equal the server's header facts for the census, countries and Historic England fixtures.

## R2. `.cpg` sidecar (Task B, `INGEST_CPG`)
1. A `.dbf` may be uploaded with a `.cpg` of the same stem (case-insensitive).
2. The `.cpg` becomes the declared encoding, provenance "Sidecar-declared (.cpg)". Precedence: user override > `.cpg` > header byte > detection.
3. `.cpg` at most 64 bytes; its contents must map to an allowlisted codec (utf-8, cp1252, cp437, cp850, cp852, cp866, cp1250, latin-1 aliases); anything else is refused and never passed to a codec lookup.
4. Decoding stays strict: if the declared codec fails, the file is refused naming the row and field.
5. The `.cpg` SHA-256 is stored with the source and listed on the certificate and manifest.

## R3. CLI (Task C)
1. `lazarus resurrect <file.dbf> [--cpg F] --server URL --cert out.json` uploads through the public API, writes the certificate JSON and prints a one-line summary.
2. `lazarus verify <file.dbf> <export.sql>` wraps `tools/verify.py`.
3. Exit codes: 0 verified / PASS, 1 verification failed, 2 usage, network or server error.
4. TLS verification always on (no `--insecure`); no secrets as arguments (`LAZARUS_TOKEN` from the environment if ever needed); refuses to overwrite `--cert` unless `--force`; a timeout on every request.

## R4. dBASE III memo `.dbt` (Task D, `INGEST_MEMO_DBT`)
1. A `.dbf` with M fields may be uploaded with its `.dbt` (pairing as R2.1). Only dBASE III `.dbt`: 512-byte blocks, text ends at 0x1A 0x1A, decoded strictly with the resolved encoding.
2. Every pointer is bounds-checked; max 1 MB per memo value, `.dbt` at most 50 MB. A memo past the file end, overlapping the header block or over a limit refuses the file naming row, field and offset. Nothing is read outside the file.
3. dBASE IV `.dbt` and FoxPro `.fpt` still refuse with a clear message.
4. Memo text is in the checksum, column proofs, re-verify and round trip (the exporter writes a dBASE III `.dbt`); the `.dbt` SHA-256 is on the certificate.

## R5. Zip to project (Task E, `INGEST_ZIP`)
1. `POST /api/projects/import-zip`; dropping a `.zip` on the Altar offers "Resurrect as project".
2. Limits: zip at most 50 MB, 20 `.dbf` entries, 60 entries, 200 MB total uncompressed, per-entry ratio 100:1; sizes enforced while streaming.
3. Refused: nested archives, encrypted entries, symlinks, absolute paths, `..`, drive letters, duplicate names after case-folding, names over 255 bytes. Extraction only into a fresh temp directory with sanitised names, deleted afterwards even on failure.
4. Only `.dbf`/`.cpg`/`.dbt` are read; everything else is listed as "ignored".
5. Creates a project named after the zip (sanitised); pairs sidecars per R2/R4; each `.dbf` is resurrected and verified as today; per-file failures are listed; the project shows "n of m verified".

## R6. Paste a link (Task F, `INGEST_URL`)
1. `POST /api/resurrect-url`; an "or paste a link" field under the drop zone.
2. https only, port 443 only, no credentials, URL at most 2,048 characters; host exactly on a config allowlist (default www2.census.gov, naciscdn.org, raw.githubusercontent.com, historicengland.org.uk).
3. DNS resolved by Lazarus; refused if any address is private, loopback, link-local (incl. 169.254.169.254), multicast, reserved or IPv4-mapped IPv6 of those; the connection goes to that exact IP with SNI/Host set.
4. At most 3 redirects, each re-validated. Streamed with a hard 50 MB cap, 10 s connect and 30 s total timeout; content checked by magic bytes; `.dbf` or `.zip` only (zip via R5).
5. Rate limited per client (5 per hour) and globally; source URL and final resolved IP recorded in provenance and on the certificate.
