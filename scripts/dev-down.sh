#!/usr/bin/env bash
# Stops the processes started by dev-up.sh.
DEV="$(cd "$(dirname "$0")/.." && pwd)/.dev"
"$(dirname "$0")/sim-down.sh"
for p in frontend backend signer1 signer2 signer3 anvil; do
  f="$DEV/$p.pid"
  if [ -f "$f" ]; then
    pid=$(cat "$f")
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null && echo "stopped $p ($pid)"
    rm -f "$f"
  fi
done
