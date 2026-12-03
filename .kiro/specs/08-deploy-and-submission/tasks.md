# Spec 08: Tasks

All tasks are committed together as "Spec 08: production deploy".

## Task 1: Production compose and Caddy (R1, R2, R5.1, R5.2)
- [x] `docker-compose.prod.yml`: postgres (no port, `pg_data`), postgraphile 4.14.1 (read-only, watch, no mutations), backend (no reload, one worker, `TRUST_FORWARDED_FOR=true`), caddy (only 80/443). Healthchecks, `restart: unless-stopped` and log caps on all of them.
- [x] `deploy/Caddyfile`: `/api/*`, `/graphql*`, `/graphiql`, SPA fallback, automatic HTTPS for `SITE_HOST`, 51 MiB body limit, timeouts, headers, immutable caching for `/assets/*`.
- [x] `frontend/Dockerfile.prod` (multi-stage) and a `.dockerignore` entry for `e2e/screenshots`.
- [x] Check: `docker compose -f docker-compose.prod.yml config --quiet` passes with an env file, and fails without one. `caddy validate` passes.

## Task 2: Least privilege and secrets (R3)
- [x] `backend/db/prod/postgraphile-watch.sql` (fixtures copied from the pinned image), mounted as `20-postgraphile-watch.sql`.
- [x] Explicit per-service environment. The superuser password reaches postgres only.
- [x] `.env.prod.example`; `.gitignore` ignores `.env.*` except the examples.
- [x] Check: the running backend, postgraphile and caddy containers have no superuser or `DEMO_TAMPER` values, and `/app/scripts` is absent from the backend image.

## Task 3: First-boot seed (R4)
- [x] `backend/app/seed.py`, the `seed_samples` setting (default false) and a background task in the lifespan.
- [x] `backend/tests/test_seed.py`: file order, seeding once with a restart adding nothing, no seeding over other work, the lock, the default off.
- [x] Check: on the smoke stack's first boot, 4 files were resurrected and verified. A restart reported "nothing to do".

## Task 4: Operations (R6)
- [x] `scripts/deploy.sh` (passes `bash -n` and shellcheck; LF line endings; executable).
- [x] `DEPLOY.md`: firewall, clone, `.env`, start, health, update, backup and restore (restore tested on the smoke stack).
- [x] A README link to `DEPLOY.md`.

## Task 5: Acceptance (R7)
- [x] Local smoke run with `SITE_HOST=localhost`:
  - the SPA and a client-route fallback return 200;
  - HTTP redirects to HTTPS (308);
  - `/api/health` reports ok;
  - `/graphql` lists the seeded tables, the mutation type is null, and a mutation is refused.
- [x] Watch mode: a table uploaded after startup appears in the GraphQL schema.
- [x] Rate limit: 12 requests with spoofed `X-Forwarded-For` give 10 × 200 then 429, and a request from another client gives 200.
- [x] Uploads: 52 MiB gets 413 from Caddy; 50.5 MiB gets 413 "File exceeds 50 MB limit" from the backend.
- [ ] On the VM: `./scripts/deploy.sh`, then `https://34-39-122-134.sslip.io/api/health` reports ok (operator step; follow DEPLOY.md).
