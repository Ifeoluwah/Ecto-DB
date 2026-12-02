# Spec 04 — Tasks

Work in order. Each task ends with its check passing, a kiro-notes entry and a commit `Spec 04 Task N: <title>`.

---

## Task 1 — Foundations: pipeline extraction, dependencies, compose (R7)

- [x] `app/parsers/pipeline.py` with `resurrect_bytes()` and `PipelineError`; POST handler delegates, responses unchanged.
- [x] `requirements.txt`: `sqlglot`, `mcp>=1.9,<2`.
- [x] `docker-compose.yml`: `name: lazarus-db`; backend mounts `./sample-data:/sample-data:ro`, `SAMPLE_DATA_DIR=/sample-data`; `config.py` setting `sample_data_dir`.
- [x] `app/tools/context.py` (`ToolContext`, `ToolError`, `NotFound`) and `app/tools/envelope.py`.

**Check:** backend rebuilt; whole backend suite passes; health ok.

---

## Task 2 — Injection detector and scanner (R3, R1)

- [x] `app/tools/injection.py`: `detect()`, `scan_legacy_prompt_injection()` with security-event logging.
- [x] `app/tools/router.py`: `POST /api/resurrections/{id}/injection-scan`; registered in `main.py`.
- [x] Tests: detector reasons and ordinary text; fixture flagged and logged; Census clean; endpoint; envelope redaction.

**Check:** `pytest backend/tests/tools -q` passes.

---

## Task 3 — guarded_query (R2, R1)

- [x] `app/tools/guarded_query.py`: three rings, LIMIT 200, timeout, audit log.
- [x] Tests per R8.1.

**Check:** `pytest backend/tests/tools -q` passes.

---

## Task 4 — Catalog tools and resurrect_and_verify (R4)

- [x] `app/tools/catalog.py`: `list_tables`, `read_certificate`, `inspect_hex_headers`.
- [x] `app/tools/resurrect.py`: `resurrect_and_verify` with path containment.
- [x] Tests per R8.3.

**Check:** `pytest backend/tests/tools -q` passes.

---

## Task 5 — MCP server and registration (R5)

- [x] `app/mcp_server/` FastMCP server with exactly six tools; stdio entry point.
- [ ] `.kiro/settings/mcp.json`; README section.
- [x] In-process MCP tests.

**Check:** MCP tests pass; `docker exec -i lazarus-db-backend-1 python -m app.mcp_server` answers a stdio `tools/list`.

---

## Task 6 — CLI and file-drop hook (R6)

- [ ] `backend/scripts/resurrect_cli.py`; tests against a stub API.
- [ ] `.kiro/hooks/resurrect-on-drop.json` (command hook).

**Check:** CLI tests pass; the CLI resurrects `sample-data/injection_fixture.dbf` against the live stack and prints the flagged row.

---

## Task 7 — Integration and acceptance (R8)

- [ ] Whole backend and frontend suites pass; frontend build passes.
- [ ] Stdio round trip through `docker exec`: list tools, inspect the fixture, scan it.
- [ ] Tick all boxes; record what can only be confirmed in Kiro chat (R8.7).
