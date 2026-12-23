/**
 * Mirrors TradingEngine maths exactly (integer division, same order of operations).
 * Positions are tracked in USD: the ACF/USD price only converts the stake in (at open) and the
 * payout out (at close). Profit, loss and liquidation follow the asset's USD price alone.
 */
export const BPS = 10_000n;
export const WAD = 10n ** 18n;

/** Asset/USD -> asset/ACF (both 18 decimals). Used for the open slippage guard only. */
export const toAcfPrice = (usdPrice: bigint, acfUsdPrice: bigint) => (usdPrice * WAD) / acfUsdPrice;

/** TradingEngine.liquidationPriceFor: 0 for 1x (never liquidated). */
export function liquidationPriceFor(entryUsd: bigint, leverage: number, liquidationLossBps: number): bigint {
  if (leverage <= 1) return 0n;
  const levBps = BigInt(leverage) * BPS;
  return (entryUsd * (levBps - BigInt(liquidationLossBps))) / levBps;
}

/** What TradingEngine.open records. */
export function previewOpen(
  acfIn: bigint,
  leverage: number,
  usdPrice: bigint,
  acfUsdPrice: bigint,
  openFeeBps: number,
  liquidationLossBps: number,
) {
  const fee = (acfIn * BigInt(openFeeBps)) / BPS;
  const margin = acfIn - fee;
  const marginUsd = (margin * acfUsdPrice) / WAD;
  const units = (marginUsd * BigInt(leverage) * WAD) / usdPrice;
  const liquidationUsd = liquidationPriceFor(usdPrice, leverage, liquidationLossBps);
  return { fee, margin, marginUsd, units, liquidationUsd, entryAcf: toAcfPrice(usdPrice, acfUsdPrice) };
}

/** TradingEngine.computePayout, plus the USD figures behind it. */
export function computePayout(
  units: bigint,
  exitUsd: bigint,
  marginUsd: bigint,
  leverage: number,
  acfUsdPrice: bigint,
  closeFeeBps: number,
) {
  const valueUsd = (units * exitUsd) / WAD;
  const borrowedUsd = marginUsd * BigInt(leverage - 1);
  const equityUsd = valueUsd > borrowedUsd ? valueUsd - borrowedUsd : 0n;
  const gross = (equityUsd * WAD) / acfUsdPrice;
  const fee = (gross * BigInt(closeFeeBps)) / BPS;
  return { valueUsd, equityUsd, pnlUsd: equityUsd - marginUsd, gross, fee, payout: gross - fee };
}
