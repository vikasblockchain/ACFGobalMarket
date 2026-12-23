import { describe, expect, it } from 'vitest';
import { agreeingGroup, median, type Report } from './price-signers.js';

const e18 = 10n ** 18n;
const r = (signer: string, price: number): Report => ({
  url: `http://${signer}`,
  signer: `0x${signer.padStart(40, '0')}`,
  usdPrice: BigInt(Math.round(price * 1000)) * (e18 / 1000n),
  observedAt: 0,
  tickAt: 0,
  source: 'rest',
  signature: '0x',
});

describe('median', () => {
  it('matches the contract for odd and even counts', () => {
    expect(median([3n, 1n, 2n])).toBe(2n);
    expect(median([4000n, 4002n])).toBe(4001n);
    expect(median([5n])).toBe(5n);
  });
});

describe('agreeingGroup', () => {
  it('keeps all signers when they agree', () => {
    expect(agreeingGroup([r('a', 4000), r('b', 4001), r('c', 4002)], 25)).toHaveLength(3);
  });

  it('drops one bad signer that reports a far-off price', () => {
    const g = agreeingGroup([r('a', 4000), r('b', 9000), r('c', 4001)], 25);
    expect(g.map((x) => x.url).sort()).toEqual(['http://a', 'http://c']);
  });

  it('returns a single report when nobody agrees, so the threshold check fails', () => {
    expect(agreeingGroup([r('a', 4000), r('b', 4100), r('c', 4200)], 25)).toHaveLength(1);
  });

  it('uses the same spread rule as the contract (inclusive at the limit)', () => {
    // 0.25% of 4000 = 10
    expect(agreeingGroup([r('a', 4000), r('b', 4010)], 25)).toHaveLength(2);
    expect(agreeingGroup([r('a', 4000), r('b', 4010.001)], 25)).toHaveLength(1);
  });
});
