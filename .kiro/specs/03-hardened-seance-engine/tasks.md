# Spec 03: Tasks

Work in order. Each task ends with its check passing, a kiro-notes entry and a commit `Spec 03 Task N: <title>`.

---

## Task 1: Engine round and result shape (R1.2–R1.4, R3)

- [ ] `app/seance/schema.py`: scope tables and schema metadata only.
- [ ] `app/seance/engine.py`: prompt, `extract_sql`, one retry with the Ring 1 error fed back.
- [ ] `app/seance/service.py`: `run_guarded()` mapping `guarded_query` to the three-ring result.
- [ ] Tests: output validation with a mocked engine (non-SELECT, multiple statements, retry, second failure blocked and logged); schema payload has no row data.

**Check:** `pytest backend/tests/seance -q` passes.

---

## Task 2: Ask and SQL endpoints with rate limit (R1, R2, R6)

- [ ] `app/seance/router.py`: `POST /api/seance/ask`, `POST /api/seance/sql`; registered in `main.py`; per-IP limiter.
- [ ] Tests: ask end to end with a recording mock transport (payload has no row data), 503 when no engine, 404 scope, blocked returns 200 with the ring, audit rows written, 429.

**Check:** `pytest backend/tests/seance -q` passes.

---

## Task 3: Presets and audit trail (R4, R5)

- [ ] `app/seance/presets.py`, `GET /api/seance/presets`, `POST /api/seance/presets/{id}/run`, startup check.
- [ ] `GET /api/seance/audit`.
- [ ] Tests: every preset validates; blocked presets block at Ring 1; haunted record flagged; unavailable when the demo table is missing; audit endpoint and chain state.

**Check:** `pytest backend/tests/seance -q` passes.

---

## Task 4: Séance Console UI (R7)

- [ ] `frontend/src/api.ts` Séance types and calls; `lib/seance.ts` ring states.
- [ ] `components/Seance/`: console, rings, results table, audit strip; route replaces the placeholder.
- [ ] Tests: ring states, flagged cells and note, engine badge, presets, reduced motion; shell test updated for the real page.

**Check:** `npx vitest run` and `npm run build` pass.

---

## Task 5: Integration (R8)

- [ ] Whole backend and frontend suites pass; build passes.
- [ ] Live check against the stack: presets (allowed, flagged, blocked) and one ask through the engine chain.
- [ ] Tick all boxes; push.
