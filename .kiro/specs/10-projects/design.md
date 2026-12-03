# Spec 10: Design

## Data

```
lazarus_meta.projects (id text PK, name text, seed_key text unique null, created_at)
lazarus_meta.resurrections.project_id text null -> projects(id)
```

Migration `008-projects.sql` runs as `lazarus_ingestor`, like the earlier ones. `lazarus_readonly` gets SELECT through the default privileges from `init.sh`. Project tables are ordinary tables in `resurrected`, named by the loader as today.

## Backend

| Module | Change |
|---|---|
| `parsers/loader.py`, `parsers/pipeline.py` | `project_id` keyword argument (default None), written into the `resurrections` row inside the existing single transaction. |
| `demo/router.py` `find_verified` | `project_id` argument. It matches `r.project_id IS NOT DISTINCT FROM $2`, so the default (None) means project-less, as single-file behaviour expects. |
| `parsers/router.py` | `GET /api/resurrections` filters `project_id IS NULL`; the detail endpoint returns `project_id`. |
| `projects/router.py` (new) | The endpoints in R2, the rate limiter and the audit rows. |
| `projects/service.py` (new) | Id generation and validation, project lookup, file rows with their certificates, header date, totals, and the background real-tool runs. |
| `verifier/realtools.py` | `stored_totals(ctx, sha, encoding)`: per-tool status and total read from `real_tool_runs`, without loading cells. It returns None when any installed tool has no stored result. |
| `tools/guarded_query.py` | `validate(sql, tables, scope=None)` and `guarded_query(..., scope=None)`. With a scope, Ring 1 rejects a resurrected table outside it ("'x' is not in this project"). |
| `seance/schema.py`, `seance/router.py`, `seance/presets.py` | `project_id` in ask, sql and presets. Scope tables are all of the project's tables. Adds the `project-counts` preset. |
| `seed.py` | After the single files, ensures the demo project (`seed_key = 'demo'`) holds each graveyard file. The gate ("no other work") counts project-less resurrections only. |

### Totals

Per file:
- **records**: the latest certificate's `loaded_record_count`.
- **verified**: `round_trip_verified`, with header and loaded counts equal and the certificate's SHA-256 equal to the file's.
- **real_tool_total**: the worst tool's `total_altered` (as in the Graveyard).

Project:
- **files**, **records**, **verified**.
- **tools_altered**: the sum of the files' `real_tool_total` over the files with stored results.
- **pending**: files still being compared.
- **lazarus_altered**: 0 only when every file is verified.

### Background comparison

`GET /api/projects/{id}` reads stored totals. For a file with none, it starts `run_cached` in an `asyncio` task: the source comes from `source_files` and is re-parsed with the resurrection's encoding. Tasks are deduplicated by (sha, encoding) in a module-level set. The page polls every 3 s while `pending > 0`.

### Audit

`lazarus_audit.security_events` takes INSERTs from `lazarus_ingestor`. A new audit table would need `lazarus_admin`, which no running service has.
- `project_created`: `payload_snippet` is "project <id>: <name>".
- `project_file_added` and `project_file_refused`: `payload_snippet` is "project <id>: <filename> -> <table> (<records> records, verified=<bool>)".
- Severity is `info`.

## Frontend

| Area | Change |
|---|---|
| `router.ts` | Routes `project` (`#/project/<id>`) and `project-file` (`#/project/<id>/file/<rid>`). Helpers `projectHref` and `projectFileHref`. |
| `lib/current.ts` | `currentProject` in memory, alongside the current id. `setCurrentProject` and `useCurrentProject`. Broadcast like the current id. |
| `lib/projects.ts` | The browser's remembered projects in `localStorage` (`lazarus:projects`, id and name). |
| `components/Project/ProjectPage.tsx` | Header, totals strip, unlisted note, multi-file drop zone (sequential uploads), file table. |
| `components/Project/ProjectCrumb.tsx` | The breadcrumb "Project › file" plus the file switcher. Used by X-Ray, Ghost Diff and Séance. |
| `Altar.tsx` | "Create a project" (name input) and "Open the demo project". |
| `HistoryDrawer.tsx` | A Projects section above Single files. |
| `App.tsx` | Renders the project routes. A resurrection opened by URL sets or clears the current project from its `project_id`. |

Design rules (`.kiro/steering/design.md`):
- The totals strip and file table are data surfaces: calm, mono `tabular-nums` numbers, 32 px rows, hairline dividers, no glow.
- The drop zone reuses the Altar's visual language at a smaller size.
- Verification dots use emerald for passed, rose for failed and zinc for pending.
- The unlisted note is an amber, soft-tint notice.

## Not built

Accounts, private projects, deletion, renaming, moving files between projects, and project-level manifests.
