#!/usr/bin/env bash
# Stops the 4 simulation processes started by sim-up.sh (only if the pid is still that process).
SIM="$(cd "$(dirname "$0")/.." && pwd)/simulation"
for f in liquidation-bot signer-1 signer-2 signer-3; do
  p="$SIM/$f/run.pid"
  [ -f "$p" ] || continue
  pid=$(cat "$p")
  if ps -p "$pid" -o command= 2>/dev/null | grep -q 'app/src/main.ts' &&
     [ "$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" = "$SIM/$f" ]; then
    kill "$pid" && echo "stopped $f ($pid)"
  fi
  rm -f "$p"
done
