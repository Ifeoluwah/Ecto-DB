# Spec 08: Production deploy

## Overview

Run Lazarus DB at a public HTTPS URL on one Ubuntu 24.04 VM (Google Cloud e2-medium, x86, 4 GB RAM), host `34-39-122-134.sslip.io`. The production stack is separate from the dev compose file. It keeps every claim from the roadmap: the query path is read-only, raw files stay on the server, and no running service holds superuser credentials.

This spec covers the deployment part of roadmap row 7 (`08-deploy-and-submission`). The README's post-hackathon roadmap and other submission material are not part of it.

---

### R1: Production compose file

| ID | Requirement |
|----|-------------|
| R1.1 | `docker-compose.prod.yml` is separate from `docker-compose.yml`, with its own project name (`lazarus-prod`), so a local smoke run never touches dev containers or volumes. |
| R1.2 | `postgres` (16): no published port; data in the named volume `pg_data`; `init.sh` runs on first boot. |
| R1.3 | `postgraphile`: `graphile/postgraphile:4.14.1` (pinned), with the dev flags (`--schema resurrected --watch --disable-default-mutations --retry-on-init-fail`), connected as `lazarus_readonly` only. |
| R1.4 | `backend`: no `--reload`, no debug, one worker (the rate limiters are in memory), `TRUST_FORWARDED_FOR=true`, no published port. |
| R1.5 | `caddy`: the only service with published ports (80, 443 and 443/udp). |
| R1.6 | Every service has `restart: unless-stopped` and a healthcheck. Logs are size-capped. |
| R1.7 | `docker compose -f docker-compose.prod.yml config` validates, and it refuses to start when a required variable is missing. |

### R2: Caddy and the frontend

| ID | Requirement |
|----|-------------|
| R2.1 | The frontend is built in a multi-stage image (`frontend/Dockerfile.prod`): Node builds the static files, and the final Caddy image serves them from `/srv`. |
| R2.2 | Routing: `/api/*` goes to the backend; `/graphql`, `/graphql/*` (watch stream) and `/graphiql` go to PostGraphile; everything else is served by the SPA, falling back to `index.html`. |
| R2.3 | HTTPS is automatic for `SITE_HOST`: Let's Encrypt for a public name, Caddy's internal CA for `localhost`. Certificates persist in the `caddy_data` volume. HTTP redirects to HTTPS. |
| R2.4 | Caddy replaces `X-Forwarded-For` with the real client address and ignores any value the client sent. |

### R3: Least privilege and secrets

| ID | Requirement |
|----|-------------|
| R3.1 | Secrets come only from `.env` on the server. Each service receives only the variables it needs (no `env_file: .env`). |
| R3.2 | The Postgres superuser password reaches the `postgres` container only. PostGraphile runs without `--owner-connection`. Its watch fixtures are installed once at first boot by the superuser (`backend/db/prod/postgraphile-watch.sql`). |
| R3.3 | The tamper script (`backend/scripts/demo_tamper.py`) is not in the backend image, and `DEMO_TAMPER` is not set. |
| R3.4 | `.env.prod.example` lists every variable with safe placeholders: database passwords, `LLM_API_KEY`, `SITE_HOST=34-39-122-134.sslip.io` and `KIRO_ENGINE_ENABLED=false`. `.gitignore` ignores every `.env*` file except the two examples. |

### R4: First-boot seed

| ID | Requirement |
|----|-------------|
| R4.1 | With `SEED_SAMPLES=true` (prod only; the default is false), the backend resurrects the sample files after startup, in the background. The order is the demo allowlist (census, Natural Earth countries, injection fixture), then every `.dbf` in `sample-data/graveyard/`. |
| R4.2 | It runs only when no resurrection exists apart from these files. A file is skipped if any resurrection of its bytes exists, verified or not, so a restart never resurrects a file twice. |
| R4.3 | A Postgres advisory lock stops two backends from seeding at once. |
| R4.4 | Seeding uses the normal pipeline as `lazarus_ingestor`, so every seeded table gets the usual hash-based verification and Resurrection Certificate. Each result is logged. |

### R5: Demo safety

| ID | Requirement |
|----|-------------|
| R5.1 | Upload limit 50 MB: the backend refuses larger files with its own message, and Caddy stops request bodies over 51 MiB (50 MiB plus multipart overhead). |
| R5.2 | Timeouts: Caddy reads headers within 10 s and bodies within 2 min, and closes idle connections after 2 min. Proxy dial timeout is 5 s, and response headers must arrive within 150 s (API) or 30 s (GraphQL). Read-only queries keep their 5 s statement timeout. |
| R5.3 | The rate limiters key on the forwarded client address, and a client cannot choose that address. |

### R6: Operations

| ID | Requirement |
|----|-------------|
| R6.1 | `scripts/deploy.sh` runs `git pull`, then `docker compose -f docker-compose.prod.yml up -d --build`, waits for the backend to be healthy, and prints the service status and `/api/health`. |
| R6.2 | `DEPLOY.md` gives exact steps for a fresh VM: firewall, clone, `.env`, start, health check, update, and volume backup and restore. |

### R7: Acceptance

| ID | Requirement |
|----|-------------|
| R7.1 | A local smoke run (`SITE_HOST=localhost`, internal TLS) serves the SPA (including a client-route fallback), `/api/health` with status ok, and `/graphql` with the seeded tables and no mutations. |
| R7.2 | Watch mode picks up a table created after startup, without superuser. |
| R7.3 | Spoofed `X-Forwarded-For` headers do not bypass the demo rate limit, and a different real client is counted separately. |
| R7.4 | A 52 MiB upload is stopped by Caddy (413), and a 50.5 MiB upload is refused by the backend (413, "File exceeds 50 MB limit"). |
| R7.5 | Backend tests cover the seed: the file list, seeding once, a restart adding nothing, no seeding over other work, the lock, and the default being off. |
