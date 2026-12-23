# ACF liquidation bot

Closes leveraged trades that reach their liquidation price (a 95% loss), so the platform never owes
more than a trader staked. It needs **no backend and no database**: it reads open trades straight
from the chain and gets signed prices from the price signers.

## How it works

1. Reads every trade from the chain (`TradingEngine.getTrades`) and keeps the open leveraged ones.
   New trades are picked up every `POLL_MS`; every watched trade is re-read every `RESCAN_MS`.
2. Every `POLL_MS`, asks the first `PRIMARY_SIGNERS` signers (the streaming ones: no provider credits)
   for signed prices of the assets it watches, one batched request per signer.
3. When an asset's price (the same median the contract computes) is at or below a trade's
   liquidation price, it asks **all** signers for fresh prices (under `FRESH_SEC` seconds old), checks
   each signature and the 0.25% agreement rule itself, dry-runs `liquidate` (no gas if the other bot
   was faster or the price moved back), then sends it and pays the POL gas.

The contract checks everything again: only the 2 registered bots and the admin may call
`liquidate`, the prices must come from 2 of the 3 registered signers and be at most 15 s old, and a
trade is closed only if the price really is at or below its level. A stolen bot key can't close a
healthy trade.

`GET /health` shows: registered or not, POL balance, trades watched, prices and headroom per asset,
liquidations done, recent transactions and the last error.

## Environment

| Variable | Default | |
|---|---|---|
| `BOT_PRIVATE_KEY` | required | this bot's own key; it pays gas, so keep a little POL on it |
| `RPC_URL` | required | |
| `CHAIN_ID` | required | 137 Polygon, 80002 Amoy, 31337 local |
| `TRADING_ENGINE_ADDRESS` | required | |
| `PRICE_SIGNER_URLS` | required | streaming signers first |
| `PRIMARY_SIGNERS` | 2 | signers used for the routine price check |
| `POLL_MS` | 3000 | |
| `RESCAN_MS` | 30000 | |
| `MAX_BATCH` | 50 | trades per transaction |
| `FRESH_SEC` | 5 | freshness asked of signers before sending |
| `MIN_POL` | 1 | warn below this balance |
| `PORT`, `HOST` | 4010, 127.0.0.1 | status page |

Register the bot once (admin): `TradingEngine.setLiquidator(0, botAddress)` (slot 1 for the second bot).
