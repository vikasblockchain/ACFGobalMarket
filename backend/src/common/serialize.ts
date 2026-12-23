import type { Order, Trade } from '@prisma/client';
import type { Prisma } from '@prisma/client';

/** Decimal(78,0) -> plain integer string (Decimal#toString would switch to exponent notation). */
export const dec = (d: Prisma.Decimal | null | undefined): string | null => (d == null ? null : d.toFixed(0));

export const serializeOrder = (o: Order) => ({
  id: o.id,
  type: o.type,
  wallet: o.wallet,
  asset: o.assetId,
  tradeId: dec(o.tradeId),
  acfIn: dec(o.acfIn),
  maxEntryPrice: dec(o.maxEntryPrice),
  minPayout: dec(o.minPayout),
  nonce: dec(o.nonce),
  deadline: o.deadline.toISOString(),
  status: o.status,
  failReason: o.failReason,
  execUsdPrice: dec(o.execUsdPrice),
  txHash: o.txHash,
  createdAt: o.createdAt.toISOString(),
  updatedAt: o.updatedAt.toISOString(),
});

export const serializeTrade = (t: Trade) => ({
  tradeId: dec(t.tradeId),
  wallet: t.wallet,
  asset: t.assetId,
  status: t.status,
  acfIn: dec(t.acfIn),
  leverage: t.leverage,
  margin: dec(t.margin),
  marginUsd: dec(t.marginUsd),
  units: dec(t.units),
  liquidationUsd: dec(t.liquidationUsd),
  entryAcfUsd: dec(t.entryAcfUsd),
  entryPrice: dec(t.entryPrice),
  entryUsd: dec(t.entryUsd),
  maxPayout: dec(t.maxPayout),
  openFee: dec(t.openFee),
  execFeeOpen: dec(t.execFeeOpen),
  openTx: t.openTx,
  openBlock: t.openBlock.toString(),
  openedAt: t.openedAt.toISOString(),
  exitPrice: dec(t.exitPrice),
  exitUsd: dec(t.exitUsd),
  payout: dec(t.payout),
  pnl: dec(t.pnl),
  pnlUsd: dec(t.pnlUsd),
  exitAcfUsd: dec(t.exitAcfUsd),
  liquidator: t.liquidator,
  closeFee: dec(t.closeFee),
  execFeeClose: dec(t.execFeeClose),
  closeTx: t.closeTx,
  closeBlock: t.closeBlock?.toString() ?? null,
  closedAt: t.closedAt?.toISOString() ?? null,
});
