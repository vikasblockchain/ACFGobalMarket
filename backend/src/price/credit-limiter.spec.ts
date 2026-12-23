import { CreditLimiter } from './credit-limiter.js';

describe('CreditLimiter', () => {
  it('enforces per-minute limit and frees credits after 60s', () => {
    let t = Date.UTC(2026, 0, 1, 12);
    const l = new CreditLimiter(8, 800, () => t);
    expect(l.tryConsume(8)).toBe(true);
    expect(l.tryConsume(1)).toBe(false);
    expect(l.waitMs(1)).toBe(60_000);
    t += 60_000;
    expect(l.tryConsume(1)).toBe(true);
  });

  it('keeps a reserve for trade execution', () => {
    const l = new CreditLimiter(8, 800, () => 0);
    expect(l.tryConsume(6, 2)).toBe(true);
    expect(l.tryConsume(1, 2)).toBe(false); // poller blocked
    expect(l.tryConsume(1)).toBe(true); // execution still allowed
  });

  it('enforces daily limit and resets at UTC midnight', () => {
    let t = Date.UTC(2026, 0, 1, 23, 59);
    const l = new CreditLimiter(100, 3, () => t);
    expect(l.tryConsume(3)).toBe(true);
    t += 61_000;
    expect(l.available().day).toBe(3);
  });

  it('keeps a daily reserve for trade execution', () => {
    const l = new CreditLimiter(100, 10, () => 0);
    expect(l.tryConsume(8, 0, 2)).toBe(true);
    expect(l.tryConsume(1, 0, 2)).toBe(false); // UI polling stops
    expect(l.tryConsume(2)).toBe(true); // trades still get prices
  });
});
