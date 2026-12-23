import { API_URL } from './env';

export interface AppConfig {
  chainId: number;
  contracts: { tradingEngine: `0x${string}`; treasury: `0x${string}`; acf: `0x${string}` };
  assets: { code: string; assetId: `0x${string}`; symbol: string }[];
  params: {
    openFeeBps: number; closeFeeBps: number; minHoldTime: number;
  };
  /** 1x always; lowLeverage below highLeverageFrom ACF (wei string); highLeverage at or above it. */
  leverage: { highLeverageFrom: string; lowLeverage: number; highLeverage: number; liquidationLossBps: number };
  acfUsdPrice: string;
}

export interface Price {
  asset: string; usdPrice: string; usdPriceFormatted: string; acfPrice?: string;
  tickAt: string; fetchedAt: string; marketOpen: boolean; source?: 'ws' | 'rest';
}

export interface StreamStatus { connected: boolean; subscribed: string[]; failed: string[]; messages: number }

export interface Order {
  id: string; type: 'OPEN' | 'CLOSE'; wallet: string; asset: string | null; tradeId: string | null;
  acfIn: string | null; maxEntryPrice: string | null; minPayout: string | null; nonce: string; deadline: string;
  status: 'PENDING' | 'PROCESSING' | 'SUBMITTED' | 'EXECUTED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';
  failReason: string | null; execUsdPrice: string | null; txHash: string | null; createdAt: string; updatedAt: string;
}

export interface Trade {
  tradeId: string; wallet: string; asset: string; status: 'OPEN' | 'CLOSED' | 'REFUNDED' | 'LIQUIDATED';
  acfIn: string; units: string; leverage: number; margin: string | null; marginUsd: string | null;
  liquidationUsd: string | null; entryAcfUsd: string | null; exitAcfUsd: string | null; pnlUsd: string | null;
  liquidator: string | null; entryPrice: string; entryUsd: string; maxPayout: string; openFee: string;
  execFeeOpen: string; openTx: string; openedAt: string; exitPrice: string | null; exitUsd: string | null;
  payout: string | null; pnl: string | null; closeFee: string | null; execFeeClose: string | null;
  closeTx: string | null; closedAt: string | null;
}

export interface Position extends Trade {
  current: {
    usdPrice: string; valueUsd: string; equityUsd: string; unrealizedPnlUsd: string;
    payoutIfClosed: string; unrealizedPnl: string; atRisk: boolean; priceAt: string;
  } | null;
}

export interface Portfolio {
  openCount: number; closedCount: number; openStaked: string; openValueIfClosed: string;
  unrealizedPnl: string; realizedPnl: string; unrealizedPnlUsd: string; realizedPnlUsd: string; positions: Position[];
}

export interface Stats {
  paused: boolean;
  treasury: { balance: string; balanceFormatted?: string };
  quoteSigner: { address: string; slot: 0 | 1 | null };
  quoteSigners: { slot0: string; slot1: string } | null;
  /** Per asset: listed for new buys, and total ACF open in it (no limit). */
  exposure: { asset: string; tradable: boolean; oi: string }[];
  liquidators: { slot0: string; slot1: string };
  tradesLiquidated: number;
  priceCredits: { minute: number; day: number };
  indexer: { lastBlock: string | null; finality: 'finalized' | 'confirmations' };
}

export interface FlowEvent {
  seq: number; at: string; orderId?: string;
  layer: 'wallet' | 'api' | 'db' | 'executor' | 'price' | 'chain' | 'indexer';
  title: string; ok?: boolean; data?: unknown;
}
export interface TableData { name: string; columns: { name: string; type: string }[]; rows: Record<string, string | null>[] }

/** A signed quote: everything the user's wallet needs to send TradingEngine.open / close. */
export interface Quote {
  /** Links the data-flow steps only. Nothing is saved until the transaction is in a final block. */
  quoteId: string;
  tx: {
    to: `0x${string}`;
    functionName: 'open' | 'close';
    quote: Record<string, string>;
    quoteSignature: `0x${string}`;
    prices: { usdPrice: string; observedAt: string; signature: `0x${string}` }[];
    /** Slippage guards suggested by the backend (0.5%): open uses maxEntryPrice, close minPayout. */
    maxEntryPrice?: string;
    minPayout?: string;
  };
  /**
   * open: leverage, usdPrice, acfUsdPrice, fee, margin, marginUsd, positionUsd, units, liquidationUsd.
   * close: leverage, usdPrice, acfUsdPrice, entryUsd, valueUsd, equityUsd, pnlUsd, payout, fee, pnl.
   */
  preview: Record<string, string>;
  expiresAt: string;
}

export class ApiError extends Error {}

async function req<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(API_URL + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = json.message;
    const issues = json.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join(', ');
    throw new ApiError(issues ? `${m}: ${issues}` : Array.isArray(m) ? m.join(', ') : (m ?? `HTTP ${res.status}`));
  }
  return json as T;
}

/** OHLC candle from the API: open time in unix seconds (UTC), prices as decimal strings ("3674.17"). */
export interface ApiCandle { t: number; o: string; h: string; l: string; c: string }

export const api = {
  config: () => req<AppConfig>('/config'),
  prices: () => req<{ acfUsdPrice: string; prices: Price[]; credits: { minute: number; day: number }; pollIntervalSec: number; stream: StreamStatus; unavailable?: { asset: string; reason: string }[] }>('/prices'),
  candles: (asset: string, interval: string, since?: number) =>
    req<{ candles: ApiCandle[]; seconds: number; updatedAt: string | null; note?: string }>(
      `/prices/${asset}/candles?interval=${interval}${since ? `&since=${since}` : ''}`,
    ),
  history: (asset: string) => req<{ usdPrice: string; tickAt: string; fetchedAt: string }[]>(`/prices/${asset}/history?limit=1000`),
  /** Every market's sparkline in one request. */
  sparklines: () => req<Record<string, { usdPrice: string; tickAt: string; fetchedAt: string }[]>>('/prices/sparklines?limit=1000'),
  stats: () => req<Stats>('/stats'),
  portfolio: (w: string) => req<Portfolio>(`/portfolio/${w}`),
  trades: (w: string) => req<{ total: number; trades: Trade[] }>(`/trades?wallet=${w}&limit=50`),
  orders: (w: string) => req<Order[]>(`/orders?wallet=${w}&limit=30`),
  order: (id: string) => req<Order>(`/orders/${id}`),
  quoteOpen: (trader: string, assetId: string, acfIn: bigint, leverage: number) =>
    req<Quote>('/orders/open', { trader, assetId, acfIn, leverage }),
  quoteClose: (trader: string, tradeId: string) => req<Quote>('/orders/close', { trader, tradeId }),
  devFlow: () => req<FlowEvent[]>('/dev/flow'),
  devTables: () => req<{ name: string; rows: number }[]>('/dev/tables'),
  devTable: (name: string) => req<TableData>(`/dev/tables/${name}?limit=50`),
};
