#!/usr/bin/env bash
# LOCAL CHAIN ONLY. Makes the contract trust the keys you put in the simulation folders:
#   - the backend's quote key (backend/.env) becomes quote key slot 0
#   - the 3 signer addresses become the price signers (2 of 3 needed)
#   - the bot address becomes liquidator slot 0
#   - the bot gets 100 test POL for gas (anvil_setBalance; no real money)
# Signed by the local admin (anvil #0, a public test key). Skips anything already in place.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BE="$ROOT/backend/.env"
get() { grep "^$1=" "$BE" | head -1 | cut -d= -f2- | sed 's/[[:space:]]*#.*//'; }
RPC="$(get RPC_URL)"; ENGINE="$(get TRADING_ENGINE_ADDRESS)"
[ "$(cast chain-id --rpc-url "$RPC")" = "31337" ] || { echo "✗ local chain only"; exit 1; }
ADMIN_KEY=$(cast wallet private-key --mnemonic "test test test test test test test test test test test junk" --mnemonic-index 0)

SIGNERS=$("$ROOT/scripts/sim-addresses.sh" signers) || { echo "✗ a signer key is missing: run scripts/sim-addresses.sh"; exit 1; }
BOT=$("$ROOT/scripts/sim-addresses.sh" bot) || { echo "✗ the bot key is missing (simulation/liquidation-bot/.env)"; exit 1; }
lc() { tr 'A-F' 'a-f' <<< "$1"; }

have=$(cast call "$ENGINE" "getPriceSigners()(address[])" --rpc-url "$RPC" | tr -d '[] ' | tr 'A-F' 'a-f')
want=$(echo "$SIGNERS" | tr 'A-F' 'a-f' | tr ',' '\n' | sort | paste -sd, -)
if [ "$(echo "$have" | tr ',' '\n' | sort | paste -sd, -)" != "$want" ]; then
  cast send "$ENGINE" "setPriceSigners(address[],uint8)" "[$SIGNERS]" 2 --private-key "$ADMIN_KEY" --rpc-url "$RPC" >/dev/null
  echo "  price signers set: $SIGNERS (2 of 3)"
else
  echo "  price signers already registered"
fi

if [ "$(lc "$(cast call "$ENGINE" "isLiquidator(address)(bool)" "$BOT" --rpc-url "$RPC")")" != "true" ]; then
  cast send "$ENGINE" "setLiquidator(uint8,address)" 0 "$BOT" --private-key "$ADMIN_KEY" --rpc-url "$RPC" >/dev/null
  echo "  liquidator slot 0 set: $BOT"
else
  echo "  bot already a registered liquidator"
fi

QUOTE=$(cd "$ROOT/backend" && node --env-file=.env -e '
  const k = process.env.QUOTE_SIGNER_PRIVATE_KEY || "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) process.exit(1);
  console.log(require("viem/accounts").privateKeyToAccount(k).address)' 2>/dev/null) || { echo "✗ no valid QUOTE_SIGNER_PRIVATE_KEY in backend/.env"; exit 1; }
if [ "$(lc "$(cast call "$ENGINE" "isQuoteSigner(address)(bool)" "$QUOTE" --rpc-url "$RPC")")" != "true" ]; then
  cast send "$ENGINE" "setQuoteSigner(uint8,address)" 0 "$QUOTE" --private-key "$ADMIN_KEY" --rpc-url "$RPC" >/dev/null
  echo "  quote key slot 0 set: $QUOTE (backend)"
else
  echo "  backend quote key already registered"
fi

bal=$(cast balance "$BOT" --rpc-url "$RPC")
if [ "$(echo "$bal < 1000000000000000000" | bc)" = "1" ]; then
  cast rpc anvil_setBalance "$BOT" 0x56BC75E2D63100000 --rpc-url "$RPC" >/dev/null   # 100 test POL
  echo "  bot funded with 100 test POL"
fi
