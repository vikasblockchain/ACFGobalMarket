#!/usr/bin/env bash
# Prints the public address of each simulation folder's key (never the key itself).
#   ./scripts/sim-addresses.sh            -> "signer-1 0xabc…" lines; exits 1 if any key is missing
#   ./scripts/sim-addresses.sh signers    -> the 3 signer addresses, comma separated
#   ./scripts/sim-addresses.sh bot        -> the bot address
# The key is read by node from the folder's .env (never put on a command line, where `ps` could see it).
SIM="$(cd "$(dirname "$0")/.." && pwd)/simulation"
addr_of() { # folder -> address, or nothing (exit 1) when the key is missing or malformed
  [ -f "$SIM/$1/.env" ] && [ -d "$SIM/$1/app/node_modules/viem" ] || return 1
  (cd "$SIM/$1" && node --env-file=.env -e '
    const k = process.env.SIGNER_PRIVATE_KEY || process.env.BOT_PRIVATE_KEY || "";
    if (!/^0x[0-9a-fA-F]{64}$/.test(k)) process.exit(1);
    const { privateKeyToAccount } = require(require.resolve("viem/accounts", { paths: ["./app"] }));
    console.log(privateKeyToAccount(k).address);' 2>/dev/null)
}
case "${1:-}" in
  signers) out=""; for n in 1 2 3; do a=$(addr_of signer-$n) || exit 1; out="$out${out:+,}$a"; done; echo "$out" ;;
  bot) addr_of liquidation-bot || exit 1 ;;
  *)
    ok=0
    for f in signer-1 signer-2 signer-3 liquidation-bot; do
      a=$(addr_of $f) && echo "$f $a" || { echo "$f (no key yet: edit simulation/$f/.env)"; ok=1; }
    done
    exit $ok ;;
esac
