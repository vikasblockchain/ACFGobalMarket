# ACF Trading Backend (NestJS)

Relayer backend for the ACF trading contracts. See [../ARCHITECTURE.md](../ARCHITECTURE.md) for the design.

## Run locally (anvil)

```bash
# 1. chain + contracts
anvil --block-time 1                                   # terminal 1
cd ../contracts && ADMIN=<anvil #0> EXECUTOR=<anvil #1> FEE_RECIPIENT=<anvil #3> \
  forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key <anvil #0 key>
# fund the treasury (MockACF has a public mint)
cast send <ACF> "mint(address,uint256)" <you> 1000000ether --private-key <key>
cast send <ACF> "approve(address,uint256)" <TREASURY> 1000000ether --private-key <key>
cast send <TREASURY> "fund(uint256)" 1000000ether --private-key <key>

# 2. backend
cp .env.example .env            # fill DATABASE_URL, addresses, EXECUTOR_PRIVATE_KEY, TWELVEDATA_API_KEY
npm install && npx prisma migrate dev
npm run build && node dist/main.js

# 3. end-to-end buy + sell as a user wallet
TRADER_KEY=<anvil #2 key> node scripts/demo-trade.ts
```

## Scripts
| | |
|---|---|
| `npm run sync-abi` | copy ABIs from `../contracts/out` after `forge build` |
| `npm test` | unit tests (contract-maths parity, credit limiter) |
| `npx prisma migrate dev` | apply DB migrations |

## Twelve Data free plan
8 credits/min and 800/day. 1 symbol = 1 credit. XAG/USD needs a paid plan.
The backend keeps 3 credits/min for trade execution and polls slowly in the background (`PRICE_POLL_INTERVAL_SEC=300`).
On the paid plan, lower the poll interval or switch the price module to the WebSocket feed.

## Developer explorer (local only)
With `DEV_EXPLORER=true` (set automatically by `scripts/dev-up.sh`), the backend exposes:
- `GET /dev/flow` and socket.io namespace `/flow`: every step an order takes (API → DB → executor → price → chain → indexer → DB)
- `GET /dev/tables`, `GET /dev/tables/:name`: read-only view of `orders`, `trades`, `chain_events`, `price_ticks`, `indexer_state`

The frontend shows these as the **⚡ Data flow** and **🗄 Database** tabs. Never enable this in production: it returns 404 when `NODE_ENV=production`.

To query Postgres directly: `psql postgresql://$USER@localhost:5432/acf_trading`, or `npx prisma studio` for a GUI at http://localhost:5555.
