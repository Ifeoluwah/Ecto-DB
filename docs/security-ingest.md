# Ingest security (spec 11)

Spec 11 adds new ways to get files into Lazarus DB: a header peek in the browser, `.cpg` and `.dbt` sidecars, a command line, zip archives and pasted links. This document covers the threat model, every limit and why it has that value, and which inputs are switched on in production.

## Threat model

**What we protect:**
- The server and its network. No input may make the backend read or write outside its own temporary files, reach internal addresses, or run out of memory or disk.
- The stored data and its claims. 0 records lost and 0 values altered stay verified for every new input: strict decoding, record count, checksum, round trip, column proofs and re-verify.
- The append-only, hash-chained audit log. Every refused suspicious input is recorded there.

**Who we defend against:** anyone who can reach the public URL. There are no accounts, so every caller is untrusted, and so is every byte they send. That covers file contents, file names, zip entry names and headers, sidecar contents, memo pointers, URLs, redirect targets, DNS answers and HTTP response headers. CLI arguments and server responses are also untrusted on the CLI side.

**The main risks and how each is handled:**

| Risk | Defence |
|------|---------|
| Memory or disk exhaustion (huge uploads, zip bombs, endless downloads) | Size caps on every read. A read never asks for more than one byte past its limit. Zip entries are counted while streaming, and URL bodies are streamed with a hard cap. |
| Writing outside the extraction folder (zip slip, absolute paths, symlinks) | Every entry name is checked before anything is extracted. Files are written under sanitised base names into a fresh `mkdtemp` folder that is always deleted. Symlink entries are refused. |
| Nested or disguised archives | Refused by extension and also by the first bytes of the content. |
| Server-side request forgery from a pasted link | https and port 443 only, plus an exact host allowlist. Lazarus resolves DNS itself, refuses any non-public address, and connects to that exact checked address. Redirects are checked again. |
| DNS rebinding | The connection goes to the IP Lazarus checked, with SNI and `Host` set to the name. A later DNS answer is never used for that connection. |
| Codec or parser abuse through sidecars | The `.cpg` text is only matched against an allowlist; it is never passed to a codec lookup. Memo pointers are bounds-checked and nothing is read outside the `.dbt`. |
| Silent data loss or guessing | Every refusal is a clear error naming the file, row, field or offset, and nothing is partially imported without saying so. A zip import lists every per-file failure and every ignored entry. |
| Leaking file contents into logs | Security events record the type, the reason, the size and the source name or URL, never the contents. Reasons never quote the `.cpg` text. |
| CLI credential or TLS mistakes | TLS is always verified and there is no `--insecure`. The CLI takes no secrets as arguments (it reads `LAZARUS_TOKEN` from the environment), follows no redirects, and never overwrites `--cert` without `--force`. |

**Out of scope:** authentication (the product has none), malware scanning of the files' contents, and denial of service below the HTTP layer (handled by the host and reverse proxy).

## Limits

Every limit lives in `backend/app/ingest/limits.py`, and the tests import them from there. The browser peek and the CLI mirror the values they need, and tests check that the copies match.

| Limit | Value | Why |
|-------|-------|-----|
| `DBF_MAX_BYTES` | 50 MB | Unchanged from spec 02. It is larger than the demo files (the biggest is 17 MB) and keeps each parse in memory on a small VM. |
| `PEEK_MAX_DESCRIPTOR_BYTES` | 65,535 | The header length is a 16-bit field, so a real header cannot be longer. The browser never reads past it. |
| `PEEK_MAX_FIELDS` | 255 | dBASE III allows 128 fields and FoxPro allows 255. A header claiming more is not a readable dBASE header. |
| `CPG_MAX_BYTES` | 64 | A `.cpg` holds one code page name, for example `UTF-8` or `1252`. Anything longer is not a code page file. |
| `CLI_REQUEST_TIMEOUT_S` | 300 s | A resurrection is verified before the API answers, and the largest demo file takes well under this. The CLI never hangs indefinitely. |
| `CLI_MAX_RESPONSE_BYTES` | 32 MB | The proof of a wide table is large but nowhere near this. A hostile server cannot make the CLI buffer without limit. |
| `DBT_BLOCK_SIZE` | 512 | dBASE III `.dbt` files use fixed 512-byte blocks. Other block sizes belong to dBASE IV and are refused. |
| `DBT_MAX_BYTES` | 50 MB | The same size as the `.dbf` cap. |
| `MEMO_MAX_VALUE_BYTES` | 1 MB | This is far above real memo text. A missing terminator cannot make one value swallow the whole file. |
| `ZIP_MAX_BYTES` | 50 MB | The same upload cap as a `.dbf`. |
| `ZIP_MAX_DBF_ENTRIES` | 20 | A project of 20 files takes minutes to verify, not hours. Projects hold at most 50 files. |
| `ZIP_MAX_ENTRIES` | 60 | 20 `.dbf` files, each with a `.cpg` and a `.dbt`. Bigger archives are refused before any extraction. |
| `ZIP_MAX_TOTAL_UNCOMPRESSED` | 200 MB | Enough for 20 sizeable tables, while bounding the temporary disk use of one request. It is enforced on the declared sizes and again on the bytes actually extracted. |
| `ZIP_MAX_RATIO` | 100:1 | Real `.dbf` files compress about 5 to 20 times; zip bombs compress thousands of times. Enforced per entry on the declared sizes and while streaming. |
| `ZIP_MAX_NAME_BYTES` | 255 | The file-name limit of common file systems. |
| `URL_MAX_LENGTH` | 2,048 | A common browser and server limit. Longer links are almost always abuse. |
| `URL_MAX_REDIRECTS` | 3 | Real file hosts redirect once or twice (for example to a CDN). More hops are refused. |
| `URL_MAX_BYTES` | 50 MB | The same upload cap, enforced while streaming whatever `Content-Length` says. |
| `URL_CONNECT_TIMEOUT_S` | 10 s | A reachable public host connects in well under this. |
| `URL_TOTAL_TIMEOUT_S` | 30 s | It covers redirects and the download, so a slow server cannot hold a worker. |
| `URL_RATE_PER_CLIENT` | 5 per hour | Pasting a link makes the server fetch from the internet, so each visitor gets a small budget. |
| `URL_RATE_GLOBAL` | 50 per hour | Caps total outbound fetching whatever the number of visitors. |
| `URL_ALLOWED_HOSTS_DEFAULT` | `www2.census.gov`, `naciscdn.org`, `raw.githubusercontent.com`, `historicengland.org.uk` | These are the hosts of the demo data sources. Only exact names match: no wildcards, no subdomains, no IP literals. Set with `INGEST_URL_ALLOWED_HOSTS`. |

## Rules that are not numbers

- **Header peek (Task A).** It reads two slices in the browser and makes no network call. The file name is rendered as text, and any inconsistency in the header shows "Not a readable .dbf header" with Resurrect disabled.
- **`.cpg` (Task B).** It must have the same stem as its `.dbf`, ignoring case. Precedence is user override, then `.cpg`, then the header byte, then detection. A declared code page that fails strict decoding refuses the file and names the row and field. A `.cpg` that names a wrong but valid single-byte code page cannot be caught by strict decoding. In that case Lazarus adds a warning when the bytes are also valid UTF-8, and labels the encoding "Sidecar-declared (.cpg)" so the source of the choice is visible.
- **`.dbt` (Task D).** Lazarus reads only dBASE III memo files with version byte 0x83, where each memo ends at 0x1A 0x1A. It refuses:
  - a pointer to block 0 (the header block);
  - a pointer past the end of the file;
  - a pointer that is not a number;
  - a memo without its terminator;
  - a memo over 1 MB;
  - a dBASE IV block (FF FF 08 00);
  - dBASE IV and FoxPro version bytes, and `.fpt` files;
  - NUL bytes, which Postgres text cannot store.

  Memo text is included in the checksum, column proofs, re-verify and round trip; the exporter writes a dBASE III `.dbt`. The real-tool benchmark gives each tool the `.dbt` too, so the comparison is fair. The offline verifier (`tools/verify.py`) does not check memo tables yet and reports them as not verifiable.
- **Zip (Task E).** Every entry is checked before any byte is written. Refused entries:
  - absolute paths, `..` and drive letters;
  - control characters and names over 255 bytes;
  - duplicate base names once case is ignored;
  - encrypted entries and symlinks;
  - nested archives.

  Only `.dbf`, `.cpg` and `.dbt` entries are read; everything else is listed as ignored. A refused zip creates no project. A zip with no `.dbf` is refused rather than creating an empty project.
- **Links (Task F).** The content is accepted only by its first bytes (a dBASE header or `PK\x03\x04`), never by `Content-Type` or extension. Only status 200 is accepted at the end of the redirects. Requests are sent with `Accept-Encoding: identity`, so no compressed response is ever expanded. The pasted URL, the final URL, the resolved IP and the redirect chain are stored with the resurrection and shown on the certificate and in the manifest. A link to a zip goes through every zip rule, and needs `INGEST_ZIP` on as well.
- **Security events.** Each rejection writes one `security_events` row (`event_type = 'ingest_rejected'`) holding `{kind, size, source}` and the reason. Rows land in the append-only, hash-chained audit log. A failure to write the event never turns a refusal into an import.

## What is and is not covered by the certificate's hash

The certificate row, the record counts and the table checksum are in the hash-chained audit log, as before. Sidecar SHA-256s and link provenance are stored on `lazarus_meta.resurrections` (migration 009) and listed with the certificate and in the manifest. The audit tables are owned by `lazarus_admin` and cannot be altered by the ingestor's migrations, so these listings are not part of the certificate row's own hash.

## Flags

The flags are read at startup. The API refuses a disabled input with 403 and the reason, and `GET /api/ingest/features` tells the UI what to show.

| Flag | Dev default | Production (`docker-compose.prod.yml`, `.env.prod.example`) |
|------|-------------|------------------------|
| `INGEST_CPG` | on | **on** |
| `INGEST_ZIP` | on | off |
| `INGEST_URL` | on | off |
| `INGEST_MEMO_DBT` | on | off |

Production starts with only the lowest-risk new input. A `.cpg` is at most 64 bytes and is only matched against an allowlist. Zip import and pasted links widen the attack surface the most: decompression, file-system writes and outbound network requests. Memo parsing adds a new binary format. Before turning any of them on in production, review this document and the tests in `backend/tests/ingest/`.
