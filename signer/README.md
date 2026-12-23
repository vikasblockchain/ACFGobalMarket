# ACF price signer

A small, independent service that fetches market prices **itself** and signs only what it saw.
`TradingEngine` accepts a trade only when it carries signed prices from a **majority** of the
registered signers (2 of 3), each under 60 seconds old and within 0.25% of each other. The
trade executes at their median.

The backend collects these reports and puts them in each quote; the user's wallet sends them to the contract. It cannot make a price up,
change one (that breaks the signature), or trade on one signer's word.

## What this protects against

| Attacker controls | Can they set a fake price? |
|---|---|
| The backend server, its database and the quote key | **No.** They have no signer key. Every trade reverts. |
| One signer | **No.** Its price is outvoted by the other two, or the trade reverts because they disagree. |
| Two signers | Yes. That's why each signer must be run by different people on different infrastructure. |
| The admin key | Yes, by replacing the signer set. Guard the admin wallet (a hardware wallet; a multisig later). |

The contract also enforces the user's own slippage limit (max entry price / min payout) and the
quote deadline. There is no price-jump guard, open-interest cap or payout cap (owner's decision).

## Interface

There is **no endpoint that accepts a price**.

```
GET /health              {"ok":true}
GET /v1/info             signer address, chain, engine, assets
GET /v1/price/XAU        {"asset","assetId","usdPrice","observedAt","tickAt","source","signer","signature"}
```

It refuses to sign (HTTP 503) when the market is closed, when the market quote is older than
`MAX_TICK_AGE_SEC`, or when it can't reach its data feed.

## Production setup (3 signers)

Each signer needs **everything of its own**:

1. **Its own machine**, at a different provider or account from the backend and from each other
   (for example: AWS, Hetzner, DigitalOcean), and administered by a **different person**.
2. **Its own signing key**, generated on that machine and never copied anywhere else:
   `cast wallet new`. Better: keep it in that provider's KMS or HSM.
3. **Twelve Data access.** The Venture plan gives **one key** with **3 live connections**, shared by
   the backend and the signers: backend + signer 1 + signer 2 stream (`TWELVEDATA_WS_ENABLED=true`),
   signer 3 fetches on demand (`TWELVEDATA_WS_ENABLED=false`). Cap each process's REST use
   (`TWELVEDATA_CREDITS_PER_MIN`, e.g. backend 250, signers 30 / 30 / 250 = 560 of 610) so one
   cannot starve the others. A 4th connection with this key (a dev machine, a test script) silently
   disconnects one of them: development and staging need a different key. The key only reads
   prices; it cannot sign, so sharing it does not let anyone fake a price, but one suspended or
   revoked account stops all signers at once. A second data provider for one signer removes that.
4. Only the backend's IP allowed to reach the port (firewall), served over HTTPS (Caddy/nginx in front).

Then the admin registers the signer addresses once:

```
TradingEngine.setPriceSigners([signerA, signerB, signerC], 2)
```

Rotate or remove a signer with the same call. Old reports from a removed signer stop working immediately.

### Environment

| Variable | Default | |
|---|---|---|
| `SIGNER_PRIVATE_KEY` | required | this signer's key, nowhere else |
| `CHAIN_ID` | required | 137 Polygon, 80002 Amoy, 31337 local |
| `TRADING_ENGINE_ADDRESS` | required | signatures are bound to this contract and chain |
| `TWELVEDATA_API_KEY` | required | this signer's own key |
| `TWELVEDATA_WS_ENABLED` | `false` | `true` on a paid plan: stream prices, REST only as fallback |
| `TWELVEDATA_CREDITS_PER_MIN` | `8` | REST budget of this key |
| `ASSETS` | all 22 | comma-separated codes |
| `FRESH_SEC` | `15` | re-fetch a quote older than this |
| `MAX_TICK_AGE_SEC` | `180` | refuse to sign older market quotes |
| `PORT` / `HOST` | `4001` / `127.0.0.1` | set `HOST=0.0.0.0` behind a firewall |

Run: `npm ci && npm start` (Node 24+, no build step). Tests: `npm test`.

## Local development

`./scripts/dev-up.sh` starts three signers on ports 4001–4003 using anvil accounts #5–#7.
On the free Twelve Data plan they share the backend's key over REST, which has only 8
credits a minute. Locally that allows about **one trade a minute**. If the signers run out of
credits, trades are refused ("price signers agree: 1 of 3"). That's the safety check
working, not a bug. With a paid key per signer the limit goes away.
