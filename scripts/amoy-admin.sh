#!/usr/bin/env bash
# Amoy admin actions with the key in amoy/.env (never on the command line, never printed).
#   ./scripts/amoy-admin.sh status | lock-price | fund <ACF> | withdraw <ACF|all> [to]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a; . "$ROOT/amoy/.env"; set +a
exec node "$ROOT/scripts/amoy-admin.mjs" "$@"
