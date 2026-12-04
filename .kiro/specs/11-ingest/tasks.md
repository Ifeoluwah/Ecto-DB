# Spec 11: Tasks

Branch `feature/ingest`. Each task ends with passing tests, a kiro-notes entry (including security decisions), a commit "Spec 11 Task X: <title>" and a push of the branch. Merged into `main` only after every test passes and the user approves. Final step: `docs/security-ingest.md`.

## Task A: Instant header peek (R1)
- [x] `lib/peek.ts`: defensive header parse (32 bytes + descriptors, capped), facts for the drop circle.
- [x] Altar shows the peek; "Not a readable .dbf header" disables Resurrect.
- [x] Parity fixture with the server's header facts (census, countries, Historic England) checked by a backend test and a frontend test; non-dbf, truncated and too-many-fields cases.

## Task B: .cpg sidecar pairing (R2)
- [x] Limits module and ingest flags; `security_events` helper.
- [x] `.cpg` allowlist parser; precedence override > .cpg > header > detection; "Sidecar-declared (.cpg)".
- [x] `.cpg` SHA-256 stored with the source, on the certificate and manifest.
- [x] Tests: precedence, unknown codepage, oversized, lying `.cpg`.

## Task C: CLI (R3)
- [ ] `backend/cli` package `lazarus` with `resurrect` and `verify`; entry point in pyproject.
- [ ] Tests against a test server: exit codes 0/1/2, tampered export, --force, timeouts.
- [ ] README CLI section.

## Task D: dBASE III memo (R4)
- [ ] `.dbt` reader with bounds checks and limits; refusal of dBASE IV / FoxPro memo.
- [ ] Memo text through checksum, column proofs, re-verify and round trip (exporter writes `.dbt`); `.dbt` SHA-256 on the certificate.
- [ ] Fixtures and tests: short, multi-block, empty, cp1252 non-ASCII; broken pointer, oversize, wrong format.

## Task E: Zip to project (R5)
- [ ] Safe zip reader (streamed limits, name rules, temp dir cleanup).
- [ ] `POST /api/projects/import-zip`; Altar "Resurrect as project"; "n of m verified".
- [ ] Tests: 3-file happy path, zip slip, zip bomb (ratio, total), nested zip, encrypted entry, too many files, duplicate names.

## Task F: Paste a link (R6)
- [ ] URL validator, pinned-IP fetch, redirect re-validation, streamed caps, magic bytes, rate limit.
- [ ] `POST /api/resurrect-url`; "or paste a link"; provenance on the certificate.
- [ ] Tests (mocked network): allowlist miss, http, private IP, host resolving to 127.0.0.1, redirect off-allowlist, more than 3 redirects, oversized stream, slow response, non-dbf body.

## Finish
- [ ] `docs/security-ingest.md`: threat model, every limit and why, production flags.
