import { Injectable, Logger, ServiceUnavailableException, type OnModuleDestroy, type OnApplicationBootstrap } from '@nestjs/common';
import { Subject } from 'rxjs';
import { AppConfig } from '../config/app-config.js';
import { ALL_ASSETS, type AssetDef } from '../common/assets.js';
import { CreditLimiter } from './credit-limiter.js';
import { TwelveDataClient } from './twelvedata.client.js';

export interface PriceTick {
  asset: string; // 'XAU'
  usdPrice: bigint; // 18 decimals
  tickAt: Date;
  marketOpen: boolean;
  fetchedAt: Date; // when we received it
  source: 'ws' | 'rest';
}

export interface StreamStatus {
  connected: boolean;
  since?: Date;
  subscribed: string[];
  failed: string[];
  messages: number;
}

/** A streamed tick counts as live (no REST needed) if received within this window. */
const STREAM_FRESH_MS = 15_000;
/**
 * Recent prices for sparklines and the 24h fallback, in memory only (nothing goes to the database):
 * one sample per asset per minute, the last 24 hours. 73 assets x 1,440 samples is about 10 MB.
 */
const SAMPLE_EVERY_MS = 60_000;
const KEEP_SAMPLES_MS = 86_400_000;

export interface Sample {
  usdPrice: bigint;
  at: number; // ms, when received
}

/** Credits kept free for trade execution; background (UI) polling never uses them. */
const EXECUTION_RESERVE_PER_MIN = 3;
const EXECUTION_RESERVE_PER_DAY = 150;
/** Per-minute credits background polling leaves for charts someone is looking at. */
const UI_RESERVE_PER_MIN = 1;
/** A symbol the REST API refuses (e.g. not on the plan) is not polled again for this long. */
const REST_REFUSED_COOLDOWN_MS = 30 * 60_000;

@Injectable()
export class PriceService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PriceService.name);
  private readonly cache = new Map<string, PriceTick>();
  private readonly inflight = new Map<string, Promise<PriceTick>>();
  private readonly limiter: CreditLimiter;
  private timer?: NodeJS.Timeout;

  readonly ticks$ = new Subject<PriceTick>();
  /** Number of connected WebSocket clients. UI polling only runs while someone is watching. */
  watchers = 0;
  private stream: StreamStatus = { connected: false, subscribed: [], failed: [], messages: 0 };
  private readonly samples = new Map<string, Sample[]>();
  /** code -> time until which background polling skips it, with the reason. */
  private readonly restRefused = new Map<string, { until: number; reason: string }>();
  readonly assets: AssetDef[];

  constructor(
    private readonly cfg: AppConfig,
    private readonly td: TwelveDataClient,
  ) {
    this.limiter = new CreditLimiter(cfg.get('TWELVEDATA_CREDITS_PER_MIN'), cfg.get('TWELVEDATA_CREDITS_PER_DAY'));
    this.assets = cfg.get('ENABLED_ASSETS').map((code) => {
      const a = ALL_ASSETS[code];
      if (!a) throw new Error(`Unknown asset in ENABLED_ASSETS: ${code}`);
      return a;
    });
  }

  async onApplicationBootstrap() {
    await this.poll();
    const sec = this.cfg.get('PRICE_POLL_INTERVAL_SEC');
    if (sec > 0) this.timer = setInterval(() => void this.poll(), sec * 1000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  isEnabled(code: string) {
    return this.assets.some((a) => a.code === code);
  }

  /** Cached price only; never spends credits. */
  latest(code: string): PriceTick | undefined {
    return this.cache.get(code);
  }

  all(): PriceTick[] {
    return this.assets.map((a) => this.cache.get(a.code)).filter((t): t is PriceTick => !!t);
  }

  credits() {
    return this.limiter.available();
  }

  /** One credit for on-demand UI work (chart candles). Never touches the reserve kept for trades. */
  tryUiCredit(): boolean {
    return this.limiter.tryConsume(1, EXECUTION_RESERVE_PER_MIN, EXECUTION_RESERVE_PER_DAY);
  }

  streamStatus(): StreamStatus {
    return this.stream;
  }

  /** Enabled assets with no price source right now (not streamed and refused by REST). */
  unavailable(): { asset: string; reason: string }[] {
    return this.assets
      .filter((a) => !this.cache.has(a.code) && this.restRefused.has(a.code))
      .map((a) => ({ asset: a.code, reason: this.restRefused.get(a.code)!.reason }));
  }

  setStream(patch: Partial<StreamStatus>) {
    this.stream = { ...this.stream, ...patch };
  }

  /** Called by TwelveDataStream for every price event. */
  ingestStream(code: string, usdPrice: bigint, tickAt: Date) {
    this.stream.messages++;
    const now = new Date();
    const prev = this.cache.get(code);
    // Market state comes from REST; a live tick means the market is trading.
    const tick: PriceTick = { asset: code, usdPrice, tickAt, marketOpen: true, fetchedAt: now, source: 'ws' };
    this.cache.set(code, tick);
    if (!prev || prev.usdPrice !== usdPrice || prev.source !== 'ws') this.ticks$.next(tick);

    this.sample(code, usdPrice, now.getTime());
  }

  /** Recent samples for an asset (oldest first): memory only. */
  recent(code: string): readonly Sample[] {
    return this.samples.get(code) ?? [];
  }

  private sample(code: string, usdPrice: bigint, at: number) {
    let list = this.samples.get(code);
    if (!list) this.samples.set(code, (list = []));
    const last = list.at(-1);
    if (last && at - last.at < SAMPLE_EVERY_MS) {
      last.usdPrice = usdPrice; // keep the newest price within the minute
      return;
    }
    list.push({ usdPrice, at });
    while (list.length && at - list[0].at > KEEP_SAMPLES_MS) list.shift();
  }

  private streamFresh(code: string) {
    const t = this.cache.get(code);
    return !!t && t.source === 'ws' && Date.now() - t.fetchedAt.getTime() <= STREAM_FRESH_MS;
  }

  /**
   * Price for trade execution: re-fetches if the cached one is older than EXEC_PRICE_MAX_AGE_SEC,
   * then asserts the market is open and the tick is recent.
   */
  async forExecution(code: string): Promise<PriceTick> {
    let tick = this.cache.get(code);
    const maxAge = this.cfg.get('EXEC_PRICE_MAX_AGE_SEC') * 1000;
    if (!tick || Date.now() - tick.fetchedAt.getTime() > maxAge) {
      tick = await this.fetchOne(code);
    }
    this.assertTradable(tick);
    return tick;
  }

  assertTradable(tick: PriceTick) {
    if (!tick.marketOpen) throw new ServiceUnavailableException(`${tick.asset} market is closed`);
    const age = (Date.now() - tick.tickAt.getTime()) / 1000;
    if (age > this.cfg.get('MAX_TICK_AGE_SEC')) {
      throw new ServiceUnavailableException(`${tick.asset} price is stale (${Math.round(age)}s old)`);
    }
  }

  private fetchOne(code: string): Promise<PriceTick> {
    const existing = this.inflight.get(code);
    if (existing) return existing;
    const p = (async () => {
      const def = ALL_ASSETS[code];
      // wait (briefly) for a credit rather than failing a user's trade
      const wait = this.limiter.waitMs(1);
      if (wait > 15_000) throw new ServiceUnavailableException('Price provider rate limit reached, retry shortly');
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (!this.limiter.tryConsume(1)) throw new ServiceUnavailableException('Price provider daily limit reached');
      const ticks = await this.fetchAndStore([def]);
      const t = ticks.get(code);
      if (!t) throw new ServiceUnavailableException(`No price available for ${code}`);
      return t;
    })().finally(() => this.inflight.delete(code));
    this.inflight.set(code, p);
    return p;
  }

  get pollIntervalSec() {
    return this.cfg.get('PRICE_POLL_INTERVAL_SEC');
  }

  /**
   * Background REST refresh, only for assets the stream is NOT covering (e.g. not on the plan,
   * or the stream is down). Skips when nobody is watching or it would eat into the execution reserve.
   */
  private async poll() {
    if (this.cache.size > 0 && this.watchers === 0) return;
    const now = Date.now();
    // oldest price first, so with few credits every asset still gets its turn
    const due = this.assets
      .filter((a) => !this.streamFresh(a.code) && (this.restRefused.get(a.code)?.until ?? 0) <= now)
      .sort((a, b) => (this.cache.get(a.code)?.fetchedAt.getTime() ?? 0) - (this.cache.get(b.code)?.fetchedAt.getTime() ?? 0));
    if (!due.length) return;
    const a = this.limiter.available();
    const budget = Math.min(a.minute - EXECUTION_RESERVE_PER_MIN - UI_RESERVE_PER_MIN, a.day - EXECUTION_RESERVE_PER_DAY);
    const defs = due.slice(0, Math.max(0, budget));
    if (!defs.length || !this.limiter.tryConsume(defs.length, EXECUTION_RESERVE_PER_MIN + UI_RESERVE_PER_MIN, EXECUTION_RESERVE_PER_DAY)) {
      this.log.debug('Skipping price poll: saving credits for execution');
      return;
    }
    try {
      await this.fetchAndStore(defs);
    } catch (e) {
      this.log.warn(`Price poll failed: ${(e as Error).message}`);
    }
  }

  private async fetchAndStore(defs: AssetDef[]): Promise<Map<string, PriceTick>> {
    const { quotes, errors } = await this.td.quotes(defs.map((d) => d.tdSymbol));
    const out = new Map<string, PriceTick>();
    const fetchedAt = new Date();
    for (const d of defs) {
      const q = quotes.get(d.tdSymbol);
      if (!q) {
        const reason = errors.get(d.tdSymbol) ?? 'no price';
        if (!this.restRefused.has(d.code)) this.log.warn(`${d.tdSymbol} unavailable via REST, pausing polls for 30 min: ${reason}`);
        this.restRefused.set(d.code, { until: Date.now() + REST_REFUSED_COOLDOWN_MS, reason });
        continue;
      }
      this.restRefused.delete(d.code);
      const tick: PriceTick = {
        asset: d.code,
        usdPrice: q.usdPrice,
        tickAt: q.tickAt,
        marketOpen: q.marketOpen,
        fetchedAt,
        source: 'rest',
      };
      this.cache.set(d.code, tick);
      out.set(d.code, tick);
      this.ticks$.next(tick);
    }
    for (const t of out.values()) this.sample(t.asset, t.usdPrice, t.fetchedAt.getTime());
    return out;
  }
}
