# ACF Trading Platform: Architecture (MVP)

Users connect a wallet, spend ACF to buy an asset (XAU, XAG, EUR, ...) at the live price, and sell it later. Profit is paid from the Treasury contract and losses stay in it. Users trade against the house, so there is no order book.

**Decisions**

| Topic | Decision |
|---|---|
| Chain | Polygon PoS (testing on Amoy) |
| Asset prices | Twelve Data, fetched off-chain by the backend. There is no on-chain oracle contract. |
| Execution | **User sends, backend quotes.** The backend checks the order and signs a short-lived quote (≈20 s) with prices from the price signers. The user's own wallet sends `open`/`close` to the contract. |
| Gas | **The user pays the POL gas** directly from their wallet. The backend sends no transactions and holds no POL. There is no ACF execution fee and no fee wallet. |
| ACF/USD | Read live on every trade from the ACF price contract (`acfPriceSource`: address + no-argument function + decimals), within admin-set sanity bounds |
| Direction | Long only. Leverage: 1× always; 5× for stakes below 1,000 ACF; 10× from 1,000 ACF (all adjustable). Liquidation at a 95% loss. |
| Backend | NestJS + Postgres (Redis only when scaling to several instances) |

---

## 1. Trust model: who can do what

| Actor | Can | Cannot |
|---|---|---|
| **User** | Send `open`/`close` with a backend quote made for their address (pays POL gas); cancel an unused quote (`cancelNonce`) | Trade without a valid backend quote (e.g. from the explorer); use someone else's quote; choose the price |
| **Price signers (3, independent)** | Each signs the price it fetched itself (`signer/`) | Execute anything; one signer alone cannot move the price |
| **Backend quote keys** (exactly two, set in the constructor, e.g. AWS KMS + GCP KMS; either may sign) | Sign quotes: trader, asset/trade, size, price, nonce, deadline | Choose the price (it must equal the signed reports' median); trade for a user (only the quoted trader can send); move treasury funds; hold user funds. It sends no transactions. |
| **Admin** (one wallet for now, owner's decision; keep it on a hardware wallet. A Safe multisig can be granted the role later without redeploying) | Params, listing/delisting assets, ACF price source and bounds, blacklist, quote keys, price-signer set, treasury fund and withdraw (any amount), refunds (`adminRefund`: only the admin can refund, at the buy price), unpause | |
| **Guardian** | `pause()` | Unpause |

**The backend is not trusted for the price.** Every trade must carry signed price reports from a
majority of the registered price signers (2 of 3). Each report must be under 60s old, all must agree within
0.25%, and the contract executes at their median (`verifyPrices`). The backend's quote must name exactly that median. Each signer runs on separate infrastructure
with its own key and its own Twelve Data key (see `signer/README.md`). Taking over the backend server,
its database or the quote key is therefore not enough to fake a price; an attacker would need two signers.

**Why a quote at all, if the reports are signed?** Reports stay valid on-chain for 60 s. Without the quote, a
user could keep a cheap set of reports, wait to see the market move, and trade at the old price against
the Treasury. The quote expires in ≈20 s (`QUOTE_TTL_SEC`), is single-use (nonce) and only usable by the quoted
wallet. It also keeps the backend's checks (blacklist, limits, treasury balance) in front of every trade.
Further bounds:
- no price-jump guard (removed by the owner's decision: real assets can move more than 5%)
- the per-asset on/off switch (`setAssetTradable`). By the owner's decision there is **no** minimum or maximum trade size, no open-interest limit and no payout cap.
- pause, and replacing a quote key (`setQuoteSigner(slot, newKey)`) or a signer (`setPriceSigners`)

**No single cloud can stop trading:** deploy with two quote keys (`QUOTE_SIGNERS=0xAWS…,0xGCP…`), each used by
its own backend in a different cloud. A quote signed by either is accepted, so losing one cloud needs no admin
action. If a key or a cloud account is lost or leaked, the admin replaces that slot with
`setQuoteSigner(0 or 1, newKey)`, with no redeploy; the other key keeps trading meanwhile. Both slots must
hold different, non-zero keys. The keys are stored `private` with no list getter (only `isQuoteSigner(addr)`),
but contract storage is always readable on-chain: security relies on the private keys, not on hiding addresses.
Every change emits `QuoteSignerUpdated` so monitoring can alert on it.

Production key: AWS KMS or GCP KMS (secp256k1), never a plaintext key.

---

## 2. System diagram

```
┌──────────────────────── Frontend (Next.js + wagmi/viem + RainbowKit) ───────────────────────┐
│ connect wallet · live chart · Buy / Sell · portfolio & history                              │
│ one-time on-chain tx: ACF.approve(TradingEngine)                                            │
└──────┬─────────────────────────────────────────────┬──────────────────────┬─────────────────┘
       │ 1. POST /orders/open {trader, assetId, acfIn} │ REST / WebSocket     │ 3. user's wallet sends
       │    ← signed quote + signed price reports      │ (prices, history)    │    open()/close(), pays POL
       ▼                                             ▼                      │
┌──────────────────────────────── Backend (NestJS) ───────────────────────────────────────────┐
│ PriceModule     Twelve Data → in-memory latest tick per asset → socket.io to UI             │
│ OrdersModule    2. check order (blacklist, POL, balance, allowance, limits, treasury) →     │
│                 collect signed prices (2 of 3) → sign quote (quote key, KMS in prod) →      │
│                 orders row PENDING; unused quotes → EXPIRED                                 │
│ IndexerModule   contract events → Postgres (source of truth for history)                    │
│ TradesModule    /trades, /portfolio (unrealized PnL), /orders/:id status                    │
│ StatsModule     /config, /stats: exposure, treasury health, quotes waiting                  │
│ MonitorModule   (todo) alerts: treasury coverage, feed gaps → pause                         │
└─────────────────────────────────────────────────────────────────────┬─────────────│─────────┘
                                                                      │ Postgres    │
       ┌──────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────────── Polygon ─────────────────────────────────────────────────────┐
│  TradingEngine  · caller == quoted trader, quote signed by one of the 2 quote keys, nonce,  │
│                   deadline; price reports (2 of 3) and quoted price == their median          │
│                 · asset listed, leverage rule, ACF/USD conversion, fees, slippage            │
│                 · pulls stake → Treasury (fees stay in the Treasury)                        │
│  Treasury       · holds ACF; only admin funds/withdraws; pays sells when the engine asks    │
│  ACF (ERC20)                                                                                 │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Quotes (EIP-712, signed by the backend's quote key)

```
domain = { name: "ACF Trading", version: "1", chainId: 137 (Amoy 80002), verifyingContract: TradingEngine }

OpenQuote(address trader, bytes32 assetId, uint256 acfIn, uint256 usdPrice, uint256 nonce, uint256 deadline)
CloseQuote(address trader, uint256 tradeId, uint256 usdPrice, uint256 nonce, uint256 deadline)
```

- `assetId = the code as text ("XAU" → 0x584155…00)`. All prices are 18-decimal fixed point.
- `usdPrice` must equal the median of the price reports sent with it.
- `nonce` is a random 256-bit number from the backend, so every quote can be used once. The user can call `cancelNonce(n)` to kill an unused quote.
- `deadline` = now + `QUOTE_TTL_SEC` (20 s), or earlier if the oldest price report would expire on-chain first.
- The user adds their own slippage guard when sending: `maxEntryPrice` (asset price **in ACF**, quote + 0.5%) or `minPayout` (previewed payout − 0.5%). The USD price is fixed by the quote, so this only covers ACF/USD moving in between.
- Users trade as `msg.sender`, so smart-contract wallets (Safe, smart accounts) work without ERC-1271.

---

## 4. Position maths (measured in USD, paid in ACF)

ACF/USD moves never change a trader's USD result: profit, loss and liquidation follow the asset's USD price only.

```
OPEN   user pays     acfIn ACF   (+ POL gas, paid by the wallet)
       openFee     = acfIn × openFeeBps / 10_000                 (ACF, stays in the Treasury)
       margin      = acfIn − openFee                              (ACF)
       marginUsd   = margin × ACF/USD now                         (the trade is in USD from here)
       units       = marginUsd × leverage / entryUsd
       liqUsd      = entryUsd × (leverage×10⁴ − liquidationLossBps) / (leverage×10⁴)   (0 for 1×)

CLOSE  valueUsd    = units × exitUsd
       equityUsd   = max(0, valueUsd − marginUsd × (leverage − 1))   (a loss never exceeds the stake)
       gross ACF   = equityUsd ÷ ACF/USD now                       (converted at the moment of selling)
       payout      = gross − gross × closeFeeBps / 10_000          → user, from the Treasury (no cap)

LIQUIDATE  leverage > 1 and asset/USD ≤ liqUsd → payout 0, the whole stake stays in the Treasury
           (ACF/USD plays no part, so liquidations keep working even if the ACF price contract fails)
REFUND     the margin in ACF (stake minus open fee), no profit or loss
```

Examples (gold $4,000, 0.1% fees):
- 1×, 1,000 ACF at ACF $1, gold → $4,400: payout 1,097.80 ACF.
- 10×, 2,000 ACF at ACF $1 (margin $1,998): gold +5% and ACF → $1.25 → equity $2,997 → 2,395.20 ACF
  (worth $2,994, i.e. +49.7% after fees). Gold flat and ACF +20% → no loss, no liquidation.
- 10×: liquidated when gold falls 9.5% in USD ($3,620), whatever ACF does. 5×: at −19%.

---

## 5. Smart contracts (`contracts/`, Foundry)

| Contract | Responsibility |
|---|---|
| `TradingEngine` | Quote checks, `open`/`close`, leverage, `liquidate`, trades storage, asset listing, fees, ACF/USD, pause, admin refunds, getters |
| `Treasury` | Holds ACF; `fund`/`withdraw` admin only (any amount); `pay` callable only by the engine, reverts `InsufficientTreasuryBalance` if short |
| `MockACF` | Testnet-only token. The deploy script refuses to deploy it on chain 137. |

### Functions
```solidity
// trader (msg.sender must be q.trader; pays POL gas)
open(OpenQuote q, bytes quoteSig, SignedPrice[] prices, uint256 maxEntryPrice) → tradeId
close(CloseQuote q, bytes quoteSig, SignedPrice[] prices, uint256 minPayout) → payout
// OpenQuote now also carries `leverage` (1, or what the LeverageParams allow for the stake)

// liquidators (2 registered bots, replaceable with setLiquidator) or the admin
liquidate(assetId, tradeIds[], SignedPrice[] prices) → count   // skips trades that don't qualify; no quote needed
verifyPrices(assetId, SignedPrice[]) → median usdPrice · setPriceSigners(addrs, threshold) · setOracleParams(maxAge, spreadBps)
PriceReport(bytes32 assetId, uint256 usdPrice, uint256 observedAt)   ← EIP-712, signed by each price signer

// trader, other
cancelNonce(uint256 nonce)
setBlacklisted(address[] accounts, bool)  // admin: blacklisted wallets can't buy, sell or refund until removed

// views
getTrade(id) · getUserTradeCount(user) · getUserTradeIds(user, offset, limit) · getUserTrades(user, offset, limit)
previewClose(id, usdPrice) → (payout, closeFee, pnl) · toAcfPrice(usdPrice)
hashOpenQuote(q) · hashCloseQuote(q) · nonceUsed(user, nonce) · openInterest(asset) · params() · acfUsdPrice()

event TradeOpened(id, owner, assetId, acfIn, leverage, units, entryPrice, usdPrice, fee, liquidationPrice, nonce)
event TradeLiquidated(id, owner, assetId, exitPrice, usdPrice)
event TradeClosed(id, owner, assetId, exitPrice, usdPrice, payout, pnl, fee, nonce)
event TradeRefunded(id, owner, amount) · event NonceCancelled(trader, nonce)
```

### Security testing (Dec 2026)
- **Slither** (static analysis, 102 detectors): no real issue. The remaining 10 results are intentional
  (ignored set-add/remove return values, timestamp-based deadlines, the checked staticcall to the ACF
  price contract, `this.acfUsdPrice()` in `getConfig` so the dashboard loads if that contract fails).
- **Echidna** (property fuzzing, `test/echidna/`): 18 properties held over 300,000 random calls: ACF
  conservation, engine holds nothing, open interest and stats match reality, no payout to liquidated trades,
  nothing liquidated above its level, and 8 attacks never succeed (forged quote, quote/price mismatch,
  fake or single or duplicate signer, quote replay, liquidation without the role, stale liquidation prices),
  plus admin-only functions refuse non-admins.
- **Mythril** (symbolic execution of the deployed bytecode): see the latest run in the security report.
- **Independent manual review:** no exploitable bug in the code; fixed: refunds only while paused, on-chain
  cap on quote deadlines, future-dated reports bounded by the report age, safe pagination. Open (owner's decision): the ACF spot price and ACF-driven liquidations.
- Refunds are admin-only (`adminRefund`, at the buy price): traders cannot refund themselves, so nobody can refund losing trades while keeping winning ones.
- **Admin refund button:** `adminRefund([tradeIds])` closes the given open trades at their buy price (each
  owner gets stake minus the open fee) from the Treasury, paused or not; skips closed trades and blacklisted
  owners; fails as a whole if the Treasury is short.
- **New ACF token:** `setAcfTokenAndTreasury(newToken, newTreasury)` switches token and Treasury together;
  open trades are then paid in the new token 1:1 (refund them first for any other ratio).

### Errors
Every failure has its own named error carrying the values that explain it (e.g.
`HoldTimeNotElapsed(tradeId, availableAt)`, `FeeTooHigh(600, 500)`). [docs/ERRORS.md](docs/ERRORS.md) lists
each one with its 4-byte code, what it means and what to tell the user. The backend and app translate them
into plain messages.

### Reading data (no extra contract)
Everything the admin panel and the bot read comes from the TradingEngine itself; there is no separate
read-only contract to manage (owner's decision). The engine is 23.0 KB of the 24 KB limit.
| Engine function | Returns |
|---|---|
| `getConfig()` | every setting, the live ACF/USD (0 if the price contract fails), quote keys, liquidators, price signers, counts and the platform totals (`stats`) in one call |
| `getTrades(fromId, count)` | trades by id range (trade `i` has id `fromId + i`): admin panel and liquidation bot |
| `getUserTrades(user, offset, limit)` | one wallet's trade ids and trades |
| `getTrade(id)`, `getUserTradeIds`, `getAssets`, `getBlacklist`, `getPriceSigners` | single items and lists |
| `computePayout`, `liquidationPriceFor`, `toAcfPrice`, `acfUsdPrice` | the maths: previews and a position's live value are computed off-chain (backend, app) with these, so they always match what the engine pays |

### Admin dashboard: what to read
| Need | TradingEngine | Treasury |
|---|---|---|
| All settings in one call | `getConfig()` (version, ACF, Treasury, paused, fees, leverage, oracle, ACF price source/bounds/live price, quote keys, liquidators, price signers, counts, stats) | |
| Totals | `stats()`: open trades, opened / closed / liquidated / refunded, volume, fees, paid out, stakes kept by liquidation | `balance()`, `totalFunded`, `totalStakesReceived`, `totalWithdrawn`, `totalPaid` (always: balance = funded + stakes − paid − withdrawn) |
| Assets | `getAssets()`: ids, listed or not, open interest | |
| Blacklist | `getBlacklist(offset, limit)`, `blacklistCount()`, `isBlacklisted(addr)` | |
| Trades | `getTrade(id)`, `getUserTradeIds(user, offset, limit)`, `getTrades`, `getUserTrades` (position value: off-chain with `computePayout`) | |
| Roles | `getRoleMembers(role)`, `getRoleMemberCount(role)` (admin `0x00…`, `GUARDIAN_ROLE`) | same, plus `ENGINE_ROLE` |
| Keys and bots | `quoteSigners()`, `liquidators()`, `getPriceSigners()` | |

Every change emits an event, for history and alerts: `TradeOpened`, `TradeClosed`, `TradeLiquidated`
(with the bot that did it), `TradeRefunded`, `NonceCancelled`, `ParamsSet`, `LeverageParamsSet`,
`OracleParamsSet`, `AssetTradableSet`, `AcfPriceSourceSet`, `AcfPriceBoundsSet`, `BlacklistUpdated`,
`TreasuryChanged`, `QuoteSignerUpdated` / `LiquidatorUpdated` (old and new address indexed, so alerts can
filter on one key), `PriceSignersSet` plus one `PriceSignerUpdated(signer, added/removed)` per signer,
`Paused` / `Unpaused`, `RoleGranted` / `RoleRevoked`; Treasury: in `Funded` (admin) and
`StakeReceived(tradeId, trader, asset, amount)` (every buy), out `Paid(tradeId, trader, asset, amount, kind)`
(kind 1 sell, 2 user refund, 3 admin refund) and `Withdrawn` (admin).

**Asset ids are the asset code as text**, right-padded to 32 bytes: `"XAU"` = `0x584155…00`, so explorers
and the dashboard show the name directly. Backend, signers and app must build ids the same way
(viem: `stringToHex("XAU", { size: 32 })`), not with keccak256.
The constructor emits `EngineDeployed(acf, treasury, version)` and the initial values too, so the full
history starts at block one.

### Default parameters (admin-adjustable within hard bounds)
| Param | Default | Hard bound |
|---|---|---|
| openFeeBps / closeFeeBps | 10 / 10 (0.1%) | ≤ 500 |
| minHoldTime | 60 s | ≤ 1 day |
| asset listed (`isTradable`) | 73 codes at deployment: 21 original (metals, WTI, majors, USD pairs) + 15 FX crosses, 16 more USD pairs, 4 "goes down" pairs (USD/EUR, USD/GBP, USD/AUD, USD/NZD), gold in EUR/GBP/JPY, the gold/silver ratio and 13 crypto (BTC, ETH, XRP, BNB, TRX, DOGE, LTC, LINK, DOT, NEAR, XLM, AVAX, UNI). Held back: slow feeds (Brent, SOL, SUI, APT, PEPE, SHIB, ADA, ATOM, ARB), stocks/ETFs (exchange licence + legal), indices (not on the plan), devaluing currencies (ARS, NGN, EGP, PKR), pegs, RUB. Copper left out for now: its Twelve Data price is ~5 min old; Twelve Data symbol must be `HG1:Forex` when added); `setAssetTradable(ids, false)` delists (closes still allowed) | |
| trade size, open interest, payout | **no limits** (owner's decision); a trade too small to buy any units is refused | |
| leverage (`setLeverageParams`) | 1× always; 5× below 1,000 ACF; 10× from 1,000 ACF | each ≤ 100× |
| liquidationLossBps | 9500 (95% loss) | 1–9999 |
| oracle maxReportAge / maxSpreadBps | 60 s / 25 (0.25%) (a report may be dated ahead by at most its age limit: no clock setting) | 5–600 s / ≤ 500 |
| maxLiquidationReportAge (`setLiquidationReportAge`) | 15 s: liquidations need fresh prices, so a brief dip can't be used once it's over | 5–60 s |
| ACF/USD source and bounds | Polygon: `priceE18()` on 0x5bE7…bD03, 18 dec; $0.01–$1,000 | |
| quote keys, liquidator bots | 2 each, set at deployment | replace one slot at a time |

Every number above is changed by an admin function, without redeploying. The hard bounds are constants
(they stop a mistyped or misused admin call, e.g. a 100% fee); changing them needs a new deployment.

### Tests: 203 passing (`forge test`; 3 of them run on a Polygon mainnet copy with the real ACF token and price: `FORK_RPC=… forge test --match-contract ForkTest`)
- Only through the backend: an explorer call with a self-signed quote, someone else's quote, an edited quote, a quoted price that isn't the reports' median, a revoked quote key, replay, a cancelled nonce, another chain, an expired quote.
- Every other revert path: slippage on both sides, dust trades, delisted assets, treasury balance (sell reverts while short, works after top-up), pause, hold time, not the owner, double close, blacklist, ACF price source failures.
- Price signers: missing/single/self-signed/edited/duplicate/unsorted/other-asset/other-deployment/stale/future reports, disagreeing signers, cherry-picked old reports.
- Leverage: the 1×/5×/10× rule, 5× and 10× profit and loss, losses capped at the stake, liquidation price and liquidation (only the 2 bots or admin, genuine signed prices, batches skip non-qualifying trades, blocked while paused), bot replacement, adjustable tiers.
- Fee and PnL maths, no payout cap, any trade size, open interest tracked without limit, admin refunds, smart-contract wallets, pagination, roles, treasury withdraw.
- A fuzz test of open/close at random prices, which checks that total ACF is conserved.
- Invariant tests (≈16k random calls, including ACF price changes) checking that ACF is conserved (traders + treasury), that open interest equals Σ open stakes, and that neither the engine nor the quote key ever holds funds.

---

## 6. Backend (NestJS), built in `backend/`

Postgres is the only dependency. Redis is not needed for a single backend instance: the price cache is held in memory, and quotes are rows in the `orders` table. The backend sends no transactions, so there is no queue, nonce manager or gas wallet.

```
backend/src/
  config/      zod-validated env
  chain/       viem clients, generated ABIs (npm run sync-abi), cached contract reads, EIP-712 types
  price/       Twelve Data WebSocket stream: ONE connection for all symbols (heartbeat 10s, auto-reconnect
               with backoff, silence watchdog). Every tick goes to the in-memory cache and is pushed to users over
               socket.io namespace /prices, event `price`. Stored at most once per 10s per asset.
               REST /quote fallback: only for symbols the stream doesn't cover (plan limits / stream down),
               only while a browser is connected; credit limiter keeps 3/min and 150/day for trade execution.
               Trades use the streamed price when it's < EXEC_PRICE_MAX_AGE_SEC old (no REST call).
  RULE (owner's requirement): nothing is written to the database when a quote is handed out. A quote the
               user rejects or never sends leaves no trace. Trades, sells, liquidations and refunds are
               written ONLY by the indexer, from contract events in blocks that Polygon has finalised.
  orders/      quotes: checks blacklist, pause, POL for gas, asset listed, balance + allowance, hold time,
               treasury can pay (sell); collects signed reports from PRICE_SIGNER_URLS, verifies them like the
               contract, drops outliers, needs the on-chain threshold (signers refuse closed markets and stale
               quotes); signs the quote; sweeps unused quotes to EXPIRED
  indexer/     getContractEvents in ≤2000-block ranges behind INDEXER_CONFIRMATIONS;
               events + trades + cursor in one DB transaction; idempotent; marks orders EXECUTED/CANCELLED
  trades/      trade history and portfolio (unrealized PnL at the cached price, same maths as the contract)
  stats/       /config (for the frontend), /stats (ops), /health
```

### API
| Method | Path | Purpose |
|---|---|---|
| GET | `/config` | chainId, contract addresses, assets, params, ACF/USD |
| GET | `/prices`, `/prices/:asset` | latest cached price in USD and ACF, plus remaining API credits |
| GET | `/prices/:asset/candles?interval=1min\|5min\|15min\|1h\|4h\|1day` | OHLC history from Twelve Data `/time_series` (500 per fetch, 1 credit), cached in the `candles` table; re-fetched at most once per 1–60 min depending on the interval. The chart adds live ticks on top. |
| POST | `/orders/open` | `{trader, assetId, acfIn}` → 201 `{order, tx: {to, functionName, quote, quoteSignature, prices}, preview, expiresAt}` (20/min/IP) |
| POST | `/orders/close` | `{trader, tradeId}` → 201, same shape; refused if the Treasury can't pay |
| GET | `/orders/:id`, `/orders?wallet=` | quote status: PENDING (waiting for the wallet) → EXECUTED / EXPIRED / CANCELLED |
| GET | `/trades?wallet=&status=&asset=&limit=&offset=`, `/trades/:id` | indexed trades |
| GET | `/portfolio/:wallet` | open positions with live value + realized/unrealized PnL |
| GET | `/stats` | treasury balance, quote key, exposure, quotes waiting, credits, indexer block |
| WS | `/prices` (socket.io) | `price` event on every new tick |

**Measured on local anvil with 1 s blocks:** quote → wallet sends → mined → indexer marks EXECUTED in about 4 s. On Polygon add the time the user takes to confirm in their wallet.

**Not built yet:**
- the KMS signer for the quote key
- alerting/auto-pause in a monitor module
- sign-in, which isn't needed: a quote is only usable by the wallet it names

## 7. Postgres schema (initial)

```sql
assets (id text pk, asset_id_hex bytea unique, td_symbol text, enabled bool)

orders (                                   -- off-chain request lifecycle
  id uuid pk, wallet bytea, type text,     -- OPEN | CLOSE
  asset_id text, trade_id numeric, acf_in numeric(78,0), max_entry_price numeric(78,0),
  min_payout numeric(78,0), nonce numeric(78,0), deadline timestamptz, signature bytea,
  status text, fail_reason text, exec_price numeric(78,0), tx_hash bytea,
  created_at timestamptz, updated_at timestamptz,
  unique (wallet, nonce)
)

trades (                                   -- written only by the indexer from events
  chain_id int, trade_id numeric, wallet bytea, asset_id text, status text,  -- OPEN | CLOSED | REFUNDED
  acf_in numeric(78,0), units numeric(78,0), entry_price numeric(78,0), entry_usd numeric(78,0),
  max_payout numeric(78,0), open_fee numeric(78,0), exec_fee_open numeric(78,0),
  exit_price numeric(78,0), exit_usd numeric(78,0), payout numeric(78,0), pnl numeric(78,0),
  close_fee numeric(78,0), exec_fee_close numeric(78,0),
  open_tx bytea, open_block bigint, opened_at timestamptz,
  close_tx bytea, close_block bigint, closed_at timestamptz,
  primary key (chain_id, trade_id)
)
index trades(wallet, opened_at desc), trades(asset_id, status), orders(status, created_at)

chain_events (chain_id, tx_hash, log_index, block_number, event_name, payload jsonb, pk(chain_id, tx_hash, log_index))
indexer_state (chain_id pk, last_block)
price_ticks (asset_id, price, ts)
treasury_snapshots (ts pk, balance, reserved)
```

Store all token amounts as raw `numeric(78,0)`, never as floats.

---

## 8. Flows

**One-time setup:** the user connects a wallet holding a little POL and sends `ACF.approve(TradingEngine, amount)`.

**Buy**
1. The UI shows the live price in ACF and the units the user will get.
2. The UI calls `POST /orders/open`. The backend checks the order, collects signed prices and returns a quote valid ≈20 s.
3. The user's wallet sends `open(quote, quoteSig, prices, maxEntryPrice = entry × 1.005)` and pays the POL gas.
4. The contract emits `TradeOpened`, the indexer writes the trade and marks the order EXECUTED.

**Sell**
1. The UI calls `POST /orders/close`; the backend quotes the payout (and refuses if the Treasury can't pay it).
2. The user's wallet sends `close(quote, quoteSig, prices, minPayout = payout × 0.995)`.
3. The Treasury pays the user and the contract emits `TradeClosed`.

**Switching Treasury (e.g. anything suspicious with the current one):**
1. Deploy Treasury 2 for the same ACF; on it, grant `ENGINE_ROLE` to the TradingEngine and fund it.
2. Admin calls `engine.setTreasury(treasury2)`. It works at any time, takes effect immediately, and has no
   checks (owner's decision): pointing at a wrong address makes sells fail and sends new stakes there until
   the admin switches again.
3. Open positions are untouched (they live in the engine) and are paid from Treasury 2 when sold.
4. If Treasury 1 is still under your control, move what's left: `treasury1.withdraw(treasury2, amount)`.

**Snapshot of every user's open stake** (read straight from the chain, no backend or database needed):
`RPC_URL=… ENGINE=0x… node scripts/export-positions.ts positions.json` in `backend/` → each open trade
(owner, asset, stake, units, entry price, opened at) plus totals per wallet, consistent at one block.

**Backend or price signers down for a long time:** the admin pauses and refunds every open trade with `adminRefund` (the dashboard's "Refund all" button): each owner gets their stake back minus the open fee. Traders cannot refund themselves.

**Price alerts (browser only, no backend or database).** A user sets "rises to / falls to X" on any market, from the red **Set alert** button in the market bar or the chart's bell tool. Alerts are kept in the browser (IndexedDB) and checked against the live prices the app already streams, at most every 0.5 s. When one fires, the app shows a pop-up and a bell notification, plays the sound the user picked (normal, loud, or loud & long), and shows a system notification if the tab is in the background and the user allowed it. Repeating alerts re-arm after the price moves 0.2% back and at least a minute has passed. Leveraged open trades also warn at 75% of the way from the buy price to the auto-close price, and again only after recovering below 60%. Several tabs share one list: every check and every change is one IndexedDB transaction, so each alert fires once and a deleted alert can't come back (localStorage was not safe for this across tabs), and a BroadcastChannel tells the other tabs to refresh. Limits: alerts fire only while a tab is open, stay in that browser, and a browser keeps at most 200. The rules are in `frontend/src/lib/alertEngine.ts` (tested: `cd frontend && npm test`). Moving to backend checking later keeps the same alert format.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Quote key leak | Can't fake prices (must match 2-of-3 signed reports) or trade for others; worst case: free quotes for the attacker's own wallet, letting it skip backend checks or pick a favourable report within 60 s. KMS, revoke role, shorten `maxReportAge` |
| Bad API data (wrong symbol or decimals) | 2-of-3 signers must agree within 0.25%; backend sanity checks. No price-jump guard (removed). |
| Backend outage, so users can't sell | Monitoring, pause + `adminRefund` (Refund all) |
| Users without POL can't trade | The UI and API say so up front; keep onboarding instructions for getting POL |
| Quote held until the market moves | Quotes expire in ≈20 s; the remaining free option is ≤20 s, ×leverage |
| Weekend or stale prices | Backend refuses to execute when the market is closed or the tick is stale |
| ACF/USD change revalues every position | Price comes from the ACF price contract; a reading outside `[minAcfUsdPrice, maxAcfUsdPrice]` or a failing call stops trading instead of mispricing |
| **ACF price manipulation** (reduced: trades are in USD, so it only affects converting the trader's own equity, not the leveraged size; full fix = signed ACF price) | `priceE18()` is the **spot** price of a shallow ACF/AUSD pool (≈620k each side, Dec 2026) and is used directly. Anyone can move it inside one transaction, e.g. by sending ACF straight to the pool, and close or open a trade at that moment: a drop of X% raises every ACF payout by ≈X%, multiplied by leverage, with no payout cap. Profitable for large positions. The recommended fix (signed, time-averaged ACF price from the price signers plus a live cross-check) was declined; the only on-chain limit is the min/max bounds. Monitor large closes against pool movements. |
| Two compromised price signers | No jump guard any more: they could sign any price, for trades and liquidations. Mitigations: signers on separate infrastructure, pause, raising the threshold to 3 of 3 (`setPriceSigners`). |
| Treasury insolvency | **Not prevented on-chain (owner's choice):** nothing is locked at open, there is no payout cap, no trade-size or open-interest limit, and the admin may withdraw everything. One large winning trade can need more than the Treasury holds. If the balance is short, sells revert until the admin funds the Treasury. Monitor the balance against open exposure. |
| Regulatory | Paying PnL on FX and gold from a house treasury is economically a CFD. Get legal advice before launch. |

---

## 10. Repo layout & deploy

```
contracts/   Foundry: src/{TradingEngine,Treasury}.sol, test/, script/Deploy.s.sol   ← done
backend/     NestJS + Prisma + viem                                               ← done
frontend/    Vite + React + viem test console (MetaMask or local test accounts)    ← done
scripts/     dev-up.sh / dev-down.sh: whole local stack in one command

```

```bash
cd contracts && cp .env.example .env    # ADMIN, QUOTE_SIGNERS, PRICE_SIGNERS, ACF_PRICE_SOURCE, AMOY_RPC_URL
source .env && forge script script/Deploy.s.sol --rpc-url amoy --broadcast --verify --account <keystore>
```
