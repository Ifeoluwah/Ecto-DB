# Spec 10: Projects

## Overview

A project groups several `.dbf` files that belong together, so they can be resurrected, verified and queried as one archive. Every file in a project is resurrected and verified exactly as a single upload is, with the same pipeline, the same transaction rules and the same Resurrection Certificate. Existing resurrections stay project-less and are shown under "Single files".

Work happens on the branch `feature/projects`. It is merged into `main` only when every test passes and the user approves. Tasks A to D are committed and pushed one at a time.

### Decisions recorded up front

- **Unlisted, not private.** There are no accounts. A project's id is a random, unguessable slug. Anyone with the link can view the project. Its tables live in schema `resurrected` like every other table, so they can also be read through the public read-only GraphQL API and the unscoped query tools. The project page says exactly this.
  - `GET /api/resurrections` (History and the Ghost Diff picker) lists only project-less files, so projects never appear in a public list.
  - The History drawer lists only the projects this browser created or opened.
- **Demo project name.** The roadmap rules forbid describing demo data as being from a specific year or decade unless the file confirms it. The demo project holds the graveyard files only, and none of them is from Census 2000. It is therefore named "Demo project: heritage archives" (`DEMO_PROJECT_NAME`, one constant).

---

### R1: Data model (Task A)

| ID | Requirement |
|----|-------------|
| R1.1 | Migration `008-projects.sql` adds `lazarus_meta.projects` with these columns: `id` (text primary key, 22 URL-safe characters, CHECK-constrained); `name` (1 to 80 characters); `seed_key` (unique, set only for the seeded demo project); and `created_at`. |
| R1.2 | `lazarus_meta.resurrections` gains a nullable `project_id` referencing `projects(id)`. Existing rows keep NULL. |
| R1.3 | Project ids come from `secrets.token_urlsafe(16)` (128 random bits). A malformed id is answered with 404, without a database lookup. |

### R2: API (Task A)

| ID | Requirement |
|----|-------------|
| R2.1 | `POST /api/projects` with body `{name}` creates a project and returns `{id, name, created_at}`. The name is trimmed and must be 1 to 80 characters (422 otherwise). |
| R2.2 | `GET /api/projects/{id}` returns the project, its files (oldest first) and its totals. Per file: resurrection id, filename, table, records, encoding and encoding source, certificate status (records match, verified, seq), header date ("time of death"), and real-tool totals per tool plus the worst total. Totals: file count, record count, verified count, the sum of each file's worst real-tool total, the number of files whose comparison is still running, and Lazarus altered (0 when every file is verified, otherwise null). |
| R2.3 | Real-tool results come from the shared store. A file without stored results is compared in the background (once per file at a time) and reported as `pending` until its results are stored. |
| R2.4 | `POST /api/projects/{id}/files` takes one or more `.dbf` files, each at most 50 MB. Each one runs through the existing pipeline (`resurrect_bytes`) with the project id written in the same transaction as the table, the metadata row and the stored source. It returns one result per file: resurrected and verified, refused with reasons, or already in the project (the same bytes already have a verified resurrection in this project). A project holds at most 50 files (409 beyond that). |
| R2.5 | `GET /api/projects/{id}/summary` returns `{id, name, file_count}`, for the History drawer. `GET /api/projects/demo` returns the seeded demo project's id, or 404. |
| R2.6 | `POST /api/projects` and `POST /api/projects/{id}/files` are rate-limited per client IP (`PROJECT_RATE_LIMIT`, default 10 per 60 s). |
| R2.7 | The project's own file is never found by single-file deduplication: `find_verified` and `GET /api/resurrections` consider project-less resurrections only. `GET /api/resurrections/{id}` includes `project_id`. |

### R3: Audit (Task A)

| ID | Requirement |
|----|-------------|
| R3.1 | Creating a project appends a `project_created` row to `lazarus_audit.security_events`, in the same transaction as the project row. |
| R3.2 | Each file added appends a `project_file_added` row (filename, table, records, verified), and each refused file appends a `project_file_refused` row. These rows sit in the append-only, hash-chained audit log, and `verify_chain('security_events')` still passes. |

### R4: Project page (Task B)

| ID | Requirement |
|----|-------------|
| R4.1 | Route `#/project/<id>`. The header shows the project name. The totals strip reads "N files · R records · V/N verified · tools would have altered T values · Lazarus 0", and every number comes from `GET /api/projects/{id}`. "Lazarus 0" is shown only when every file is verified. |
| R4.2 | The page has a multi-file drop zone and file input. Files are uploaded one per request, so each stays under the 50 MB limit, with progress per file. The 50 MB limit is checked before uploading. |
| R4.3 | A compact file table shows each file's filename, records, encoding, verification dots (Records, Certificate, Chain), time of death and real-tool total. Clicking a row opens `#/project/<id>/file/<resurrection id>`: the X-Ray, with the breadcrumb "Project › file". |
| R4.4 | The Altar has "Create a project" next to the drop zone. It opens a name input, and creating the project opens its page. It also has "Open the demo project" when the demo project exists. |
| R4.5 | The History drawer shows "Projects" (with file counts) above "Single files". The projects listed are the ones this browser created or opened (`localStorage`). |
| R4.6 | First-boot seed (`SEED_SAMPLES=true`) creates the demo project (`seed_key = 'demo'`) containing every `.dbf` in `sample-data/graveyard/`. It is idempotent: a restart adds no project and no file. |

### R5: Project context (Task C)

| ID | Requirement |
|----|-------------|
| R5.1 | The current resurrection gains a current project (in memory, like the current id). Opening a project or one of its files sets it. Opening a single file, "+ New resurrection" or a reload clears it. |
| R5.2 | X-Ray, Ghost Diff and Séance show the breadcrumb "Project name › file" and a file switcher listing only the project's files when a project is current. |
| R5.3 | Séance scoped to a project: the engine receives schema metadata for every table in the project. `guarded_query` allows only the project's tables, and Ring 1 blocks any other table with "'x' is not in this project". JOINs between project tables are allowed, and they still run as `lazarus_readonly` in a read-only transaction. |
| R5.4 | Preset "Compare record counts across this project's files": one guarded SELECT counting each project table's records, drawn as a bar chart. |

### R6: Honesty and safety (Task D)

| ID | Requirement |
|----|-------------|
| R6.1 | The project page shows: "Projects are unlisted, not private: anyone with this link can view them. Their tables can also be read through the public read-only GraphQL API." |
| R6.2 | There are no accounts and no deletion: no DELETE endpoint for projects or files, and no delete control in the UI. |

### R7: Tests

| ID | Requirement |
|----|-------------|
| R7.1 | Backend: create a project; upload several files, each verified; totals correct; ids unguessable (format, 128 bits, unique); malformed and unknown ids give 404; the 50 MB and 50-file limits; audit rows and an intact chain; single-file dedupe and listing unchanged; the seed project is idempotent; the rate limit. |
| R7.2 | Séance: a project-scoped query on a table outside the project is blocked at Ring 1; a JOIN across two project tables is allowed and read-only; the engine schema covers every project table; the preset runs. |
| R7.3 | Frontend: the project page totals and table; multi-file upload; breadcrumb and switcher; History projects; the Altar create flow; the existing single-file flow unchanged. |
| R7.4 | All existing backend and frontend tests pass, and `npm run build` passes. |
