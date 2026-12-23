import { Injectable, NotFoundException } from '@nestjs/common';
import type { Address } from 'viem';
import { formatUnits } from 'viem';
import { computePayout } from '../common/math.js';
import { serializeTrade } from '../common/serialize.js';
import { ChainService } from '../chain/chain.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PriceService } from '../price/price.service.js';

@Injectable()
export class TradesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chain: ChainService,
    private readonly prices: PriceService,
  ) {}

  async list(q: { wallet?: Address; status?: 'OPEN' | 'CLOSED' | 'REFUNDED' | 'LIQUIDATED'; asset?: string; limit: number; offset: number }) {
    const where = {
      chainId: this.chain.chain.id,
      engine: this.chain.engine.toLowerCase(),
      ...(q.wallet ? { wallet: q.wallet.toLowerCase() } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.asset ? { assetId: q.asset.toUpperCase() } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.trade.findMany({ where, orderBy: { openedAt: 'desc' }, take: q.limit, skip: q.offset }),
      this.prisma.trade.count({ where }),
    ]);
    return { total, trades: rows.map(serializeTrade) };
  }

  async get(tradeId: bigint) {
    const t = await this.prisma.trade.findUnique({
      where: { chainId_engine_tradeId: { chainId: this.chain.chain.id, engine: this.chain.engine.toLowerCase(), tradeId: tradeId.toString() } },
    });
    if (!t) throw new NotFoundException('Trade not found');
    return serializeTrade(t);
  }

  /** Open positions valued at the latest cached price, plus realized totals. */
  async portfolio(wallet: Address) {
    const chainId = this.chain.chain.id;
    const engine = this.chain.engine.toLowerCase();
    const w = wallet.toLowerCase();
    const [open, closedAgg, params, acfUsd] = await Promise.all([
      this.prisma.trade.findMany({ where: { chainId, engine, wallet: w, status: 'OPEN' }, orderBy: { openedAt: 'desc' } }),
      this.prisma.trade.aggregate({
        where: { chainId, engine, wallet: w, status: { in: ['CLOSED', 'REFUNDED', 'LIQUIDATED'] } },
        _sum: { pnl: true, pnlUsd: true },
        _count: true,
      }),
      this.chain.params(),
      this.chain.acfUsdPrice(),
    ]);

    let staked = 0n;
    let value = 0n;
    let pnlUsdTotal = 0n;
    const positions = open.map((t) => {
      const acfIn = BigInt(t.acfIn.toFixed(0));
      staked += acfIn;
      const tick = this.prices.latest(t.assetId);
      if (!tick || t.marginUsd == null) return { ...serializeTrade(t), current: null };
      const p = computePayout(
        BigInt(t.units.toFixed(0)),
        tick.usdPrice,
        BigInt(t.marginUsd.toFixed(0)),
        t.leverage,
        acfUsd,
        params.closeFeeBps,
      );
      value += p.payout;
      pnlUsdTotal += p.pnlUsd;
      const liq = t.liquidationUsd ? BigInt(t.liquidationUsd.toFixed(0)) : 0n;
      return {
        ...serializeTrade(t),
        current: {
          usdPrice: tick.usdPrice.toString(),
          valueUsd: p.valueUsd.toString(),
          equityUsd: p.equityUsd.toString(),
          unrealizedPnlUsd: p.pnlUsd.toString(),
          payoutIfClosed: p.payout.toString(),
          unrealizedPnl: (p.payout - acfIn).toString(),
          unrealizedPnlFormatted: formatUnits(p.payout - acfIn, 18),
          atRisk: liq > 0n && tick.usdPrice <= liq, // at or below the liquidation price
          priceAt: tick.tickAt.toISOString(),
        },
      };
    });

    const realized = closedAgg._sum.pnl?.toFixed(0) ?? '0';
    return {
      wallet,
      openCount: open.length,
      closedCount: closedAgg._count,
      openStaked: staked.toString(),
      openValueIfClosed: value.toString(),
      unrealizedPnl: (value - staked).toString(),
      unrealizedPnlUsd: pnlUsdTotal.toString(),
      realizedPnl: realized,
      realizedPnlUsd: closedAgg._sum.pnlUsd?.toFixed(0) ?? '0',
      positions,
    };
  }
}
