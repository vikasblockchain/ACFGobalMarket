#!/usr/bin/env bash
# LOCAL SIMULATION: make the 3 signers sign a price shifted from the market, to test liquidations.
#   ./scripts/sim-shock.sh BTC -12     BTC signed 12% below the market (all 3 signers)
#   ./scripts/sim-shock.sh BTC 1 signer-3   only signer-3 signs BTC 1% higher (signers disagree)
#   ./scripts/sim-shock.sh BTC 0       back to the market price for BTC
#   ./scripts/sim-shock.sh clear       no shocks at all
#   ./scripts/sim-shock.sh             show the current shocks
# The signers refuse this file on any chain but the local one (31337).
F="$(cd "$(dirname "$0")/.." && pwd)/simulation/price-shock.json"
[ -f "$F" ] || echo '{}' > "$F"
case "${1:-}" in
  "") cat "$F"; echo ;;
  clear) echo '{}' > "$F"; echo "no price shocks" ;;
  *)
    [[ "$1" =~ ^[A-Za-z]{2,10}$ && "${2:-}" =~ ^-?[0-9]+(\.[0-9]+)?$ && "${3:-signer-1}" =~ ^signer-[123]$ ]] || { echo "usage: sim-shock.sh ASSET PERCENT [signer-N] | clear"; exit 1; }
    python3 -c "import sys; p=float(sys.argv[1]); sys.exit(0 if -100 < p < 1000 else 1)" "$2" || { echo "PERCENT must be above -100 and below 1000"; exit 1; }
    python3 - "$F" "$(tr a-z A-Z <<< "$1")${3:+@$3}" "$2" <<'PY'
import json, sys
f, code, pct = sys.argv[1], sys.argv[2], float(sys.argv[3])
d = json.load(open(f))
if pct == 0:  # "BTC 0" clears BTC everywhere, including per-signer entries; "BTC@signer-3 0" only that one
    for k in list(d):
        if k == code or ('@' not in code and k.startswith(code + '@')): d.pop(k)
else: d[code] = pct
tmp = f + '.tmp'; json.dump(d, open(tmp, 'w'), indent=1); __import__('os').replace(tmp, f)  # atomic: signers never read half a file
print(d)
PY
    ;;
esac
