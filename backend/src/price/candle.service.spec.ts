import { CandleService } from './candle.service.js';
import { PriceService } from './price.service.js';
import type { TwelveDataClient } from './twelvedata.client.js';

const e18 = 10n ** 18n;
const H = 3600;

/** A Twelve Data stub that returns `n` hourly candles ending at `end` (unix s), and counts calls. */
function stubTd() {
  const calls: { symbol: string; interval: string; size: number }[] = [];
  let end = Math.floor(Date.now() / 1000 / H) * H;
  const td = {
    timeSeries: async (symbol: string, interval: string, size: number) => {
      calls.push({ symbol, interval, size });
      const n = Math.min(size, 30);
      return Array.from({ length: n }, (_, i) => {
        const t = end - (n - 1 - i) * H;
        const p = BigInt(3000 + i) * e18;
        return { openTime: new Date(t * 1000), open: p, high: p + e18, low: p - e18, close: p };
      });
    },
  } as unknown as TwelveDataClient;
  return { td, calls, advance: (h: number) => (end += h * H) };
}

function stubPrices(codes = ['XAU']) {
  const recent = new Map<string, { usdPrice: bigint; at: number }[]>();
  return {
    assets: codes.map((code) => ({ code, tdSymbol: `${code}/USD`, id: '0x' })),
    unavailable: () => [],
    tryUiCredit: () => true,
    recent: (c: string) => recent.get(c) ?? [],
    recentMap: recent,
  } as unknown as PriceService & { recentMap: typeof recent };
}

describe('CandleService (memory only)', () => {
  it('fetches full history once, then serves every request from memory', async () => {
    const { td, calls } = stubTd();
    const svc = new CandleService(stubPrices(), td);
    const a = await svc.get('XAU', '1h');
    const b = await svc.get('XAU', '1h');
    expect(a.candles).toHaveLength(30);
    expect(b.candles).toHaveLength(30);
    expect(calls).toHaveLength(1); // second request: no credit spent
    expect(calls[0].size).toBe(2500); // full history first time
  });

  it('later refreshes only top up the newest candles and merge them', async () => {
    const { td, calls, advance } = stubTd();
    const svc = new CandleService(stubPrices(), td);
    await svc.get('XAU', '1h');
    advance(2);
    // force the refresh window to have passed
    (svc as unknown as { series: Map<string, { fetchedAt: number }> }).series.get('XAU:1h')!.fetchedAt = 0;
    const r = await svc.get('XAU', '1h');
    expect(calls[1].size).toBe(60);
    expect(r.candles).toHaveLength(32); // 30 + 2 new hours, no duplicates
    expect(new Set(r.candles.map((c) => c.t)).size).toBe(32);
  });

  it('`since` returns only newer candles', async () => {
    const { td } = stubTd();
    const svc = new CandleService(stubPrices(), td);
    const all = (await svc.get('XAU', '1h')).candles;
    const tail = (await svc.get('XAU', '1h', all[27].t)).candles;
    expect(tail).toHaveLength(3);
  });

  it('24h stats come from the hourly candles in memory, without credits', async () => {
    const { td, calls } = stubTd();
    const svc = new CandleService(stubPrices(), td);
    await svc.get('XAU', '1h');
    const before = calls.length;
    const s = svc.stats24h();
    expect(s[0]).toMatchObject({ asset: 'XAU', source: 'candles' });
    expect(Number(s[0].high)).toBeGreaterThan(Number(s[0].low));
    expect(calls.length).toBe(before);
  });

  it('drops charts nobody watches, but keeps hourly candles', async () => {
    const { td } = stubTd();
    const svc = new CandleService(stubPrices(), td);
    await svc.get('XAU', '1h');
    await svc.get('XAU', '5min');
    const series = (svc as unknown as { series: Map<string, { usedAt: number }> }).series;
    for (const s of series.values()) s.usedAt = 0;
    await (svc as unknown as { warm: () => Promise<void> }).warm();
    expect([...series.keys()]).toEqual(['XAU:1h']);
  });
});

describe('PriceService samples (memory only)', () => {
  it('keeps one sample per minute and the newest price within it', () => {
    const cfg = { get: (k: string) => ({ TWELVEDATA_CREDITS_PER_MIN: 100, TWELVEDATA_CREDITS_PER_DAY: 1000, ENABLED_ASSETS: ['XAU'] })[k] };
    const svc = new PriceService(cfg as never, {} as never);
    const s = svc as unknown as { sample: (c: string, p: bigint, at: number) => void };
    const t0 = 1_000_000_000_000;
    s.sample('XAU', 1n, t0);
    s.sample('XAU', 2n, t0 + 30_000); // same minute: replaces the price
    s.sample('XAU', 3n, t0 + 61_000); // next minute: new sample
    expect(svc.recent('XAU').map((x) => x.usdPrice)).toEqual([2n, 3n]);
    s.sample('XAU', 4n, t0 + 86_400_000 + 62_000); // a day later: older samples fall out
    expect(svc.recent('XAU').map((x) => x.usdPrice)).toEqual([4n]);
  });
});
