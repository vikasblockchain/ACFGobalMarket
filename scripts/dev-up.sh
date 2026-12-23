#!/usr/bin/env bash
# Starts the full local stack: anvil chain -> contracts -> funded treasury -> 3 price signers -> backend -> frontend.
# Local test only. Clears local-chain (31337) rows each run: a fresh anvil chain makes them meaningless.
#   ./scripts/dev-up.sh      then open http://localhost:5173
#   ./scripts/dev-down.sh    to stop
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV="$ROOT/.dev"; mkdir -p "$DEV"
RPC=http://127.0.0.1:8545
MNEMONIC="test test test test test test test test test test test junk"   # anvil's public test mnemonic
key()  { cast wallet private-key --mnemonic "$MNEMONIC" --mnemonic-index "$1"; }
addr() { cast wallet address --private-key "$(key "$1")"; }

"$ROOT/scripts/dev-down.sh" >/dev/null 2>&1 || true

echo "▸ anvil (1s blocks)"
nohup anvil --block-time 1 --port 8545 > "$DEV/anvil.log" 2>&1 & echo $! > "$DEV/anvil.pid"
for _ in $(seq 30); do cast block-number --rpc-url $RPC >/dev/null 2>&1 && break; sleep 0.3; done

ADMIN=$(addr 0)
# Two quote keys, as in production (one per cloud). The local backend signs with #1; #3 stands in
# for the second cloud's key. Any one of them may sign a quote.
# Quote key: the backend's own key (QUOTE_SIGNER_PRIVATE_KEY in backend/.env) if you put one there,
# else anvil #1. Slot 1 is anvil #3. Your key is never overwritten.
BACKEND_QUOTE=$(cd "$ROOT/backend" && [ -f .env ] && node --env-file=.env -e '
  const k = process.env.QUOTE_SIGNER_PRIVATE_KEY || "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) process.exit(1);
  console.log(require("viem/accounts").privateKeyToAccount(k).address)' 2>/dev/null) || BACKEND_QUOTE=""
QUOTES="${BACKEND_QUOTE:-$(addr 1)},$(addr 3)"
# Price signers and the liquidation bot: the keys YOU put in simulation/*/.env (see simulation/README.md).
# Without them the chain still starts with stand-in test keys; add your keys, then:
#   ./scripts/sim-register.sh && ./scripts/sim-up.sh
if SIGNERS=$("$ROOT/scripts/sim-addresses.sh" signers 2>/dev/null) && BOT=$("$ROOT/scripts/sim-addresses.sh" bot 2>/dev/null); then
  SIM_KEYS=1
else
  SIM_KEYS=0; SIGNERS=$(for i in 5 6 7; do addr "$i"; done | paste -sd, -); BOT=$(addr 8)
fi
# The two liquidation bots: your bot (slot 0) and anvil #9 as the second slot.
LIQS="$BOT,$(addr 9)"
# Price signers: anvil accounts #5-#7. In production each is a different machine run by a different
# person, with its own key and its own Twelve Data key (see signer/README.md).
SIGNER_PORTS=(4001 4002 4003)
echo "▸ deploy contracts (admin $ADMIN, quote keys $QUOTES, liquidators $LIQS, price signers 2 of 3)"
cd "$ROOT/contracts"
OUT=$(ADMIN=$ADMIN QUOTE_SIGNERS=$QUOTES LIQUIDATORS=$LIQS PRICE_SIGNERS=$SIGNERS PRICE_THRESHOLD=2 \
  forge script script/Deploy.s.sol --rpc-url $RPC --broadcast --private-key "$(key 0)" 2>&1)
ACF=$(echo "$OUT" | awk '/MockACF/ {print $2}')
TREASURY=$(echo "$OUT" | awk '/Treasury / {print $2}')
ENGINE=$(echo "$OUT" | awk '/TradingEngine/ {print $2}')
[ -n "$ENGINE" ] || { echo "$OUT"; exit 1; }
echo "  ACF $ACF  Treasury $TREASURY  Engine $ENGINE"

echo "▸ fund treasury with 1,000,000 test ACF"
K0=$(key 0)
cast send $ACF "mint(address,uint256)" $ADMIN 1000000ether --private-key $K0 --rpc-url $RPC >/dev/null
cast send $ACF "approve(address,uint256)" $TREASURY 1000000ether --private-key $K0 --rpc-url $RPC >/dev/null
cast send $TREASURY "fund(uint256)" 1000000ether --private-key $K0 --rpc-url $RPC >/dev/null

echo "▸ backend .env + DB migrate (clears local-chain rows only)"
cd "$ROOT/backend"
[ -f .env ] || cp .env.example .env
grep -q '^TWELVEDATA_API_KEY=.\+' .env || { echo "  ✗ set TWELVEDATA_API_KEY in backend/.env"; exit 1; }

# Price signers: 3 folders built from ./signer (local-signers/signer-N, see scripts/signers-build.sh),
# started after the backend settings below, which they read. Fixed ports 4001-4003.
SIGNER_URLS=$(for p in "${SIGNER_PORTS[@]}"; do printf 'http://127.0.0.1:%s\n' "$p"; done | paste -sd, -)
set_env() { if grep -q "^$1=" .env; then perl -pi -e "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
set_env CHAIN_ID 31337
set_env RPC_URL $RPC
set_env TRADING_ENGINE_ADDRESS $ENGINE
set_env TREASURY_ADDRESS $TREASURY
set_env ACF_ADDRESS $ACF
[ -n "$BACKEND_QUOTE" ] || set_env QUOTE_SIGNER_PRIVATE_KEY "$(key 1)"   # only when you have not set your own
perl -ni -e 'print unless /^(EXECUTOR_PRIVATE_KEY|MAX_DEADLINE_SEC)=/' .env   # old relayer settings
set_env INDEXER_START_BLOCK 0
set_env INDEXER_FINALITY confirmations   # anvil has no real finality; Polygon uses 'finalized'
set_env INDEXER_CONFIRMATIONS 2
set_env INDEXER_POLL_MS 1000
set_env DEV_EXPLORER true
set_env PRICE_SIGNER_URLS "$SIGNER_URLS"
# Paid Twelve Data plan (610 credits/min, no daily limit). 73 listed assets (forex, metals, oil, crypto); copper (HG) is left out for now.
set_env TWELVEDATA_CREDITS_PER_MIN 300
set_env TWELVEDATA_CREDITS_PER_DAY 1000000
set_env PRICE_POLL_INTERVAL_SEC 15
set_env ENABLED_ASSETS XAU,XAG,XPT,XPD,WTI,EUR,GBP,AUD,NZD,USDJPY,USDCHF,USDCAD,USDINR,USDCNH,USDSGD,USDHKD,USDKRW,USDTRY,USDZAR,USDMXN,USDBRL,EURGBP,EURJPY,GBPJPY,EURCHF,EURAUD,EURCAD,GBPCHF,AUDJPY,CADJPY,CHFJPY,NZDJPY,AUDNZD,GBPAUD,EURNZD,AUDCAD,USDSEK,USDNOK,USDPLN,USDHUF,USDCZK,USDILS,USDTHB,USDIDR,USDMYR,USDPHP,USDTWD,USDCNY,USDCLP,USDCOP,USDPEN,USDRON,USDEUR,USDGBP,USDAUD,USDNZD,XAUEUR,XAUGBP,XAUJPY,XAUXAG,BTC,ETH,XRP,BNB,TRX,DOGE,LTC,LINK,DOT,NEAR,XLM,AVAX,UNI
echo "▸ simulation: signer-1, signer-2 (live stream), signer-3 (on demand), liquidation-bot"
"$ROOT/scripts/sim-build.sh" "$ENGINE" > "$DEV/sim-build.log" 2>&1 || { tail -20 "$DEV/sim-build.log"; exit 1; }
if [ "$SIM_KEYS" = 1 ]; then
  cast rpc anvil_setBalance "$BOT" 0x56BC75E2D63100000 --rpc-url $RPC >/dev/null   # 100 test POL for gas
  "$ROOT/scripts/sim-up.sh"
else
  echo "  ⚠ no keys yet in simulation/*/.env: signers and bot not started (trading needs them)."
  echo "    Put the 4 private keys in, then: ./scripts/sim-register.sh && ./scripts/sim-up.sh"
fi
npx prisma migrate deploy > "$DEV/migrate.log" 2>&1
# A fresh anvil chain invalidates rows from the previous local chain. Clear ONLY chain 31337 rows;
# data for any other chain (Amoy, Polygon) is never touched.
cat <<'SQL' | npx prisma db execute --stdin --schema prisma/schema.prisma >> "$DEV/migrate.log" 2>&1
DELETE FROM orders WHERE chain_id = 31337;
DELETE FROM trades WHERE chain_id = 31337;
DELETE FROM chain_events WHERE chain_id = 31337;
DELETE FROM indexer_state WHERE chain_id = 31337;
DELETE FROM treasury_entries WHERE chain_id = 31337;
SQL

echo "▸ backend"
npx nest build > "$DEV/build.log" 2>&1
nohup node dist/main.js > "$DEV/backend.log" 2>&1 & echo $! > "$DEV/backend.pid"
for _ in $(seq 40); do curl -sf localhost:3000/health >/dev/null && break; sleep 0.5; done
curl -sf localhost:3000/health >/dev/null || { tail -20 "$DEV/backend.log"; exit 1; }

echo "▸ frontend"
cd "$ROOT/frontend"
rm -f .env.local   # left by amoy-up.sh: it would point the app at Amoy
# 5173, or the next free port if another app is using it (never stop someone else's server)
WEB_PORT=5173; while lsof -nP -iTCP:$WEB_PORT -sTCP:LISTEN >/dev/null 2>&1; do WEB_PORT=$((WEB_PORT+1)); done
nohup npx vite --port $WEB_PORT --strictPort > "$DEV/frontend.log" 2>&1 & echo $! > "$DEV/frontend.pid"
for _ in $(seq 40); do curl -sf localhost:$WEB_PORT >/dev/null && break; sleep 0.5; done

cat <<MSG

✔ Local stack running
  Frontend   http://localhost:$WEB_PORT
  Backend    http://localhost:3000   (logs: .dev/backend.log)
  Chain      $RPC (chain 31337)
  Signers    $SIGNER_URLS   (2 of 3 must agree; logs: simulation/signer-N/signer.log)
  Liq. bot   http://localhost:4010/health   (log: simulation/liquidation-bot/bot.log)

  In the UI pick "Use local test account" → Trader A, click "+ Test ACF", "Approve ACF", then Buy.
  Each buy/sell is sent from the trader's own wallet, which pays the POL gas.
  "Admin (deployer)" unlocks pause / refund all / treasury funding in the System tab.
  Stop everything: ./scripts/dev-down.sh
MSG
