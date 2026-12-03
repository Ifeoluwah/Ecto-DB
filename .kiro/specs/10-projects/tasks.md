# Spec 10: Tasks

Branch `feature/projects`. Each task ends with passing tests, a kiro-notes entry, a commit "Spec 10 Task X: <title>" and a push of the branch. It is merged into `main` only after every test passes and the user approves.

## Task A: Data model and API (R1, R2, R3)
- [x] Migration `008-projects.sql`; `project_id` through the loader and pipeline; `find_verified` and `GET /api/resurrections` project-less only; `project_id` in the detail.
- [x] `projects/` router and service, `stored_totals`, background comparison, rate limit, audit rows.
- [x] Tests: create; several files each verified; totals; ids unguessable; 404s; limits; audit and chain; single-file dedupe and listing unchanged; rate limit.

## Task B: Project page (R4)
- [x] Routes and the project page (totals strip, drop zone, file table), and the X-Ray inside a project with its breadcrumb.
- [x] Altar "Create a project" and "Open the demo project"; History drawer Projects section.
- [x] Seed the demo project (idempotent) and test it.
- [x] Tests: page totals and table, multi-file upload, Altar create flow, History projects.

## Task C: Project context everywhere (R5)
- [ ] Current project in `lib/current.ts`; breadcrumb and switcher in X-Ray, Ghost Diff and Séance.
- [ ] Séance project scope: engine schema, Ring 1 scope, JOINs, the `project-counts` preset.
- [ ] Tests: blocked outside the project at Ring 1, a read-only JOIN, the switcher limited to the project, the current project cleared by single files.

## Task D: Honesty and safety (R6)
- [ ] The unlisted note; a check that no delete route exists; a final full run of the backend and frontend suites and the build.
