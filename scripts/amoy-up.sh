#!/usr/bin/env bash
# Runs the whole platform against the Amoy deployment (amoy/deployment.json):
#   backend (quotes, indexer from finalised blocks), 3 price signers, liquidation bot, app.
# Stops the local stack first: it would compete for the Twelve Data key's 3 live connections.
# The local chain's settings in backend/.env are saved to backend/.env.local-backup the first time.
#   ./scripts/amoy-up.sh      then open http://localhost:5173 and connect MetaMask (Amoy)
#   ./scripts/amoy-down.sh    to stop
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV="$ROOT/.dev"; mkdir -p "$DEV"
DEP="$ROOT/amoy/deployment.json"
[ -f "$DEP" ] || { echo "✗ no Amoy deployment yet (scripts/amoy-deploy.sh --send)"; exit 1; }
j() { python3 -c "import json,sys;print(json.load(open('$DEP'))[sys.argv[1]])" "$1"; }
RPC=$(grep '^RPC_URL=' "$ROOT/amoy/.env" | cut -d= -f2- | sed 's/[[:space:]]*#.*//')
[ "$(cast chain-id --rpc-url "$RPC")" = "80002" ] || { echo "✗ RPC_URL in amoy/.env is not Amoy"; exit 1; }

echo "▸ stopping the local stack"
"$ROOT/scripts/dev-down.sh" >/dev/null 2>&1 || true

echo "▸ backend settings → Amoy"
BE="$ROOT/backend/.env"
umask 077
[ -f "$ROOT/backend/.env.local-backup" ] || { grep -q '^CHAIN_ID=31337' "$BE" && cp "$BE" "$ROOT/backend/.env.local-backup"; }
set_env() { if grep -q "^$1=" "$BE"; then K="$1" V="$2" perl -pi -e 's/^\Q$ENV{K}\E=.*/$ENV{K}=$ENV{V}/' "$BE"; else echo "$1=$2" >> "$BE"; fi; }
set_env CHAIN_ID 80002
set_env RPC_URL "$RPC"
set_env TRADING_ENGINE_ADDRESS "$(j tradingEngine)"
set_env TREASURY_ADDRESS "$(j treasury)"
set_env ACF_ADDRESS "$(j acf)"
set_env INDEXER_START_BLOCK "$(j deployBlock)"
set_env INDEXER_FINALITY finalized   # Amoy: only finalised blocks reach the database
set_env INDEXER_POLL_MS 3000
set_env PRICE_SIGNER_URLS "http://127.0.0.1:4001,http://127.0.0.1:4002,http://127.0.0.1:4003"
chmod 600 "$BE"
# the backend's quote key must be one of the two the contract trusts
Q=$(cd "$ROOT/backend" && node --env-file=.env -e 'console.log(require("viem/accounts").privateKeyToAccount(process.env.QUOTE_SIGNER_PRIVATE_KEY).address)')
[ "$(cast call "$(j tradingEngine)" 'isQuoteSigner(address)(bool)' "$Q" --rpc-url "$RPC")" = "true" ] ||
  { echo "✗ the backend's quote key $Q is not registered on the Amoy contract"; exit 1; }

echo "▸ signers + bot → Amoy"
"$ROOT/scripts/sim-build.sh" "$(j tradingEngine)" > "$DEV/sim-build.log" 2>&1 || { tail -20 "$DEV/sim-build.log"; exit 1; }
BOT=$("$ROOT/scripts/sim-addresses.sh" bot)
echo "  bot $BOT has $(cast from-wei "$(cast balance "$BOT" --rpc-url "$RPC")") POL on Amoy"
"$ROOT/scripts/sim-up.sh"

echo "▸ backend"
cd "$ROOT/backend"
npx prisma migrate deploy > "$DEV/migrate.log" 2>&1
npx nest build > "$DEV/build.log" 2>&1
nohup node dist/main.js > "$DEV/backend.log" 2>&1 & echo $! > "$DEV/backend.pid"
for _ in $(seq 60); do curl -sf localhost:3000/health >/dev/null && break; sleep 0.5; done
curl -sf localhost:3000/health >/dev/null || { tail -20 "$DEV/backend.log"; exit 1; }

echo "▸ app (Amoy)"
cd "$ROOT/frontend"
# the browser gets its own RPCs (dRPC first, then thirdweb, then the backend's) so the free plans'
# per-IP limits are not shared with the backend
printf 'VITE_API_URL=http://localhost:3000\nVITE_RPC_URL=https://polygon-amoy.drpc.org,https://80002.rpc.thirdweb.com,%s\n' "$RPC" > .env.local
# 5173, or the next free port if another app is using it (never stop someone else's server)
WEB_PORT=5173; while lsof -nP -iTCP:$WEB_PORT -sTCP:LISTEN >/dev/null 2>&1; do WEB_PORT=$((WEB_PORT+1)); done
nohup npx vite --port $WEB_PORT --strictPort > "$DEV/frontend.log" 2>&1 & echo $! > "$DEV/frontend.pid"
for _ in $(seq 40); do curl -sf localhost:$WEB_PORT >/dev/null && break; sleep 0.5; done

cat <<MSG

✔ Running on Polygon Amoy (chain 80002)
  App        http://localhost:$WEB_PORT   (connect MetaMask, network Amoy)
  Engine     https://amoy.polygonscan.com/address/$(j tradingEngine)
  Backend    http://localhost:3000   (log .dev/backend.log; indexer reads finalised blocks only)
  Signers    :4001 :4002 (live stream) :4003 (on demand)   logs simulation/signer-N/signer.log
  Bot        http://localhost:4010/health                   log  simulation/liquidation-bot/bot.log
  Admin      ./scripts/amoy-admin.sh status | fund <ACF> | withdraw <ACF|all>
  Stop       ./scripts/amoy-down.sh      Back to local: ./scripts/dev-up.sh (restores local settings)
MSG
