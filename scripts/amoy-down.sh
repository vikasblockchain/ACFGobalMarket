#!/usr/bin/env bash
# Stops what amoy-up.sh started (backend, app, signers, bot). Nothing on Amoy is touched.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/dev-down.sh"
rm -f "$ROOT/frontend/.env.local"
