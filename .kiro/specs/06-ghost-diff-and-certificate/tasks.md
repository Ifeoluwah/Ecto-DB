# Spec 06: Tasks

Priority order. Each task ends with its check passing, a kiro-notes entry, a commit `Spec 06 Task X: <title>` and a push.

---

## Task A: Keep the source file (R1)

- [x] Migration `005-source-files.sql`; loader stores the source in the same transaction; startup backfill of matching sample files.
- [x] `POST /api/resurrect` idempotent (`already_resurrected`, `force`); Altar notice with "Resurrect again".
- [x] Tests: dedupe, same transaction, idempotency, force; Altar notice.

## Task B: Column-level proof (R2)

- [ ] `verifier/source.py`, `verifier/proof.py`, `round_trip_check()` extracted; `GET /api/resurrections/{id}/proof`.
- [ ] Tests: proofs match for a generated fixture, the injection fixture and Census; 409 without a source.

## Task C: Naive import simulation (R3)

- [ ] `verifier/naive.py`; `GET /api/resurrections/{id}/naive`.
- [ ] Tests: hand-built DBF with known answers per rule; headline with N > 0 and N = 0.

## Task D: Ghost Diff & Certificate page (R4)

- [ ] `GET /ghost`, `GET /manifest`.
- [ ] Page: picker, hero, naive-vs-Lazarus, sliders with chips, certificate with proof grid and manifest download.
- [ ] Tests: ghost chips, manifest shape; frontend slider, proof grid; build.

## Task E: Tamper detection (R5)

- [ ] `POST /reverify`; certificate crack in the UI.
- [ ] `backend/scripts/demo_tamper.py`; `POST /api/demo/rewrite-history`.
- [ ] Tests: untouched passes; tampered copy names row and column; script refuses without `DEMO_TAMPER=1`; rewrite refused and logged; frontend crack state.

## Task F: The Graveyard (R6)

- [ ] `GET /api/graveyard`; demo allowlist `graveyard:<file>`; Graveyard page and nav item.
- [ ] Tests: 0 and 2 files, allowlist; frontend list and headline.
- [ ] Whole suites and build pass; live check; tick all boxes; push.
