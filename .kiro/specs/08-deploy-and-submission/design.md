# Spec 08: Design

## Topology

```
internet ──80/443──> caddy ──/api/*──────────────> backend:8000 ──> postgres:5432
                       │  ──/graphql, /graphiql──> postgraphile:5000 ──┘
                       └── everything else: /srv (built SPA, index.html fallback)
```

All four services share the default compose network. Only Caddy publishes ports. Volumes: `pg_data` (database), `caddy_data` (certificates and keys) and `caddy_config`.

## Files

| File | Purpose |
|---|---|
| `docker-compose.prod.yml` | The production stack (project `lazarus-prod`). |
| `deploy/Caddyfile` | Routing, HTTPS, the body limit, timeouts and headers. Mounted read-only into Caddy. |
| `frontend/Dockerfile.prod` | `node:20-slim` runs `npm ci && npm run build`; `caddy:2.10-alpine` serves `/srv`. |
| `backend/db/prod/postgraphile-watch.sql` | PostGraphile 4.14.1's `watch-fixtures.sql`, copied unchanged. Runs at first boot as `20-…` after `10-init.sh`. |
| `backend/app/seed.py` | The first-boot seed (R4). |
| `.env.prod.example` | Every production variable, with placeholders. |
| `scripts/deploy.sh` | Pull, rebuild, restart, then print health. |
| `DEPLOY.md` | Operator steps. |

The backend reuses its dev `Dockerfile`, which copies only `app/`, `db/` and `.verification/`, so `scripts/` (with the tamper script) is not in the image. Compose overrides the command to drop `--reload`.

## Decisions

**PostGraphile without superuser.** In dev, `--owner-connection` is the superuser so that watch mode can install its event triggers. PostGraphile 4.14.1 first runs `LISTEN postgraphile_watch` on its normal connection, then tries to install the fixtures. If that fails, it logs a warning and keeps watching (`PgIntrospectionPlugin.js`). Production therefore installs the fixtures once, as the superuser, from `/docker-entrypoint-initdb.d/`, and starts PostGraphile with only `lazarus_readonly`. The event-trigger functions run as the role doing the DDL (`lazarus_ingestor`), which may call `pg_notify`. Rejected alternative: passing the superuser URL to PostGraphile, as in dev. That works, but a running, internet-facing service would then hold superuser credentials.

**Forwarded addresses.** The backend already reads the first `X-Forwarded-For` address when `TRUST_FORWARDED_FOR=true`. Caddy v2 without `trusted_proxies` drops the client's `X-Forwarded-For` and sets its own, and the backend has no published port. Together, these mean the first address is the real client.

**Upload limit.** The backend's limit is 50 MiB (`50 * 1024 * 1024`). Caddy's `max_size 51MiB` leaves room for multipart overhead, so the backend gives its explicit message for files just over 50 MiB, and Caddy cuts off anything far larger before it is buffered.

**Seeding in the backend.** A one-shot seed container would conflict with `restart: unless-stopped` on every service. Seeding is a background task in the backend lifespan instead: `SEED_SAMPLES=true` turns it on, and the default is false, so dev and tests never seed. Gate: no resurrection exists for a file outside the seed set. Per file: skip if any resurrection of its SHA-256 exists. A session-level advisory lock on a read-only connection makes concurrent backends safe. Writes go through `resurrect_bytes`, the same pipeline as an upload.

**Healthchecks.**
- `postgres`: `pg_isready`.
- `postgraphile`: a `{__typename}` POST, using `wget`.
- `backend`: Python `urllib` calls `/api/health` and checks `pools_reachable`. A 503 that only reports PostGraphile as down still counts as live, so Caddy is not held back by PostGraphile.
- `caddy`: its admin endpoint on `127.0.0.1:2019`.

**Single worker.** The demo, Séance and re-verify rate limiters and the demo locks are in memory, so the backend runs one uvicorn worker.

## Out of scope

Signed images and image pinning by digest, off-VM backups, monitoring, horizontal scaling, and the README submission sections from roadmap row 7.
