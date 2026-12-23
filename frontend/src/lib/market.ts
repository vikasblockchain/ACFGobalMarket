import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, type AppConfig, type Price, type StreamStatus } from './api';
import { API_URL } from './env';
import { usePoll } from './hooks';

export interface Point { usd: number; at: number }

export interface Market {
  prices: Record<string, Price>;
  series: Record<string, Point[]>;
  flash: Record<string, 'up' | 'down' | undefined>;
  live: boolean;
  acfUsd: bigint;
  credits?: { minute: number; day: number };
  pollIntervalSec?: number;
  stream?: StreamStatus;
  /** Enabled markets the backend has no price source for (not on the data plan). */
  unavailable: string[];
}

export const usdNum = (v: string | bigint) => Number(BigInt(v) / 10n ** 12n) / 1e6;

const DAY_MS = 86_400_000;
/** The last 24 hours of a series (it may hold more, e.g. after the backend ran for days). */
export const last24h = (pts: Point[]) => {
  const from = pts.length ? pts[pts.length - 1].at - DAY_MS : 0;
  return pts.filter((p) => p.at >= from);
};

/** Change over the last 24h of a series (or less, if it covers less). */
export function seriesChange(all: Point[] | undefined) {
  const pts = all ? last24h(all) : [];
  if (pts.length < 2) return undefined;
  const first = pts[0].usd, last = pts[pts.length - 1].usd;
  return { abs: last - first, pct: ((last - first) / first) * 100, high: Math.max(...pts.map((p) => p.usd)), low: Math.min(...pts.map((p) => p.usd)) };
}

/** Live prices (WebSocket push + REST every 10s) and a rolling price series per asset. */
export function useMarket(cfg: AppConfig): Market {
  const [prices, setPrices] = useState<Record<string, Price>>({});
  const [series, setSeries] = useState<Record<string, Point[]>>({});
  const [flash, setFlash] = useState<Record<string, 'up' | 'down' | undefined>>({});
  const [live, setLive] = useState(false);
  const rest = usePoll(api.prices, 10_000);

  useEffect(() => {
    if (rest.data) setPrices((p) => ({ ...p, ...Object.fromEntries(rest.data!.prices.map((x) => [x.asset, x])) }));
  }, [rest.data]);

  useEffect(() => {
    const s = io(`${API_URL}/prices`, { transports: ['websocket'] });
    s.on('connect', () => setLive(true));
    s.on('disconnect', () => setLive(false));
    s.on('price', (t: Price) => setPrices((p) => ({ ...p, [t.asset]: t })));
    return () => void s.disconnect();
  }, []);

  // seed every market's series in ONE request (one per market would trip the API's rate limit); retry with backoff
  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const load = (attempt = 0) =>
      api.sparklines().then((all) => {
        if (!alive) return;
        setSeries((s) => {
          const next = { ...s };
          for (const a of cfg.assets) {
            const h = all[a.code] ?? [];
            const seeded = h.map((x) => ({ usd: usdNum(x.usdPrice), at: Date.parse(x.fetchedAt) }));
            const tail = (s[a.code] ?? []).filter((p) => p.at > (seeded[seeded.length - 1]?.at ?? 0));
            next[a.code] = [...seeded, ...tail];
          }
          return next;
        });
      }).catch(() => {
        if (alive && attempt < 6) timers.push(setTimeout(() => load(attempt + 1), 4_000 * (attempt + 1)));
      });
    load();
    return () => {
      alive = false;
      timers.forEach(clearTimeout);
    };
  }, [cfg.assets]);

  // append live ticks and flash on change
  const seen = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const [code, p] of Object.entries(prices)) {
      const key = p.fetchedAt + p.usdPrice;
      if (seen.current[code] === key) continue;
      seen.current[code] = key;
      const usd = usdNum(p.usdPrice);
      const at = Date.parse(p.fetchedAt);
      setSeries((s) => {
        const prev = s[code] ?? [];
        const last = prev[prev.length - 1];
        if (last && last.at >= at) return s;
        if (last && last.usd !== usd) {
          const dir = usd > last.usd ? 'up' : 'down';
          setFlash((f) => ({ ...f, [code]: dir }));
          setTimeout(() => setFlash((f) => (f[code] === dir ? { ...f, [code]: undefined } : f)), 900);
        }
        return { ...s, [code]: [...prev, { usd, at }].slice(-1500) };
      });
    }
  }, [prices]);

  return {
    prices, series, flash, live,
    acfUsd: BigInt(rest.data?.acfUsdPrice ?? cfg.acfUsdPrice),
    credits: rest.data?.credits,
    pollIntervalSec: rest.data?.pollIntervalSec,
    stream: rest.data?.stream,
    unavailable: rest.data?.unavailable?.map((u) => u.asset) ?? [],
  };
}

/** How much time a series covers, for labels: "42m", "15h", "3d". */
export function spanLabel(all?: Point[]) {
  const pts = all ? last24h(all) : [];
  if (pts.length < 2) return '';
  const ms = pts[pts.length - 1].at - pts[0].at;
  const h = ms / 3_600_000;
  return h >= 48 ? `${Math.round(h / 24)}d` : h >= 1 ? `${Math.round(h)}h` : `${Math.max(1, Math.round(ms / 60_000))}m`;
}
