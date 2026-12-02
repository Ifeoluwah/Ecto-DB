# Spec 05 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Tasks

Work through these in order. Each task ends with its check passing, a kiro-notes entry and a commit `Spec 05 Task N: <title>`.

---

## Task 1 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Migrations: labels columns and runner (R6.1, R6.2)

- [x] Write `backend/db/migrations/002-resurrection-labels.sql` (three nullable columns, `ADD COLUMN IF NOT EXISTS`).
- [x] Replace the 001-only runner in `backend/app/main.py` with one that applies every `NNN-*.sql` in filename order.
- [x] Rebuild the backend; confirm the columns exist and `/api/health` is `ok`.

**Check:** `\d lazarus_meta.resurrections` lists `labels`, `labels_model`, `labels_created_at`; backend suite still passes.

---

## Task 2 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â PII redaction (R6.5, R7.1)

- [x] `backend/app/privacy/pii.py`: `redact()`, `field_name_suggests_pii()`, NHS Modulus 11.
- [x] `backend/tests/privacy/test_pii.py`: every kind, valid and invalid NHS numbers, name hints, and unchanged ordinary values (county names, FIPS codes, `-086.6464395`, `+32.5322367`).

**Check:** `pytest backend/tests/privacy -q` passes.

---

## Task 3 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Labels endpoint (R6.3, R6.4, R6.6ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Å“R6.10, R7.2)

- [x] `config.py`: optional `llm_api_key`; `.env.example` documents `LLM_API_KEY`.
- [x] `backend/app/labels/llm.py`: `request_labels()`, `parse_labels()`, `LabelError`.
- [x] `backend/app/labels/router.py`: the endpoint per design; register in `main.py`.
- [x] `backend/tests/labels/test_labels.py`: in-process tests (ASGI transport, pools from `TEST_*` DSNs, `httpx.MockTransport` model) covering every R7.2 case.
- [x] Fix spec 02 test hygiene: `test_checksum_roundtrip_property` also deletes its `lazarus_meta.resurrections` row, so test runs stop filling the past-resurrections list.

**Check:** `pytest backend/tests -q` passes (specs 01, 02, 05).

---

## Task 4 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Frontend foundation and app shell (R1, R2)

- [ ] Add dependencies: `@fontsource/space-grotesk`, `@fontsource/ibm-plex-mono`; dev: `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/dom`, `@testing-library/user-event`, `@testing-library/jest-dom`. Add `npm test`.
- [ ] Theme tokens in `tailwind.config.js`; base styles in `index.css`.
- [ ] `api.ts`, `router.ts`, `Header`, `StatusBadges`, `Nav`, `ResurrectionList`, `Placeholder`, `App`.

**Check:** `npm run build` passes; shell tests (badges incl. 503 and network failure, nav, placeholders, list) pass.

---

## Task 5 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Altar upload (R3)

- [ ] `Altar.tsx`: drop zone + picker, encoding dropdown, upload state, error alert, navigate on success.

**Check:** Altar tests (422 detail shown, encoding hint, 413 message, success navigates) pass; build passes.

---

## Task 6 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Hex-to-Soul X-Ray (R4)

- [ ] `lib/byteMap.ts`, `lib/hex.ts`.
- [ ] `HexDump`, `HeaderFacts`, `FieldCard`, `XRay`, `useReveal`.

**Check:** tests for byte-map parsing, header facts, hex layout, linked hover/focus both ways, reveal skip and reduced motion pass; build passes.

---

## Task 7 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Inferred labels in the UI (R5)

- [ ] `postLabels()` in `api.ts`; labels block with amber "Inferred" badge on `FieldCard`; hidden on failure.

**Check:** labels shown on 200, hidden on 503; build passes.

---

## Task 8 ÃƒÂ¢Ã¢â€šÂ¬Ã¢â‚¬Â Integration and acceptance (R7.4, R7.5)

- [ ] Rebuild the stack (`docker compose up -d --build`).
- [ ] Full backend suite and frontend tests pass; `npm run build` passes.
- [ ] Upload `injection_fixture.dbf` and `tl_2019_us_county.dbf` through the frontend proxy (`http://localhost:5173/api/resurrect`); open each detail through the proxy; `/api/health` is `ok`; `verify_chain` NULL for all three audit tables.
- [ ] Tick all checkboxes.

**Check:** all of the above confirmed.
