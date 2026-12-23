import type { Address, Hex } from 'viem';
import { STATUS_OPEN } from './abi.ts';

/** An open leveraged trade the bot watches. 1x trades are never liquidated, so they are not kept. */
export interface Watched {
  id: bigint;
  owner: Address;
  assetId: Hex;
  leverage: number;
  liquidationUsd: bigint; // asset/USD at or below which it can be liquidated
}

export interface ChainTrade {
  owner: Address;
  status: number;
  leverage: number;
  assetId: Hex;
  liquidationUsd: bigint;
}

/** The open leveraged trades, by id. Pure: no chain access, so it is unit-tested. */
export class Book {
  private readonly trades = new Map<bigint, Watched>();

  /** Add, update or drop a trade from its on-chain state. */
  apply(id: bigint, t: ChainTrade) {
    if (t.status === STATUS_OPEN && t.leverage > 1 && t.liquidationUsd > 0n) {
      this.trades.set(id, { id, owner: t.owner, assetId: t.assetId, leverage: t.leverage, liquidationUsd: t.liquidationUsd });
    } else {
      this.trades.delete(id);
    }
  }

  remove(id: bigint) {
    this.trades.delete(id);
  }

  get size() {
    return this.trades.size;
  }

  ids(): bigint[] {
    return [...this.trades.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** Assets that have at least one open leveraged trade. */
  assets(): Hex[] {
    return [...new Set([...this.trades.values()].map((t) => t.assetId))];
  }

  /** Trades on `assetId` the contract would liquidate at `usdPrice` (price at or below their level). */
  due(assetId: Hex, usdPrice: bigint): bigint[] {
    return [...this.trades.values()]
      .filter((t) => t.assetId === assetId && usdPrice <= t.liquidationUsd)
      .map((t) => t.id)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /** How far the price is above the nearest liquidation level on this asset, in basis points (for logs). */
  headroomBps(assetId: Hex, usdPrice: bigint): number | undefined {
    let nearest: bigint | undefined;
    for (const t of this.trades.values()) {
      if (t.assetId === assetId && (nearest === undefined || t.liquidationUsd > nearest)) nearest = t.liquidationUsd;
    }
    if (nearest === undefined || nearest === 0n) return undefined;
    return Number(((usdPrice - nearest) * 10_000n) / nearest);
  }
}
