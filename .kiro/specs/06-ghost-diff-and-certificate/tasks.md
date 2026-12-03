# Spec 06: Tasks

Priority order. Each task ends with its check passing, a kiro-notes entry, a commit `Spec 06 Task X: <title>` and a push.

---

## Task A: Keep the source file (R1)

- [x] Migration `005-source-files.sql`; loader stores the source in the same transaction; startup backfill of matching sample files.
- [x] `POST /api/resurrect` idempotent (`already_resurrected`, `force`); Altar notice with "Resurrect again".
- [x] Tests: dedupe, same transaction, idempotency, force; Altar notice.

## Task B: Column-level proof (R2)

- [x] `verifier/source.py`, `verifier/proof.py`, `round_trip_check()` extracted; `GET /api/resurrections/{id}/proof`.
- [x] Tests: proofs match for a generated fixture, the injection fixture and Census; 409 without a source.

## Task C: Naive import simulation (R3)

- [x] `verifier/naive.py`; `GET /api/resurrections/{id}/naive`.
- [x] Tests: hand-built DBF with known answers per rule; headline with N > 0 and N = 0.

## Task D: Ghost Diff & Certificate page (R4)

- [x] `GET /ghost`, `GET /manifest`.
- [x] Page: picker, hero, naive-vs-Lazarus, sliders with chips, certificate with proof grid and manifest download.
- [x] Tests: ghost chips, manifest shape; frontend slider, proof grid; build.

## Task E: Tamper detection (R5)

- [x] `POST /reverify`; certificate crack in the UI.
- [x] `backend/scripts/demo_tamper.py`; `POST /api/demo/rewrite-history`.
- [x] Tests: untouched passes; tampered copy names row and column; script refuses without `DEMO_TAMPER=1`; rewrite refused and logged; frontend crack state.

## Task F: The Graveyard (R6)

- [x] `GET /api/graveyard`; demo allowlist `graveyard:<file>`; Graveyard page and nav item.
- [x] Tests: 0 and 2 files, allowlist; frontend list and headline.
- [x] Whole suites and build pass; live check; tick all boxes; push.


---

## Follow-up: minimal certificate with expandable details

- [x] Verify results include per-check entries (record count, checksum, round trip) with pass/fail, short evidence and, for a failure, the first differing row, column, expected and actual (PII-redacted): in `POST /api/resurrect` and in `/proof`.
- [x] Three status dots next to the stamp (tooltips on hover); the dots (a button with aria-expanded) or the stamp expand a thin monospace panel; collapsed by default; smooth expand, instant with reduced motion; on the X-Ray and the Ghost Diff pages.
- [x] Tests: backend pass and forced failures; frontend collapsed default, expand, tooltip, failure line.
