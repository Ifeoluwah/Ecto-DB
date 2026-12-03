#!/usr/bin/env bash
# scripts/deploy.sh: update and (re)start production on this VM (spec 08 R6).
#
#   ./scripts/deploy.sh
#
# Pulls main, rebuilds and restarts docker-compose.prod.yml, waits for the
# backend to report healthy, then prints service status and /api/health.
# Data volumes (database, certificates) are kept.
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f docker-compose.prod.yml)

if [ ! -f .env ]; then
  echo "deploy: .env is missing. Copy .env.prod.example to .env and fill it in (see DEPLOY.md)." >&2
  exit 1
fi

git pull --ff-only
"${COMPOSE[@]}" up -d --build

echo "Waiting for the backend to report healthy..."
for _ in $(seq 1 60); do
  status=$("${COMPOSE[@]}" ps --format '{{.Health}}' backend 2>/dev/null || true)
  [ "$status" = "healthy" ] && break
  sleep 5
done

"${COMPOSE[@]}" ps

echo
echo "/api/health (inside the backend container):"
"${COMPOSE[@]}" exec -T backend python -c '
import urllib.request, urllib.error
try:
    r = urllib.request.urlopen("http://127.0.0.1:8000/api/health", timeout=10)
    print(r.status, r.read().decode())
except urllib.error.HTTPError as e:
    print(e.code, e.read().decode())
' || echo "backend did not answer"

site=$(grep -E '^SITE_HOST=' .env | tail -n 1 | cut -d= -f2- | tr -d '"'"'"' ')
if [ -n "$site" ] && command -v curl >/dev/null 2>&1; then
  echo
  echo "Public check: https://$site/api/health"
  curl -sS --max-time 15 -o /dev/null -w "HTTP %{http_code}\n" "https://$site/api/health" \
    || echo "not reachable yet (DNS, firewall, or the certificate is still being issued)"
fi
