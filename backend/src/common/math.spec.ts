import { computePayout, liquidationPriceFor, previewOpen, toAcfPrice } from './math.js';

const e18 = 10n ** 18n;
const FEE = 10; // 0.1%
const LOSS = 9500; // liquidation at a 95% loss

/** Open then close, the way TradingEngine does it. Same numbers as contracts/test/Numbers.t.sol. */
function roundTrip(stake: bigint, lev: number, goldIn: bigint, goldOut: bigint, acfIn: bigint, acfOut: bigint) {
  const o = previewOpen(stake, lev, goldIn, acfIn, FEE, LOSS);
  return computePayout(o.units, goldOut, o.marginUsd, lev, acfOut, FEE);
}

describe('math mirrors TradingEngine (USD accounting)', () => {
  it('1x gold 3000 -> 3050, ACF $1', () => {
    expect(roundTrip(3000n * e18, 1, 3000n * e18, 3050n * e18, e18, e18).payout).toBe(3_043_903_050_000_000_000_000n);
  });

  it('10x gold 3000 -> 3050, ACF $1 -> $0.75: profit in USD, paid in more ACF', () => {
    expect(roundTrip(3000n * e18, 10, 3000n * e18, 3050n * e18, e18, 75n * 10n ** 16n).payout).toBe(4_657_338n * 10n ** 15n);
  });

  it('10x gold 3000 -> 2950, ACF $1', () => {
    expect(roundTrip(3000n * e18, 10, 3000n * e18, 2950n * e18, e18, e18).payout).toBe(2_495_002_500_000_000_000_000n);
  });

  it('5x gold 3000 -> 3060, ACF $1 -> $1.25', () => {
    expect(roundTrip(500n * e18, 5, 3000n * e18, 3060n * e18, e18, 125n * 10n ** 16n).payout).toBe(439_120_440_000_000_000_000n);
  });

  it('1x gold flat, ACF doubles: same USD back, half the ACF', () => {
    expect(roundTrip(1000n * e18, 1, 3000n * e18, 3000n * e18, e18, 2n * e18).payout).toBe(499_000_500_000_000_000_000n);
  });

  it('10x gold -12%: equity floors at 0, never negative', () => {
    const r = roundTrip(2000n * e18, 10, 3000n * e18, 2640n * e18, e18, e18);
    expect(r.payout).toBe(0n);
    expect(r.equityUsd).toBe(0n);
  });

  it('liquidation price: 10x -> -9.5%, 5x -> -19%, 1x -> never', () => {
    expect(liquidationPriceFor(3000n * e18, 10, LOSS)).toBe(2715n * e18);
    expect(liquidationPriceFor(3000n * e18, 5, LOSS)).toBe(2430n * e18);
    expect(liquidationPriceFor(3000n * e18, 1, LOSS)).toBe(0n);
  });

  it('converts with the ACF price', () => {
    expect(toAcfPrice(4000n * e18, 2n * e18)).toBe(2000n * e18);
  });
});
