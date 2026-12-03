# Deploying Lazarus DB

Production runs on one Ubuntu 24.04 VM with `docker-compose.prod.yml`. The steps below are for a Google Cloud e2-medium (x86, 4 GB RAM), with Docker already installed via `get.docker.com`. The example host is `34-39-122-134.sslip.io`, which resolves to `34.39.122.134`.

## What runs

| Service | Role | Public |
|---|---|---|
| `caddy` | Serves the built SPA, proxies `/api/*` to the backend and `/graphql`, `/graphiql` to PostGraphile, gets the HTTPS certificate for `SITE_HOST` | ports 80, 443 |
| `backend` | FastAPI, one worker, no reload; resurrects the sample files on first boot | no |
| `postgraphile` | PostGraphile 4.14.1, read-only (`lazarus_readonly`), watch mode, no mutations | no |
| `postgres` | Postgres 16, data in the `pg_data` volume | no |

Limits: uploads up to 50 MB (the backend refuses larger files; Caddy stops anything over 51 MiB). Read-only queries time out after 5 s. The backend trusts `X-Forwarded-For` only because Caddy is the only way in.

## 1. Open the firewall

In the Google Cloud console, allow HTTP and HTTPS on the VM (Edit VM → Firewall → "Allow HTTP traffic" and "Allow HTTPS traffic"), or:

```bash
gcloud compute instances add-tags <vm-name> --tags=http-server,https-server --zone=<zone>
```

Port 80 must be reachable for Let's Encrypt to issue the certificate. Do not open 5432, 5000 or 8000; nothing listens on them publicly.

## 2. Clone

```bash
sudo usermod -aG docker "$USER" && newgrp docker   # once, so docker runs without sudo
git clone https://github.com/Ifeoluwah/Lazarus-DB.git
cd Lazarus-DB
```

## 3. Create `.env`

```bash
cp .env.prod.example .env
chmod 600 .env
for v in POSTGRES_PASSWORD ADMIN_PASSWORD INGESTOR_PASSWORD READONLY_PASSWORD; do
  sed -i "s|^$v=CHANGE_ME|$v=$(openssl rand -hex 24)|" .env
done
nano .env   # set SITE_HOST=34-39-122-134.sslip.io and LLM_API_KEY (or leave it empty for preset queries only)
```

Check that no `CHANGE_ME` is left: `grep CHANGE_ME .env` should print nothing. Keep `KIRO_ENGINE_ENABLED=false`. `.env` is gitignored; never commit it.

## 4. Start

```bash
./scripts/deploy.sh
```

This pulls `main`, builds the images and starts the stack, waits for the backend to be healthy, and prints the service status and `/api/health`. The first build takes a few minutes.

On first boot (an empty `pg_data` volume):

- Postgres runs `backend/db/init.sh` (roles, schemas, the append-only, hash-chained audit log) and `backend/db/prod/postgraphile-watch.sql` (PostGraphile's watch fixtures, installed by the superuser so PostGraphile itself never needs superuser).
- The backend resurrects the sample files once: Census counties, Natural Earth countries, the injection fixture, then every `.dbf` in `sample-data/graveyard/` (including Historic England). Follow it with `docker compose -f docker-compose.prod.yml logs -f backend | grep Seed`. It never runs over a database that holds other resurrections, and a restart never resurrects a file twice.

## 5. Check health

```bash
docker compose -f docker-compose.prod.yml ps              # every service "healthy"
curl -s https://34-39-122-134.sslip.io/api/health         # {"status":"ok", ...}
curl -s https://34-39-122-134.sslip.io/graphql \
  -H 'Content-Type: application/json' -d '{"query":"{__typename}"}'
```

Then open `https://34-39-122-134.sslip.io/` in a browser. If HTTPS fails at first, see Caddy's log: `docker compose -f docker-compose.prod.yml logs caddy` (usually port 80 is not open yet, or DNS does not point at the VM).

## 6. Update

```bash
cd ~/Lazarus-DB
./scripts/deploy.sh
```

Volumes are kept: the database and Caddy's certificates survive rebuilds. New migrations in `backend/db/migrations/` run when the backend starts.

## 7. Back up and restore

A logical dump (small, portable; run from the repo directory):

```bash
set -a; . ./.env; set +a
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "lazarus-$(date +%F).dump"
```

A copy of the whole data volume (stop the stack first so the files are consistent):

```bash
docker compose -f docker-compose.prod.yml stop
docker run --rm -v lazarus-prod_pg_data:/data:ro -v "$PWD":/backup alpine \
  tar czf "/backup/pg_data-$(date +%F).tar.gz" -C /data .
docker compose -f docker-compose.prod.yml start
```

Copy backups off the VM, e.g. `gcloud compute scp <vm-name>:~/Lazarus-DB/lazarus-*.dump . --zone=<zone>`.

Restore a dump onto an empty volume. Start only Postgres first, so the backend does not seed before the restore:

```bash
set -a; . ./.env; set +a
docker compose -f docker-compose.prod.yml down -v          # only if replacing the current data
docker compose -f docker-compose.prod.yml up -d postgres
sleep 15                                                    # first-boot init scripts
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists < lazarus-YYYY-MM-DD.dump
docker compose -f docker-compose.prod.yml up -d
```

`down -v` deletes the database volume; take a dump first. After the restore, `/api/health` should report `"chain_intact": true`.

## Notes

- **Watch fixtures on an existing volume.** They are installed only when `pg_data` is first created. For a volume created some other way, install them once: `docker compose -f docker-compose.prod.yml exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /docker-entrypoint-initdb.d/20-postgraphile-watch.sql`. PostGraphile logs "Failed to setup watch fixtures" on every start; that is expected, because it runs without superuser and the fixtures already exist.
- **Changing passwords.** Role passwords are set by `init.sh` on first boot only. Changing them in `.env` later also needs `ALTER ROLE ... PASSWORD` in the database.
- **Not in production.** The tamper demo script (`backend/scripts/demo_tamper.py`, `DEMO_TAMPER`) is not in the backend image, and no running service has superuser credentials. Do not add `SUPERUSER_DATABASE_URL` to the server's `.env`.
- **Local smoke run.** With `SITE_HOST=localhost`, Caddy uses its internal CA, so use `curl -k https://localhost/api/health`. Use `docker compose --env-file <file> -f docker-compose.prod.yml ...` to point at a throwaway env file, and `docker compose -p lazarus-prod down -v` to remove it afterwards.
