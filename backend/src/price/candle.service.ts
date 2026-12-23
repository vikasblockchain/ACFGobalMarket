import { Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { formatUnits } from 'viem';
import { PriceService } from './price.service.js';
import { TwelveDataClient, TwelveDataError } from './twelvedata.client.js';

/** Twelve Data interval -> candle length in seconds. */
export const INTERVALS = {
  '1min': 60, '5min': 300, '15min': 900, '1h': 3600, '4h': 14_400, '1day': 86_400,
  '1week': 604_800, '1month': 2_592_000, // a month is ~30 days for bucketing live ticks into the newest candle
} as const;
export type Interval = keyof typeof INTERVALS;

/**
 * Re-fetch from Twelve Data at most this often per asset+interval. Between refreshes the chart
 * builds the newest candle from live ticks, so a short interval still looks live.
 */
const REFRESH_SEC: Record<Interval, number> = { '1min': 60, '5min': 120, '15min': 300, '1h': 600, '4h': 1_800, '1day': 3_600, '1week': 3_600, '1month': 3_600 };
/**
 * How much history the chart gets per interval. A fetch costs 1 credit whatever its size (max 5000),
 * so the first load takes all of it: 1day x 5000 reaches back to 2007.
 */
const HISTORY: Record<Interval, number> = { '1min': 1_440, '5min': 2_016, '15min': 2_880, '1h': 2_500, '4h': 2_500, '1day': 5_000, '1week': 1_500, '1month': 400 };
/** Later refreshes only fetch the newest candles and merge them in. */
const TOP_UP = 60;
/** After the plan refuses a symbol, don't ask again for this long. */
const REFUSED_COOLDOWN_MS = 30 * 60_000;
/** A chart nobody has opened for this long is dropped from memory (hourly candles are always kept). */
const IDLE_EVICT_MS = 30 * 60_000;
/** Hourly candles for every asset are kept warm in the background: they give the 24h change, high and low. */
const KEEP_WARM: Interval = '1h';
const WARM_TICK_MS = 15_000;
/** Background warming never uses more than this many credits per tick, so charts people open still get theirs. */
const WARM_MAX_PER_TICK = 10;

export interface CandleDto {
  t: number; // open time, unix seconds (UTC)
  o: string;
  h: string;
  l: string;
  c: string; // decimal strings, e.g. "3674.17"
}

export interface Stat24h {
  asset: string;
  open: string; // price 24h ago (or at `since`, if we have less history)
  high: string;
  low: string;
  since: string; // ISO time the window starts
  source: 'candles' | 'ticks';
}

interface Series {
  candles: CandleDto[]; // oldest first
  fetchedAt: number; // last successful fetch (ms)
  usedAt: number; // last time a client asked for it (ms)
  full: boolean; // full history loaded at least once
}

/**
 * Chart candles straight from Twelve Data, kept in memory only: nothing is written to the database.
 * One shared copy per asset+interval serves every user, so 1,000 people watching a chart cost the
 * same credits as one. After a restart the history is simply fetched again.
 */
@Injectable()
export class CandleService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(CandleService.name);
  private readonly series = new Map<string, Series>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly refused = new Map<string, { until: number; reason: string }>();
  private warmTimer?: NodeJS.Timeout;
  private stats?: { at: number; data: Stat24h[] };

  constructor(
    private readonly prices: PriceService,
    private readonly td: TwelveDataClient,
  ) {}

  onApplicationBootstrap() {
    this.warmTimer = setInterval(() => void this.warm(), WARM_TICK_MS);
    void this.warm();
  }

  onModuleDestroy() {
    clearInterval(this.warmTimer);
  }

  /** `since` (unix seconds): return only candles opening at or after it, for cheap chart refreshes. */
  async get(code: string, interval: Interval, since?: number) {
    const asset = this.prices.assets.find((a) => a.code === code);
    if (!asset) throw new NotFoundException(`Unknown asset ${code}`);
    const key = `${code}:${interval}`;

    let note: string | undefined;
    const s = this.series.get(key);
    if (!s || Date.now() - s.fetchedAt > REFRESH_SEC[interval] * 1000) {
      try {
        await this.refresh(code, interval);
      } catch (e) {
        note = (e as Error).message; // serve what is in memory
      }
    }
    const cur = this.series.get(key);
    if (cur) cur.usedAt = Date.now();
    const all = cur?.candles ?? [];
    const candles = since ? all.filter((c) => c.t >= since) : all;
    return {
      asset: code,
      interval,
      seconds: INTERVALS[interval],
      candles,
      updatedAt: cur ? new Date(cur.fetchedAt).toISOString() : null,
      note,
    };
  }

  /** Hourly candles in memory (oldest first), without fetching. Used for sparklines after a restart. */
  hourly(code: string): CandleDto[] {
    return this.series.get(`${code}:${KEEP_WARM}`)?.candles ?? [];
  }

  /**
   * 24h open/high/low for every enabled asset, for the market list and headers. No API credits:
   * from the hourly candles kept warm in memory, otherwise from the recent ticks in memory.
   * The client adds the live price on top. Cached for 30s.
   */
  stats24h(): Stat24h[] {
    if (this.stats && Date.now() - this.stats.at < 30_000) return this.stats.data;
    const now = Date.now();
    const hourCut = Math.floor((now - 86_400_000) / 3_600_000) * 3_600;
    const dec = (v: bigint) => formatUnits(v, 18);
    const data: Stat24h[] = [];
    for (const { code } of this.prices.assets) {
      const hourly = this.hourly(code);
      const day = hourly.filter((c) => c.t >= hourCut);
      // the price 24h ago: the last close before the window when there is one (a market that was
      // closed for part of the day, e.g. a weekend, compares against its last close), else the first open
      const before = hourly.filter((c) => c.t < hourCut).at(-1);
      if (day.length && (before || day.length >= 20)) {
        data.push({
          asset: code,
          open: before ? before.c : day[0].o,
          high: day.reduce((m, c) => (Number(c.h) > Number(m) ? c.h : m), day[0].h),
          low: day.reduce((m, c) => (Number(c.l) < Number(m) ? c.l : m), day[0].l),
          since: new Date(day[0].t * 1000).toISOString(),
          source: 'candles',
        });
        continue;
      }
      const ticks = this.prices.recent(code).filter((t) => t.at >= now - 86_400_000);
      if (ticks.length) {
        let hi = ticks[0].usdPrice;
        let lo = ticks[0].usdPrice;
        for (const t of ticks) {
          if (t.usdPrice > hi) hi = t.usdPrice;
          if (t.usdPrice < lo) lo = t.usdPrice;
        }
        data.push({ asset: code, open: dec(ticks[0].usdPrice), high: dec(hi), low: dec(lo), since: new Date(ticks[0].at).toISOString(), source: 'ticks' });
      }
    }
    this.stats = { at: now, data };
    return data;
  }

  /** Memory use, for /stats and debugging. */
  usage() {
    let candles = 0;
    for (const s of this.series.values()) candles += s.candles.length;
    return { series: this.series.size, candles };
  }

  /**
   * Background: keep hourly candles fresh for every asset (oldest first, a few per tick, only with
   * spare credits), and drop charts nobody has looked at recently.
   */
  private async warm() {
    const now = Date.now();
    for (const [key, s] of this.series) {
      if (!key.endsWith(`:${KEEP_WARM}`) && now - s.usedAt > IDLE_EVICT_MS) this.series.delete(key);
    }
    const due = this.prices.assets
      .map((a) => ({ code: a.code, at: this.series.get(`${a.code}:${KEEP_WARM}`)?.fetchedAt ?? 0 }))
      .filter((x) => now - x.at > REFRESH_SEC[KEEP_WARM] * 1000)
      .sort((a, b) => a.at - b.at)
      .slice(0, WARM_MAX_PER_TICK);
    for (const { code } of due) {
      try {
        await this.refresh(code, KEEP_WARM);
      } catch (e) {
        if ((e as Error).message.includes('credit limit')) break; // try again next tick
      }
    }
  }

  private refresh(code: string, interval: Interval): Promise<void> {
    const key = `${code}:${interval}`;
    let p = this.inflight.get(key);
    if (!p) {
      p = this.fetch(code, interval).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async fetch(code: string, interval: Interval) {
    const asset = this.prices.assets.find((a) => a.code === code)!;
    const r = this.refused.get(code);
    if (r && r.until > Date.now()) throw new Error(r.reason);
    // the live-price feed already found this symbol is not on the plan: don't spend a credit to hear it again
    const known = this.prices.unavailable().find((u) => u.asset === code);
    if (known) throw new Error(known.reason);
    if (!this.prices.tryUiCredit()) throw new Error('Price provider credit limit reached, showing the chart we have');

    const key = `${code}:${interval}`;
    const s = this.series.get(key);
    const newest = s?.candles.at(-1)?.t;
    const behindSec = newest ? Date.now() / 1000 - newest : Infinity;
    // full history the first time (or after a long gap), otherwise just the newest candles
    const size = s?.full && behindSec < (TOP_UP - 5) * INTERVALS[interval] ? TOP_UP : HISTORY[interval];

    let raw;
    try {
      raw = await this.td.timeSeries(asset.tdSymbol, interval, size);
    } catch (e) {
      const msg = (e as Error).message;
      // plan or symbol problems won't fix themselves within minutes
      if (e instanceof TwelveDataError && [400, 403, 404].includes(e.code ?? 0)) {
        this.refused.set(code, { until: Date.now() + REFUSED_COOLDOWN_MS, reason: msg });
        this.log.warn(`${asset.tdSymbol} candles unavailable, pausing for 30 min: ${msg}`);
      }
      throw e;
    }
    this.refused.delete(code);
    const got: CandleDto[] = raw.map((c) => ({
      t: Math.floor(c.openTime.getTime() / 1000),
      o: formatUnits(c.open, 18),
      h: formatUnits(c.high, 18),
      l: formatUnits(c.low, 18),
      c: formatUnits(c.close, 18),
    }));
    // merge: the fetched range replaces what we had from its first candle on (the newest one is still forming)
    const kept = s && got.length ? s.candles.filter((c) => c.t < got[0].t) : (s?.candles ?? []);
    const candles = [...kept, ...got].slice(-HISTORY[interval]);
    this.series.set(key, {
      candles,
      fetchedAt: Date.now(),
      usedAt: s?.usedAt ?? Date.now(),
      full: (s?.full ?? false) || size === HISTORY[interval],
    });
  }
}
