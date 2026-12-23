import { describe, expect, it } from 'vitest';
import { ALL_ASSETS } from '../common/assets.js';
import { exportOpenPositions, type ChainTrade } from './positions-export.js';

const e18 = 10n ** 18n;
const trade = (owner: string, status: number, asset: string, stake: bigint): ChainTrade => ({
  owner, status, openedAt: 1_766_000_000n, assetId: ALL_ASSETS[asset].id, acfIn: stake * e18, units: 1n, leverage: 1, marginUsd: stake * e18, entryUsd: 4000n * e18, liquidationUsd: 0n,
});

describe('exportOpenPositions', () => {
  const A = '0xAAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa';
  const B = '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB';
  const chain: Record<string, ChainTrade> = {
    1: trade(A, 1, 'XAU', 1100n),
    2: trade(A, 2, 'XAU', 500n), // closed: not exported
    3: trade(B, 1, 'EUR', 250n),
    4: trade(A, 1, 'XAG', 400n),
  };
  const run = (batch = 50) =>
    exportOpenPositions({
      engine: '0xengine', chainId: 137, block: 123n, nextTradeId: 5n, batch,
      assetCodes: Object.fromEntries(Object.values(ALL_ASSETS).map((a) => [a.id, a.code])),
      getTrade: async (id) => chain[id.toString()],
    });

  it('exports only open positions, with owner, asset, stake and units', async () => {
    const r = await run();
    expect(r.tradesScanned).toBe(4);
    expect(r.open.map((p) => [p.tradeId, p.asset])).toEqual([['1', 'XAU'], ['3', 'EUR'], ['4', 'XAG']]);
    expect(r.open[0]).toMatchObject({ owner: A.toLowerCase(), stakeAcf: (1100n * e18).toString(), units: '1' });
  });

  it('totals per owner and overall', async () => {
    const r = await run();
    expect(r.byOwner).toEqual([
      { owner: A.toLowerCase(), openTrades: 2, totalStakeAcf: (1500n * e18).toString() },
      { owner: B.toLowerCase(), openTrades: 1, totalStakeAcf: (250n * e18).toString() },
    ]);
    expect(r.totalStakeAcf).toBe((1750n * e18).toString());
  });

  it('same result whatever the batch size', async () => {
    expect((await run(1)).open).toEqual((await run(50)).open);
  });

  it('unknown asset ids are kept as the raw id', async () => {
    const r = await exportOpenPositions({ engine: 'e', chainId: 1, block: 1n, nextTradeId: 2n, getTrade: async () => chain['1'] });
    expect(r.open[0].asset).toBe(ALL_ASSETS.XAU.id);
  });

  it('no trades yet', async () => {
    const r = await exportOpenPositions({ engine: 'e', chainId: 1, block: 1n, nextTradeId: 1n, getTrade: async () => { throw new Error('no'); } });
    expect(r.open).toEqual([]);
    expect(r.totalStakeAcf).toBe('0');
  });
});
