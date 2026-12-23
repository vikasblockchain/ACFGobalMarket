/** A trade as TradingEngine.getTrade returns it (status: 0 none, 1 open, 2 closed). */
export interface ChainTrade {
  owner: string;
  status: number;
  openedAt: bigint;
  assetId: string;
  acfIn: bigint;
  units: bigint;
  leverage: number;
  marginUsd: bigint;
  entryUsd: bigint;
  liquidationUsd: bigint;
}

export interface OpenPosition {
  tradeId: string;
  owner: string;
  asset: string;
  stakeAcf: string; // 18-decimal integer strings
  units: string;
  leverage: number;
  marginUsd: string;
  entryUsd: string;
  liquidationUsd: string; // 0 for 1x (never liquidated)
  openedAt: string; // ISO time
}

export interface PositionsExport {
  engine: string;
  chainId: number;
  block: string;
  takenAt: string;
  tradesScanned: number;
  open: OpenPosition[];
  byOwner: { owner: string; openTrades: number; totalStakeAcf: string }[];
  totalStakeAcf: string;
}

/**
 * Every open position, read from the chain (trade ids 1 .. nextTradeId-1). Needs no backend or
 * database: this is what you rely on if both are lost.
 */
export async function exportOpenPositions(opts: {
  engine: string;
  chainId: number;
  block: bigint;
  nextTradeId: bigint;
  getTrade: (id: bigint) => Promise<ChainTrade>;
  /** assetId (bytes32) -> code such as "XAU"; unknown ids are kept as the raw id. */
  assetCodes?: Record<string, string>;
  batch?: number;
}): Promise<PositionsExport> {
  const codes = Object.fromEntries(Object.entries(opts.assetCodes ?? {}).map(([id, c]) => [id.toLowerCase(), c]));
  const codeOf = (assetId: string) => codes[assetId.toLowerCase()] ?? assetId;
  const open: OpenPosition[] = [];
  const batch = BigInt(opts.batch ?? 50);
  for (let start = 1n; start < opts.nextTradeId; start += batch) {
    const ids: bigint[] = [];
    for (let id = start; id < start + batch && id < opts.nextTradeId; id++) ids.push(id);
    const trades = await Promise.all(ids.map((id) => opts.getTrade(id)));
    trades.forEach((t, i) => {
      if (t.status !== 1) return;
      open.push({
        tradeId: ids[i].toString(),
        owner: t.owner.toLowerCase(),
        asset: codeOf(t.assetId),
        stakeAcf: t.acfIn.toString(),
        units: t.units.toString(),
        leverage: Number(t.leverage),
        marginUsd: t.marginUsd.toString(),
        entryUsd: t.entryUsd.toString(),
        liquidationUsd: t.liquidationUsd.toString(),
        openedAt: new Date(Number(t.openedAt) * 1000).toISOString(),
      });
    });
  }

  const owners = new Map<string, { n: number; stake: bigint }>();
  let total = 0n;
  for (const p of open) {
    const o = owners.get(p.owner) ?? { n: 0, stake: 0n };
    o.n++;
    o.stake += BigInt(p.stakeAcf);
    owners.set(p.owner, o);
    total += BigInt(p.stakeAcf);
  }
  return {
    engine: opts.engine,
    chainId: opts.chainId,
    block: opts.block.toString(),
    takenAt: new Date().toISOString(),
    tradesScanned: Number(opts.nextTradeId - 1n),
    open,
    byOwner: [...owners].map(([owner, o]) => ({ owner, openTrades: o.n, totalStakeAcf: o.stake.toString() })),
    totalStakeAcf: total.toString(),
  };
}
