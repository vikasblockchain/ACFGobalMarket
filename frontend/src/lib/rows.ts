import { useMemo } from 'react';
import type { Price } from './api';
import { useApp } from './app';
import { assetInfo, shortName, type AssetGroup, type AssetInfo } from './assets';
import { seriesChange, usdNum } from './market';

export interface MarketRow {
  code: string;
  ai: AssetInfo;
  name: string;
  price?: Price;
  usd?: number;
  pct?: number;
  high?: number;
  low?: number;
  /** Open interest in ACF (number) and its cap usage in %. */
  oi: number;
  noFeed: boolean;
  open: boolean;
}

export const GROUPS: ('All' | 'Favorites' | AssetGroup)[] = ['All', 'Favorites', 'Metals', 'Energy', 'Forex', 'Crypto'];

/** One row per listed market with live price, change over the loaded history and open interest. */
export function useMarketRows(): MarketRow[] {
  const { cfg, m, stats } = useApp();
  return useMemo(() => {
    const oi = new Map(stats?.exposure.map((e) => [e.asset, e]) ?? []);
    return cfg.assets.map((a) => {
      const price = m.prices[a.code];
      const ch = seriesChange(m.series[a.code]);
      const ex = oi.get(a.code);
      const o = ex ? usdNum(ex.oi) : 0;
      return {
        code: a.code, ai: assetInfo(a.code), name: shortName(a.code), price,
        usd: price ? usdNum(price.usdPrice) : undefined,
        pct: ch?.pct, high: ch?.high, low: ch?.low,
        oi: o,
        noFeed: !price && m.unavailable.includes(a.code),
        open: !!price?.marketOpen,
      };
    });
  }, [cfg.assets, m.prices, m.series, m.unavailable, stats]);
}

export function filterRows(rows: MarketRow[], group: (typeof GROUPS)[number], q: string, favs: string[]) {
  const needle = q.trim().toLowerCase();
  return rows
    .filter((r) => group === 'All' || (group === 'Favorites' ? favs.includes(r.code) : r.ai.group === group))
    .filter((r) => !needle || [r.code, r.ai.pair, r.ai.name].some((s) => s.toLowerCase().includes(needle)));
}
