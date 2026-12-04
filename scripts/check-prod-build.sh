#!/usr/bin/env bash
# scripts/check-prod-build.sh
#
# Builds the production images exactly as the server does (scripts/deploy.sh runs
# `docker compose -f docker-compose.prod.yml up -d --build`), from a clean export
# of a git revision, so only committed files are in each build context. Local
# tests can pass while this fails (a build context that misses a file, a build
# that type-checks tests); run it before pushing to main.
#
#   scripts/check-prod-build.sh [REV]     (default HEAD)
#
# Builds only: nothing is started, pushed or deployed. .env.prod.example supplies
# the variables compose needs to read the file; no secret is used.
set -euo pipefail

rev="${1:-HEAD}"
root="$(git rev-parse --show-toplevel)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$root" archive --format=tar "$rev" | tar -x -C "$work"
cd "$work"
docker compose -f docker-compose.prod.yml --env-file .env.prod.example -p lazarus-prodcheck build
echo "Production images built from $(git -C "$root" rev-parse --short "$rev")."
