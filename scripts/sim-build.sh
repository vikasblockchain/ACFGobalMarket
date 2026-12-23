#!/usr/bin/env bash
# Builds the local simulation: 4 folders that each run like their own server.
#
#   simulation/signer-1/          price signer, live stream   port 4001
#   simulation/signer-2/          price signer, live stream   port 4002
#   simulation/signer-3/          price signer, on demand     port 4003
#   simulation/liquidation-bot/   liquidation bot              port 4010 (status page)
#
# Each folder: app/ (its own copy of the code, from ./signer or ./liquidator) and .env (its settings).
# YOU put the private key in each .env (SIGNER_PRIVATE_KEY / BOT_PRIVATE_KEY). This script never
# changes or prints those lines; it only refreshes the other settings (contract address after a
# redeploy, ports, feed mode…). Re-run it after changing ./signer or ./liquidator.
#
#   ./scripts/sim-build.sh [ENGINE_ADDRESS]    (default: from backend/.env)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIM="$ROOT/simulation"
BE="$ROOT/backend/.env"
get() { grep "^$1=" "$BE" | head -1 | cut -d= -f2- | sed 's/[[:space:]]*#.*//'; }

ENGINE="${1:-$(get TRADING_ENGINE_ADDRESS)}"
[[ "$ENGINE" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "✗ engine address missing (run dev-up first)"; exit 1; }
CHAIN_ID="$(get CHAIN_ID)"
case "$CHAIN_ID" in
  31337|80002) ;;   # local chain, or Polygon Amoy (testnet)
  *) echo "✗ these folders are for the local chain or Amoy only (backend CHAIN_ID is $CHAIN_ID); mainnet servers are set up separately"; exit 1 ;;
esac
LOCAL=$([ "$CHAIN_ID" = "31337" ] && echo 1 || echo 0)
RPC="$(get RPC_URL)"
ASSETS="$(get ENABLED_ASSETS)"

umask 077   # folders and .env files: owner-only (they hold keys)
mkdir -p "$SIM"
[ -f "$SIM/price-shock.json" ] || echo '{}' > "$SIM/price-shock.json"

# delete KEY from a .env (other lines untouched)
del_kv() { K="$2" perl -ni -e 'print unless /^\Q$ENV{K}\E=/' "$1"; }
# set KEY=VALUE in a .env, keeping every other line (including the private key) untouched
set_kv() {
  local f=$1 k=$2 v=$3
  if grep -q "^$k=" "$f"; then
    K="$k" V="$v" perl -pi -e 's/^\Q$ENV{K}\E=.*/$ENV{K}=$ENV{V}/' "$f"
  else
    printf '%s=%s\n' "$k" "$v" >> "$f"
  fi
}
copy_app() { # src dir -> dst/app, own node_modules, no tests
  mkdir -p "$2/app"
  rsync -a --delete --exclude node_modules --exclude '*.test.ts' \
    "$1/src" "$1/package.json" "$1/package-lock.json" "$1/README.md" "$2/app/" 2>/dev/null ||
  rsync -a --delete --exclude node_modules --exclude '*.test.ts' "$1/src" "$1/package.json" "$1/package-lock.json" "$2/app/"
  (cd "$2/app" && npm ci --omit=dev --silent --no-audit --no-fund)
}

PORTS=(4001 4002 4003); WS=(true true false); CREDITS=(30 30 250)
for n in 0 1 2; do
  d="$SIM/signer-$((n+1))"
  echo "▸ signer-$((n+1))  :${PORTS[$n]}  $([ "${WS[$n]}" = true ] && echo 'live stream' || echo 'on demand (REST)')"
  copy_app "$ROOT/signer" "$d"
  if [ ! -f "$d/.env" ]; then
    cat > "$d/.env" <<EOF
# signer-$((n+1)): this signer's settings. Put ITS OWN private key below (a fresh test key:
# \`cast wallet new\`). Never a key that holds real funds; never paste it into chat or git.
SIGNER_PRIVATE_KEY=
EOF
  fi
  set_kv "$d/.env" CHAIN_ID "$CHAIN_ID"
  set_kv "$d/.env" TRADING_ENGINE_ADDRESS "$ENGINE"
  set_kv "$d/.env" PORT "${PORTS[$n]}"
  set_kv "$d/.env" HOST 127.0.0.1
  set_kv "$d/.env" TWELVEDATA_API_KEY "$(get TWELVEDATA_API_KEY)"
  set_kv "$d/.env" TWELVEDATA_WS_ENABLED "${WS[$n]}"
  set_kv "$d/.env" TWELVEDATA_CREDITS_PER_MIN "${CREDITS[$n]}"
  set_kv "$d/.env" ASSETS "$ASSETS"
  set_kv "$d/.env" FRESH_SEC 15
  set_kv "$d/.env" MAX_TICK_AGE_SEC 180
  if [ "$LOCAL" = 1 ]; then
    set_kv "$d/.env" SIM_PRICE_SHOCK_FILE "$SIM/price-shock.json"   # price shocks: local chain only
    set_kv "$d/.env" SIM_NAME "signer-$((n+1))"
  else
    del_kv "$d/.env" SIM_PRICE_SHOCK_FILE   # the signer refuses it off the local chain anyway
    del_kv "$d/.env" SIM_NAME
  fi
  set_kv "$d/.env" REQUESTS_PER_MIN 600   # the backend and the bot share 127.0.0.1 locally
done

d="$SIM/liquidation-bot"
echo "▸ liquidation-bot  :4010"
copy_app "$ROOT/liquidator" "$d"
if [ ! -f "$d/.env" ]; then
  cat > "$d/.env" <<EOF
# liquidation-bot: put the bot's OWN private key below (a fresh test key: \`cast wallet new\`).
# It pays POL gas for liquidations; on the local chain sim-register.sh gives it test POL.
BOT_PRIVATE_KEY=
EOF
fi
set_kv "$d/.env" RPC_URL "$RPC"
set_kv "$d/.env" CHAIN_ID "$CHAIN_ID"
set_kv "$d/.env" TRADING_ENGINE_ADDRESS "$ENGINE"
del_kv "$d/.env" LENS_ADDRESS   # no Lens contract any more: the bot reads trades from the engine
set_kv "$d/.env" PRICE_SIGNER_URLS "http://127.0.0.1:4001,http://127.0.0.1:4002,http://127.0.0.1:4003"
set_kv "$d/.env" PRIMARY_SIGNERS 2
set_kv "$d/.env" POLL_MS 3000
set_kv "$d/.env" RESCAN_MS 30000
set_kv "$d/.env" MAX_BATCH 50
set_kv "$d/.env" FRESH_SEC 5
set_kv "$d/.env" MIN_POL 1
set_kv "$d/.env" PORT 4010
set_kv "$d/.env" HOST 127.0.0.1

missing=""
for f in signer-1 signer-2 signer-3 liquidation-bot; do
  grep -qE '^(SIGNER|BOT)_PRIVATE_KEY=0x[0-9a-fA-F]{64}' "$SIM/$f/.env" || missing="$missing $f"
done
echo "✔ built $SIM"
[ -z "$missing" ] || echo "  → put a private key in the .env of:$missing"
