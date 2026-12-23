# Contract errors: what they mean and what to do

Every failure in the TradingEngine and Treasury contracts has its own named error, and most carry the
values needed to explain it. Wallets and block explorers often show only the 4-byte **code** (the first
bytes of the revert data); look it up in the tables below. `cast decode-error <data> --sig "<Error(...)>"`
or the explorer's "decode" button shows the values.

Prices are 18-decimal (`3620000000000000000000` = 3,620). Times are Unix seconds.

## Buying and selling (users see these)

| Code | Error | Meaning | What to tell the user / do |
|---|---|---|---|
| `9d1457f0` | `AssetNotTradable(assetId)` | The market is not open for new buys (never listed, or delisted). | "This market is closed for new trades." Open positions can still be sold. |
| `a8901f78` | `TradeTooSmall(acfIn)` | The amount buys zero units at this price. | "Amount too small for this market." |
| `15595a9d` | `LeverageNotAllowed(leverage, acfIn)` | This leverage isn't offered for this amount (5× below 1,000 ACF, 10× from 1,000). | "Choose 1×, or the leverage offered for this amount." |
| `c1f5ae7e` | `EntryPriceAboveLimit(entryPrice, maxEntryPrice)` | ACF/USD moved between quote and buy; the asset now costs more ACF than accepted. | "Price moved. Please try again." |
| `2aa02375` | `PayoutBelowMinimum(payout, minPayout)` | ACF/USD moved between quote and sell; the payout fell below what was accepted. | "Price moved. Please try again." |
| `e7821d82` | `QuoteExpired(deadline, currentTime)` | The wallet sent the trade after the quote expired (≈20 s). | "The price expired. Please confirm faster or try again." |
| `0813eac4` | `QuoteDeadlineTooFar(deadline, maxDeadline)` | A quote's deadline is further ahead than allowed (backend bug). | Backend: check quote TTL. |
| `4bbe3e43` | `NotQuotedTrader(caller, trader)` | A quote was sent from a different wallet than the one it was made for. | Check that the connected wallet is the one that requested the quote. |
| `e90aded4` | `NonceAlreadyUsed(trader, nonce)` | This quote was already used or cancelled. | Request a new quote. |
| `afd6a43a` | `NotTradeOwner(tradeId, caller, owner)` | Someone other than the owner tried to sell or refund a trade. | Use the owner's wallet. |
| `a93022f3` | `TradeNotOpen(tradeId, status)` | The trade doesn't exist (status 0) or is already sold or refunded (2) or liquidated (3). | Look up the trade: it is already finished. |
| `6f7bc899` | `HoldTimeNotElapsed(tradeId, availableAt)` | A trade can only be sold after the minimum hold time. | "You can sell after <availableAt>." |
| `571f7b49` | `AccountBlacklisted(account)` | The wallet is blocked from buying, selling and refunding. | Support / compliance case. |
| `d93c0665` | `EnforcedPause()` | Trading (and liquidation) is paused by the guardian or admin. | "Trading is temporarily paused." |
| `207d7f30` | `InsufficientTreasuryBalance(needed, available)` (Treasury) | The Treasury holds less ACF than the payout. | **Ops alert:** fund the Treasury. The sell works once it's funded. |
| `e450d38c` | `ERC20InsufficientBalance(sender, balance, needed)` (ACF token) | The wallet doesn't have enough ACF for the stake. | "Not enough ACF." |
| `fb8f41b2` | `ERC20InsufficientAllowance(spender, allowance, needed)` (ACF token) | ACF not approved for the TradingEngine. | "Enable ACF trading" (approve) first. |

## Backend, signers and prices (support / ops see these)

| Code | Error | Meaning | What to do |
|---|---|---|---|
| `9c584f54` | `InvalidQuoteSignature()` | The quote signature is malformed. | Backend bug: check the quote signer. |
| `9f6905a9` | `InvalidQuoteSigner(signer)` | The quote wasn't signed by one of the two registered quote keys: an edited quote, an explorer call, or a backend using an unregistered key. | Compare `signer` with `quoteSigners()`. |
| `11e3a41d` | `QuotePriceMismatch(quoted, reported)` | The quote's price isn't the median of the signed price reports. | Backend bug or tampering. |
| `42d51913` | `NotEnoughPriceReports(given, required)` | Fewer valid price reports than required (signers down, market closed). | Check the price signers. |
| `0dd93d15` | `InvalidPriceReportSignature(index)` | Report number `index` has a malformed signature. | Check that signer. |
| `cdd986b2` | `UnknownPriceSigner(signer)` | A report was signed by an unregistered key (edited report, or a signer with the wrong key). | Compare with `getPriceSigners()`. |
| `fbb192a2` | `PriceSignersNotSorted(index)` | Reports aren't ordered by signer address, or one signer appears twice. | Backend bug. |
| `a7d995a4` | `PriceReportStale(observedAt, maxAge)` | A report is older than allowed: 60 s for trades, 15 s for liquidations. | Fetch fresh prices and retry. |
| `06d27467` | `PriceReportFromFuture(observedAt)` | A report is dated further ahead than the report age allows (signer clock very wrong). | Fix the signer's clock (normal automatic time sync is enough). |
| `cd60cd04` | `PriceReportsDisagree(lowest, highest)` | The signers' prices differ by more than the allowed spread (0.25%). | One feed is wrong or manipulated: check the signers. |
| `4dfba023` | `ZeroPrice()` | A price of zero. | Feed problem. |
| `760b92d1` | `AcfPriceUnavailable(source)` | The ACF price contract call failed. | Check the ACF price contract; trading is stopped meanwhile. |
| `e7ed0022` | `AcfPriceOutOfBounds(price, min, max)` | ACF/USD is outside the safety range, so trading stops. | Investigate the ACF price; adjust the bounds if the move is real. |
| `c2a9bf37` | `NotLiquidator(caller)` | Only the 2 registered bots or the admin can liquidate. | Compare with `liquidators()`. |

## Admin settings (admin panel sees these)

| Code | Error | Meaning |
|---|---|---|
| `e2517d3f` | `AccessControlUnauthorizedAccount(account, role)` | The wallet lacks the role (e.g. not admin). |
| `d92e233d` | `ZeroAddress()` | An address that must be set is empty. |
| `28493331` | `ZeroAssetId()` | An asset id is zero. |
| `9f2277f3` | `DuplicateAddress(account)` | The same address twice where two are needed (both quote-key or bot slots, or a repeated price signer). |
| `281cef18` | `InvalidSlot(slot)` | Only slots 0 and 1 exist. |
| `e757126a` | `FeeTooHigh(feeBps, maxFeeBps)` | Fee above the 5% hard limit. |
| `68048484` | `HoldTimeTooLong(holdTime, maxHoldTime)` | Hold time above 1 day. |
| `3b7b1e4b` | `LeverageTooHigh(leverage, maxLeverage)` | Leverage above 100×. |
| `ae2a3fd8` | `InvalidLiquidationLoss(lossBps)` | Liquidation level must be 1–9999 (0.01%–99.99%). |
| `90598743` | `ReportAgeOutOfRange(age, minAge, maxAge)` | Report age outside 5–600 s (trades) or 5–60 s (liquidations). |
| `938d65b4` | `SpreadOutOfRange(spreadBps, maxSpreadBps)` | Signer agreement 0 or above 5%. |
| `39b9faa9` | `InvalidAcfPriceBounds(minPrice, maxPrice)` | Bounds must have 0 < min < max. |
| `8a8b41ec` | `NotAContract(account)` | The ACF price source isn't a deployed contract. |
| `c414eb7a` | `DecimalsTooLarge(decimals)` | ACF price decimals above 36. |
| `c2b026ca` | `InvalidSignerSet(count, threshold)` | Need 1–10 signers and a threshold that's a strict majority. |
| `4b06ef1c` | `TokenTreasuryMismatch(token, treasuryToken)` | `setAcfTokenAndTreasury`: the new Treasury holds a different token than the new ACF token. |
| `1f2a2005` | `ZeroAmount()` (Treasury) | Fund or withdraw amount of zero. |

## Rare / internal

| Code | Error | Meaning |
|---|---|---|
| `3ee5aeb5` | `ReentrancyGuardReentrantCall()` | A call tried to re-enter the contract (blocked by design). |
| `6dfcc650` | `SafeCastOverflowedUintDowncast(bits, value)` | An amount too large to store (far beyond any realistic trade). |
| `5274afe7` | `SafeERC20FailedOperation(token)` | A token transfer failed. |
| `8dfc202b` | `ExpectedPause()` | An action that needs the contract paused (emergency refund) was called while live. |
