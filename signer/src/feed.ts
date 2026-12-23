import { parseUnits } from 'viem';
import type { Asset } from './assets.ts';
import { plainDecimal } from './decimal.ts';

export interface Quote {
  usdPrice: bigint; // 18 decimals
  tickAt: number; // ms, market time of the quote
  receivedAt: number; // ms, when this signer received it
  marketOpen: boolean;
  source: 'ws' | 'rest';
}

/** A reason not to sign. `status` is the HTTP status to answer with. */
export class Refusal extends Error {
  readonly status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

/** How long a 'market closed' answer is reused before asking the provider again. */
const CLOSED_RECHECK_MS = 60_000;

/** Parses one /quote entry. Returns undefined for errors or missing fields. */
export function parseRestQuote(q: unknown, receivedAt: number): Quote | undefined {
  if (!q || typeof q !== 'object') return undefined;
  const d = q as Record<string, unknown>;
  const close = plainDecimal(d.close);
  if (d.status === 'error' || typeof d.close !== 'string' || !close) return undefined;
  const ts = typeof d.last_quote_at === 'number' ? d.last_quote_at : typeof d.timestamp === 'number' ? d.timestamp : 0;
  if (!ts) return undefined;
  return {
    usdPrice: parseUnits(close, 18),
    tickAt: ts * 1000,
    receivedAt,
    marketOpen: d.is_market_open === true,
    source: 'rest',
  };
}

/** Parses a Twelve Data WebSocket "price" event. */
export function parseWsPrice(raw: string, receivedAt: number): { symbol: string; quote: Quote } | undefined {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (d.event !== 'price' || typeof d.symbol !== 'string' || d.price == null) return undefined;
  const price = plainDecimal(d.price);
  if (!price) return undefined;
  const ts = typeof d.timestamp === 'number' ? d.timestamp * 1000 : receivedAt;
  // the stream only sends ticks while the market trades
  return { symbol: d.symbol, quote: { usdPrice: parseUnits(price, 18), tickAt: ts, receivedAt, marketOpen: true, source: 'ws' } };
}

/**
 * Decides whether a quote may be signed. Pure, so it is unit-tested.
 * The signer only vouches for prices of an open market that it received recently.
 */
export function checkSignable(q: Quote, now: number, maxTickAgeSec: number, freshSec: number): void {
  if (now - q.receivedAt > freshSec * 1000) throw new Refusal('quote is not fresh');
  if (!q.marketOpen) throw new Refusal('market is closed');
  const tickAge = (now - q.tickAt) / 1000;
  if (tickAge > maxTickAgeSec) throw new Refusal(`market quote is stale (${Math.round(tickAge)}s old)`);
  if (q.usdPrice <= 0n) throw new Refusal('zero price');
}

/** Sliding one-minute credit window for the Twelve Data REST API. */
export class Credits {
  private used: number[] = [];
  private readonly perMin: number;
  constructor(perMin: number) {
    this.perMin = perMin;
  }
  take(now = Date.now()): boolean {
    this.used = this.used.filter((t) => now - t < 60_000);
    if (this.used.length >= this.perMin) return false;
    this.used.push(now);
    return true;
  }
}

export interface FeedOptions {
  apiKey: string;
  baseUrl: string;
  wsUrl: string;
  wsEnabled: boolean;
  creditsPerMin: number;
  freshSec: number;
  assets: Asset[];
  log: (msg: string) => void;
}

/**
 * This signer's own view of the market: its own Twelve Data key, its own connection.
 * Nothing outside this process can put a price into it.
 */
export class Feed {
  private readonly cache = new Map<string, Quote>();
  private readonly inflight = new Map<string, Promise<Quote>>();
  private readonly credits: Credits;
  private ws?: WebSocket;
  private stopped = false;
  private readonly opts: FeedOptions;

  constructor(opts: FeedOptions) {
    this.opts = opts;
    this.credits = new Credits(opts.creditsPerMin);
  }

  start() {
    if (this.opts.wsEnabled) this.connect(1_000);
  }

  stop() {
    this.stopped = true;
    this.ws?.close();
  }

  /**
   * Latest quote, fetching over REST when the cached one is older than `freshSec`, or than
   * `maxAgeSec` when the caller needs a fresher one (the liquidation bot: reports must be <15 s old
   * when they reach the chain).
   */
  async quote(asset: Asset, maxAgeSec?: number): Promise<Quote> {
    const fresh = Math.min(this.opts.freshSec, maxAgeSec ?? this.opts.freshSec);
    const cached = this.cache.get(asset.code);
    if (cached && Date.now() - cached.receivedAt <= fresh * 1000) return cached;
    // a closed market won't reopen within the minute: don't spend a credit every few seconds asking
    if (cached && !cached.marketOpen && Date.now() - cached.receivedAt <= CLOSED_RECHECK_MS) return cached;
    const running = this.inflight.get(asset.code);
    if (running) return running;
    const p = this.fetchRest(asset).finally(() => this.inflight.delete(asset.code));
    this.inflight.set(asset.code, p);
    return p;
  }

  private async fetchRest(asset: Asset): Promise<Quote> {
    if (!this.credits.take()) throw new Refusal('price provider rate limit reached, retry shortly');
    const url = new URL('/quote', this.opts.baseUrl);
    url.searchParams.set('symbol', asset.symbol);
    let res: Response;
    try {
      // key in a header, never in the URL, so it cannot leak into logs
      res = await fetch(url, {
        headers: { Authorization: `apikey ${this.opts.apiKey}` },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new Refusal('price provider unreachable');
    }
    if (!res.ok) throw new Refusal(`price provider HTTP ${res.status}`);
    const body = await res.json().catch(() => undefined);
    const q = parseRestQuote(body, Date.now());
    if (!q) {
      const msg = (body as { message?: string } | undefined)?.message;
      throw new Refusal(msg ? `price provider: ${msg.slice(0, 120)}` : 'no price from provider');
    }
    this.cache.set(asset.code, q);
    return q;
  }

  private connect(backoff: number) {
    const url = new URL('/v1/quotes/price', this.opts.wsUrl);
    url.searchParams.set('apikey', this.opts.apiKey); // WebSocket cannot send headers. Never log `url`.
    const ws = new WebSocket(url);
    this.ws = ws;
    let beat: NodeJS.Timeout | undefined;
    ws.onopen = () => {
      backoff = 1_000;
      ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: this.opts.assets.map((a) => a.symbol).join(',') } }));
      beat = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"action":"heartbeat"}'), 10_000);
      this.opts.log('Twelve Data stream connected');
    };
    ws.onmessage = (ev) => {
      const m = parseWsPrice(String(ev.data), Date.now());
      if (!m) return;
      const asset = this.opts.assets.find((a) => a.symbol === m.symbol);
      if (asset) this.cache.set(asset.code, m.quote);
    };
    ws.onclose = () => {
      clearInterval(beat);
      if (this.stopped) return;
      this.opts.log(`Twelve Data stream closed, reconnecting in ${backoff / 1000}s`);
      setTimeout(() => this.connect(Math.min(backoff * 2, 30_000)), backoff);
    };
    ws.onerror = () => {};
  }
}
