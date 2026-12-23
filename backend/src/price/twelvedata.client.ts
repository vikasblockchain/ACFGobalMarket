import { Injectable, Logger } from '@nestjs/common';
import { parseUnits } from 'viem';
import { plainDecimal } from '../common/decimal.js';
import { AppConfig } from '../config/app-config.js';

export interface RawQuote {
  symbol: string;
  usdPrice: bigint; // 18 decimals
  priceStr: string;
  tickAt: Date; // time of the market quote
  marketOpen: boolean;
}

export class TwelveDataError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** One OHLC candle; prices 18 decimals. */
export interface RawCandle {
  openTime: Date; // UTC
  open: bigint;
  high: bigint;
  low: bigint;
  close: bigint;
}

const DEC = /^\d+(\.\d+)?$/;

/** Parses a /time_series body (requested with timezone=UTC). Returns candles oldest first. */
export function parseTimeSeries(body: unknown): RawCandle[] {
  const b = body as { status?: string; message?: string; code?: number; values?: Record<string, string>[] };
  if (b?.status === 'error') throw new TwelveDataError(b.message ?? 'error', b.code);
  const out: RawCandle[] = [];
  for (const v of b?.values ?? []) {
    if (![v.open, v.high, v.low, v.close].every((x) => typeof x === 'string' && DEC.test(x))) continue;
    if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(v.datetime ?? '')) continue;
    const openTime = new Date(v.datetime.length === 10 ? `${v.datetime}T00:00:00Z` : `${v.datetime.replace(' ', 'T')}Z`);
    out.push({
      openTime,
      open: parseUnits(v.open, 18),
      high: parseUnits(v.high, 18),
      low: parseUnits(v.low, 18),
      close: parseUnits(v.close, 18),
    });
  }
  return out.sort((a, b) => a.openTime.getTime() - b.openTime.getTime());
}

interface TdQuote {
  symbol?: string;
  close?: string;
  last_quote_at?: number;
  timestamp?: number;
  is_market_open?: boolean;
  code?: number;
  message?: string;
  status?: string;
}

/**
 * Minimal Twelve Data REST client.
 * The API key is sent in the Authorization header, so it never appears in URLs or logs.
 * Uses /quote (not /price) because it also returns the quote time and market state.
 */
@Injectable()
export class TwelveDataClient {
  private readonly log = new Logger(TwelveDataClient.name);

  constructor(private readonly cfg: AppConfig) {}

  /** Historical OHLC candles (1 credit per call, up to 5000 candles). */
  async timeSeries(symbol: string, interval: string, outputsize: number): Promise<RawCandle[]> {
    const url = new URL('/time_series', this.cfg.get('TWELVEDATA_BASE_URL'));
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('interval', interval);
    url.searchParams.set('outputsize', String(outputsize));
    url.searchParams.set('timezone', 'UTC');
    const res = await fetch(url, {
      headers: { Authorization: `apikey ${this.cfg.get('TWELVEDATA_API_KEY')}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new TwelveDataError(`HTTP ${res.status}`, res.status);
    return parseTimeSeries(await res.json());
  }

  /** Returns quotes keyed by symbol. Symbols that fail are returned in `errors`. */
  async quotes(symbols: string[]): Promise<{ quotes: Map<string, RawQuote>; errors: Map<string, string> }> {
    const url = new URL('/quote', this.cfg.get('TWELVEDATA_BASE_URL'));
    url.searchParams.set('symbol', symbols.join(','));

    const res = await fetch(url, {
      headers: { Authorization: `apikey ${this.cfg.get('TWELVEDATA_API_KEY')}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new TwelveDataError(`HTTP ${res.status}`, res.status);
    const body = (await res.json()) as TdQuote | Record<string, TdQuote>;

    // single symbol -> flat object; several -> keyed by symbol
    const entries: [string, TdQuote][] =
      symbols.length === 1 ? [[symbols[0], body as TdQuote]] : Object.entries(body as Record<string, TdQuote>);

    if (symbols.length === 1 && (body as TdQuote).status === 'error') {
      throw new TwelveDataError((body as TdQuote).message ?? 'error', (body as TdQuote).code);
    }

    const quotes = new Map<string, RawQuote>();
    const errors = new Map<string, string>();
    for (const [sym, q] of entries) {
      if (q.status === 'error' || !q.close) {
        errors.set(sym, q.message ?? 'no price');
        continue;
      }
      const close = plainDecimal(q.close);
      if (!close) {
        errors.set(sym, 'unreadable price');
        continue;
      }
      const ts = q.last_quote_at ?? q.timestamp;
      if (!ts) {
        errors.set(sym, 'no timestamp');
        continue;
      }
      quotes.set(sym, {
        symbol: sym,
        priceStr: q.close,
        usdPrice: parseUnits(close, 18),
        tickAt: new Date(ts * 1000),
        marketOpen: q.is_market_open === true,
      });
    }
    if (errors.size) this.log.warn(`Twelve Data errors: ${[...errors].map(([s, m]) => `${s}: ${m}`).join('; ')}`);
    return { quotes, errors };
  }
}
