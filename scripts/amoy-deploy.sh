#!/usr/bin/env bash
# Deploys the contracts to Polygon Amoy (testnet, chain 80002) with the key in amoy/.env.
#
#   ./scripts/amoy-deploy.sh            dry run: simulates against Amoy, sends nothing, spends nothing
#   ./scripts/amoy-deploy.sh --send     deploys for real (asks you to type DEPLOY first)
#
# The key is read from amoy/.env into the environment of forge only: it is never put on a command
# line and never printed. The deploying wallet becomes the admin. Results: amoy/deployment.json.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENVF="$ROOT/amoy/.env"
[ -f "$ENVF" ] || { echo "✗ $ENVF missing"; exit 1; }
[ "$(stat -f '%Lp' "$ENVF")" = "600" ] || chmod 600 "$ENVF"
set -a; . "$ENVF"; set +a

# MetaMask shows the key without "0x": accept both
DEPLOYER_PRIVATE_KEY="${DEPLOYER_PRIVATE_KEY:-}"; DEPLOYER_PRIVATE_KEY="${DEPLOYER_PRIVATE_KEY// /}"
[[ "$DEPLOYER_PRIVATE_KEY" =~ ^[0-9a-fA-F]{64}$ ]] && DEPLOYER_PRIVATE_KEY="0x$DEPLOYER_PRIVATE_KEY"
export DEPLOYER_PRIVATE_KEY
[[ "$DEPLOYER_PRIVATE_KEY" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "✗ put your MetaMask private key in amoy/.env (DEPLOYER_PRIVATE_KEY=0x…64 hex)"; exit 1; }
# the address, derived inside node from the environment (the key stays off the command line)
ADMIN=$(node -e 'const {privateKeyToAccount}=require(require.resolve("viem/accounts",{paths:[process.argv[1]]}));console.log(privateKeyToAccount(process.env.DEPLOYER_PRIVATE_KEY).address)' "$ROOT/backend")
CHAIN=$(cast chain-id --rpc-url "$RPC_URL")
[ "$CHAIN" = "80002" ] || { echo "✗ RPC_URL is chain $CHAIN, not Amoy (80002)"; exit 1; }

QUOTES="$QUOTE_KEY_1,${QUOTE_KEY_2:-$ADMIN}"
LIQS="$LIQUIDATOR_1,${LIQUIDATOR_2:-$ADMIN}"
BAL=$(cast balance "$ADMIN" --rpc-url "$RPC_URL")
GAS=$(cast gas-price --rpc-url "$RPC_URL")
cat <<MSG
Amoy deployment
  admin / deployer  $ADMIN   balance $(cast from-wei "$BAL") POL
  quote keys        $QUOTES
  liquidators       $LIQS
  price signers     $PRICE_SIGNERS   (2 of 3)
  RPC               $RPC_URL   gas price $(cast from-wei "$GAS" gwei) gwei
MSG
if [ "$(echo "$BAL < 2500000000000000000" | bc)" = "1" ]; then
  echo "  ⚠ under 2.5 POL: the deployment needs about 2.3 POL at today's gas price (get Amoy POL from a faucet)"
fi

export ADMIN QUOTE_SIGNERS="$QUOTES" LIQUIDATORS="$LIQS" PRICE_SIGNERS PRICE_THRESHOLD=2
cd "$ROOT/contracts"
if [ "${1:-}" != "--send" ]; then
  echo; echo "▸ dry run (nothing is sent)"
  forge script script/Deploy.s.sol --rpc-url "$RPC_URL" 2>&1 | grep -E "MockACF|MockAcfPrice|Treasury|TradingEngine|Estimated total gas|Estimated amount|SIMULATION|Error"
  echo; echo "Looks right? Deploy for real with:  ./scripts/amoy-deploy.sh --send"
  exit 0
fi

read -r -p "Deploy to Amoy now from $ADMIN? Type DEPLOY to continue: " ok
[ "$ok" = "DEPLOY" ] || { echo "cancelled"; exit 1; }
VERIFY=()
[ -n "${ETHERSCAN_API_KEY:-}" ] && VERIFY=(--verify --verifier etherscan --chain 80002)
mkdir -p "$ROOT/amoy"
# --slow: one transaction at a time, each confirmed before the next (safer on public RPCs)
forge script script/Deploy.s.sol --rpc-url "$RPC_URL" --broadcast --slow "${VERIFY[@]}" 2>&1 | tee "$ROOT/amoy/deploy.log" |
  grep -E "MockACF|MockAcfPrice|Treasury|TradingEngine|Quote key|Liquidator|ONCHAIN|Total Paid|Error|rror|verified"

pick() { awk -v k="$1" '$0 ~ k {print $2; exit}' "$ROOT/amoy/deploy.log"; }
BLOCK=$(python3 -c "import json,glob,sys;f=sorted(glob.glob('$ROOT/contracts/broadcast/Deploy.s.sol/80002/run-latest.json'));d=json.load(open(f[0]));print(min(int(r['blockNumber'],16) for r in d['receipts']))" 2>/dev/null || echo 0)
cat > "$ROOT/amoy/deployment.json" <<JSON
{
  "chainId": 80002,
  "admin": "$ADMIN",
  "acf": "$(cast call "$(pick 'TradingEngine')" 'acf()(address)' --rpc-url "$RPC_URL")",
  "acfPriceSource": "$(pick 'MockAcfPrice')",
  "treasury": "$(pick 'Treasury ')",
  "tradingEngine": "$(pick 'TradingEngine')",
  "deployBlock": $BLOCK,
  "quoteKeys": "$QUOTES",
  "liquidators": "$LIQS",
  "priceSigners": "$PRICE_SIGNERS"
}
JSON
echo; echo "✔ deployed. Addresses: amoy/deployment.json  ·  full log: amoy/deploy.log"
echo "  Explorer: https://amoy.polygonscan.com/address/$(pick 'TradingEngine')"
