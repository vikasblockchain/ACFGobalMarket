#!/usr/bin/env bash
# Starts the 4 simulation folders (3 signers, then the bot), each with its own .env.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIM="$ROOT/simulation"
"$ROOT/scripts/sim-addresses.sh" >/dev/null || { "$ROOT/scripts/sim-addresses.sh"; echo "✗ put the missing private keys in, then run again"; exit 1; }
"$ROOT/scripts/sim-down.sh" >/dev/null 2>&1 || true
start() { # folder logfile: `exec` makes the recorded pid the node process itself, so sim-down stops it
  nohup bash -c 'cd "$1" && exec node --env-file=.env app/src/main.ts' _ "$SIM/$1" < /dev/null > "$SIM/$1/$2" 2>&1 &
  echo $! > "$SIM/$1/run.pid"
}
wait_up() { # folder url
  for _ in $(seq 40); do curl -sf "$2" >/dev/null && return 0; sleep 0.3; done
  echo "  ✗ $1 did not start: see simulation/$1/$3"; tail -5 "$SIM/$1/$3"; exit 1
}
for n in 1 2 3; do start signer-$n signer.log; done
for n in 1 2 3; do
  wait_up signer-$n "localhost:400$n/health" signer.log
  # make sure it is OUR process answering, with the key from its own folder
  want=$("$ROOT/scripts/sim-addresses.sh" | awk -v f=signer-$n '$1==f{print $2}')
  got=$(curl -s "localhost:400$n/v1/info" | sed -E 's/.*"signer":"(0x[0-9a-fA-F]{40})".*/\1/')
  kill -0 "$(cat "$SIM/signer-$n/run.pid")" 2>/dev/null && [ "$(tr A-F a-f <<< "$got")" = "$(tr A-F a-f <<< "$want")" ] ||
    { echo "  ✗ port 400$n answers as $got, expected signer-$n $want (another process on the port?)"; exit 1; }
  echo "  signer-$n up  :400$n  $want"
done
start liquidation-bot bot.log
wait_up liquidation-bot "localhost:4010/health" bot.log
echo "  liquidation-bot up  :4010  $("$ROOT/scripts/sim-addresses.sh" bot)  (status: http://localhost:4010/health)"
