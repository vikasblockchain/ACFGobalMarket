import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { parseUnits } from 'viem';
import { plainDecimal } from '../common/decimal.js';
import { AppConfig } from '../config/app-config.js';
import { PriceService } from './price.service.js';

const HEARTBEAT_MS = 10_000; // Twelve Data recommends a heartbeat about every 10s
const SILENCE_RECONNECT_MS = 90_000; // no message at all for this long -> reconnect
const MAX_BACKOFF_MS = 30_000;

export type StreamMsg =
  | { kind: 'price'; symbol: string; usdPrice: bigint; tickAt: Date }
  | { kind: 'subscribe'; ok: string[]; failed: string[] }
  | { kind: 'other' };

/** Pure parser for Twelve Data WebSocket messages (unit-tested). */
export function parseStreamMessage(raw: string): StreamMsg {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(raw);
  } catch {
    return { kind: 'other' };
  }
  if (d.event === 'price' && typeof d.symbol === 'string' && d.price != null) {
    const price = plainDecimal(d.price);
    if (!price) return { kind: 'other' };
    const ts = typeof d.timestamp === 'number' ? d.timestamp * 1000 : Date.now();
    return { kind: 'price', symbol: d.symbol, usdPrice: parseUnits(price, 18), tickAt: new Date(ts) };
  }
  if (d.event === 'subscribe-status') {
    const syms = (v: unknown) => (Array.isArray(v) ? v.map((x) => String((x as { symbol: string }).symbol)) : []);
    return { kind: 'subscribe', ok: syms(d.success), failed: syms(d.fails) };
  }
  return { kind: 'other' };
}

/**
 * One WebSocket connection to Twelve Data streaming all enabled symbols.
 * Twelve Data allows few connections per API key, so only this service connects;
 * users get prices from our own socket.io gateway.
 */
@Injectable()
export class TwelveDataStream implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(TwelveDataStream.name);
  private ws?: WebSocket;
  private heartbeat?: NodeJS.Timeout;
  private watchdog?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private backoff = 1_000;
  private stopped = false;
  private lastMessageAt = 0;

  constructor(
    private readonly cfg: AppConfig,
    private readonly prices: PriceService,
  ) {}

  onApplicationBootstrap() {
    if (!this.cfg.get('TWELVEDATA_WS_ENABLED')) {
      this.log.log('Twelve Data WebSocket disabled; using REST polling only');
      return;
    }
    this.connect();
  }

  onModuleDestroy() {
    this.stopped = true;
    this.cleanup();
    this.ws?.close();
  }

  private connect() {
    const url = new URL('/v1/quotes/price', this.cfg.get('TWELVEDATA_WS_URL'));
    // Browser-style WebSocket can't send headers, so the key goes in the query. Never log `url`.
    url.searchParams.set('apikey', this.cfg.get('TWELVEDATA_API_KEY'));
    const symbols = this.prices.assets.map((a) => a.tdSymbol);

    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.backoff = 1_000;
      this.lastMessageAt = Date.now();
      ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: symbols.join(',') } }));
      this.heartbeat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'heartbeat' }));
      }, HEARTBEAT_MS);
      this.watchdog = setInterval(() => {
        if (Date.now() - this.lastMessageAt > SILENCE_RECONNECT_MS) {
          this.log.warn('Twelve Data stream silent, reconnecting');
          ws.close();
        }
      }, 15_000);
      this.prices.setStream({ connected: true, since: new Date() });
      this.log.log(`Twelve Data stream connected, subscribing ${symbols.join(', ')}`);
    };

    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      const msg = parseStreamMessage(String(ev.data));
      if (msg.kind === 'price') {
        const asset = this.prices.assets.find((a) => a.tdSymbol === msg.symbol);
        if (asset) this.prices.ingestStream(asset.code, msg.usdPrice, msg.tickAt);
      } else if (msg.kind === 'subscribe') {
        this.prices.setStream({ subscribed: msg.ok, failed: msg.failed });
        if (msg.failed.length) {
          this.log.warn(`Not available on this Twelve Data plan via WebSocket: ${msg.failed.join(', ')} (REST fallback)`);
        }
      }
    };

    ws.onerror = () => this.log.warn('Twelve Data stream error');

    ws.onclose = (ev) => {
      this.cleanup();
      this.prices.setStream({ connected: false });
      if (this.stopped) return;
      this.log.warn(`Twelve Data stream closed (${ev.code}); reconnecting in ${this.backoff / 1000}s`);
      this.reconnectTimer = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    };
  }

  private cleanup() {
    clearInterval(this.heartbeat);
    clearInterval(this.watchdog);
    clearTimeout(this.reconnectTimer);
  }
}
