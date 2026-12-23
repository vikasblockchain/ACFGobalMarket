import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Address, Hash } from 'viem';
import { assetById } from '../common/assets.js';
import { AppConfig } from '../config/app-config.js';
import { ChainService } from '../chain/chain.service.js';
import { tradingEngineAbi, treasuryAbi } from '../chain/abis.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FlowService, type FlowEvent } from '../flow/flow.service.js';

interface EventLog {
  eventName: string;
  args: Record<string, unknown>;
  address: Address;
  transactionHash: Hash;
  logIndex: number;
  blockNumber: bigint;
}

type Pending = Omit<FlowEvent, 'seq' | 'at'>[];
type Tx = Prisma.TransactionClient;

const MAX_RANGE = 2_000n;
const ENGINE_EVENTS = ['TradeOpened', 'TradeClosed', 'TradeLiquidated', 'TradeRefunded', 'NonceCancelled'];
const TREASURY_EVENTS = ['Funded', 'Withdrawn', 'StakeReceived', 'Paid'];
const PAY_KIND: Record<number, string> = { 1: 'PAID_SELL', 2: 'PAID_REFUND', 3: 'PAID_ADMIN_REFUND' };

/**
 * Reads TradingEngine and Treasury events and projects them into Postgres.
 * - Only reads FINALISED blocks (or, on a local chain, blocks INDEXER_CONFIRMATIONS deep). A trade
 *   the user rejected in their wallet never reaches a block, so it never reaches the database.
 * - Idempotent: events are keyed by (chain_id, tx_hash, log_index); trades are upserted.
 * - Each batch + cursor update is one DB transaction, so a crash never skips or half-applies a range.
 */
@Injectable()
export class IndexerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(IndexerService.name);
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly blockTimes = new Map<bigint, Date>();

  constructor(
    private readonly cfg: AppConfig,
    private readonly chain: ChainService,
    private readonly prisma: PrismaService,
    private readonly flow: FlowService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), this.cfg.get('INDEXER_POLL_MS'));
    void this.tick();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async status() {
    const s = await this.prisma.indexerState.findUnique({ where: { chainId_engine: this.stateKey() } });
    return { lastBlock: s?.lastBlock.toString() ?? null, finality: this.cfg.get('INDEXER_FINALITY') };
  }

  /** Indexer progress is per engine: a redeployed engine is read from its own deploy block. */
  private stateKey() {
    return { chainId: this.chain.chain.id, engine: this.chain.engine.toLowerCase() };
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      // catch up in chunks until we reach the safe head
      while (await this.step()) {
        /* keep going */
      }
    } catch (e) {
      this.log.error(`Indexer error: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** The newest block that can no longer be reorganised away. */
  private async safeHead(): Promise<bigint> {
    if (this.cfg.get('INDEXER_FINALITY') === 'finalized') {
      const b = await this.chain.publicClient.getBlock({ blockTag: 'finalized' });
      return b.number;
    }
    const head = await this.chain.publicClient.getBlockNumber();
    return head - BigInt(this.cfg.get('INDEXER_CONFIRMATIONS'));
  }

  /** Processes one block range. Returns true if more ranges remain. */
  private async step(): Promise<boolean> {
    const chainId = this.chain.chain.id;
    const key = this.stateKey();
    const state = await this.prisma.indexerState.findUnique({ where: { chainId_engine: key } });
    const from = state ? state.lastBlock + 1n : this.cfg.get('INDEXER_START_BLOCK');
    const safeHead = await this.safeHead();
    if (safeHead < from) return false;
    const to = from + MAX_RANGE - 1n < safeHead ? from + MAX_RANGE - 1n : safeHead;

    const treasury = await this.chain.currentTreasury();
    const [engineLogs, treasuryLogs] = await Promise.all([
      this.chain.publicClient.getContractEvents({ address: this.chain.engine, abi: tradingEngineAbi, fromBlock: from, toBlock: to }),
      this.chain.publicClient.getContractEvents({ address: treasury, abi: treasuryAbi, fromBlock: from, toBlock: to }),
    ]);
    const relevant = [
      ...(engineLogs as unknown as EventLog[]).filter((l) => ENGINE_EVENTS.includes(l.eventName)),
      ...(treasuryLogs as unknown as EventLog[]).filter((l) => TREASURY_EVENTS.includes(l.eventName)),
    ].sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
    const times = await this.loadBlockTimes(relevant);

    const pending: Pending = [];
    await this.prisma.$transaction(async (tx) => {
      for (const l of relevant) await this.apply(tx, l, times.get(l.blockNumber)!, pending);
      await tx.indexerState.upsert({
        where: { chainId_engine: key },
        create: { ...key, lastBlock: to },
        update: { lastBlock: to },
      });
    });
    // announce only after the DB transaction committed
    const touched = new Set(pending.map((p) => p.orderId).filter(Boolean));
    for (const p of pending) this.flow.emit(p);
    for (const id of touched) {
      this.flow.emit({ orderId: id, layer: 'db', title: `UPDATE indexer_state SET last_block = ${to} (committed in one DB transaction)` });
    }
    if (relevant.length) this.log.log(`Indexed ${relevant.length} events in blocks ${from}-${to}`);
    return to < safeHead;
  }

  private async loadBlockTimes(logs: EventLog[]) {
    const out = new Map<bigint, Date>();
    for (const bn of new Set(logs.map((l) => l.blockNumber))) {
      let t = this.blockTimes.get(bn);
      if (!t) {
        const b = await this.chain.publicClient.getBlock({ blockNumber: bn });
        t = new Date(Number(b.timestamp) * 1000);
        this.blockTimes.set(bn, t);
        if (this.blockTimes.size > 1_000) this.blockTimes.clear();
      }
      out.set(bn, t);
    }
    return out;
  }

  private async apply(tx: Tx, l: EventLog, at: Date, pending: Pending) {
    const chainId = this.chain.chain.id;
    const inserted = await tx.chainEvent.createMany({
      data: [
        {
          chainId,
          txHash: l.transactionHash,
          logIndex: l.logIndex,
          blockNumber: l.blockNumber,
          eventName: l.eventName,
          payload: JSON.parse(JSON.stringify(l.args, (_, v) => (typeof v === 'bigint' ? v.toString() : v))),
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 0) return; // already applied

    const a = l.args as Record<string, bigint | string | number>;
    const s = (k: string) => (a[k] as bigint).toString();
    const code = (id: unknown) => (id ? (assetById(id as `0x${string}`)?.code ?? (id as string)) : null);
    const orderId = this.flow.idForNonce(a.nonce as bigint | undefined);
    pending.push({ orderId, layer: 'indexer', title: `Indexer read ${l.eventName} from finalised block ${l.blockNumber}`, data: { event: l.eventName, args: l.args, tx: l.transactionHash, logIndex: l.logIndex } });

    if (TREASURY_EVENTS.includes(l.eventName)) {
      await this.applyTreasury(tx, l, at, a, code);
      return;
    }
    const engine = this.chain.engine.toLowerCase();
    // trades are per engine: a redeployed engine on the same chain numbers its trades from #1 again
    const tradeKey = { chainId_engine_tradeId: { chainId, engine, tradeId: s('tradeId') } } as const;

    switch (l.eventName) {
      case 'TradeOpened': {
        const entryUsd = a.entryUsd as bigint;
        const acfUsd = a.acfUsdPrice as bigint;
        const data = {
          wallet: (a.owner as string).toLowerCase(),
          assetId: code(a.assetId)!,
          status: 'OPEN' as const,
          acfIn: s('acfIn'),
          leverage: Number(a.leverage),
          margin: ((a.acfIn as bigint) - (a.fee as bigint)).toString(),
          marginUsd: s('marginUsd'),
          units: s('units'),
          entryUsd: entryUsd.toString(),
          entryPrice: acfUsd > 0n ? ((entryUsd * 10n ** 18n) / acfUsd).toString() : '0', // asset priced in ACF at the buy
          entryAcfUsd: acfUsd.toString(),
          liquidationUsd: s('liquidationUsd'),
          maxPayout: '0', // no payout cap (column kept for older rows)
          openFee: s('fee'),
          execFeeOpen: '0', // no ACF execution fee: the trader pays POL gas directly
          openNonce: s('nonce'),
          openTx: l.transactionHash,
          openBlock: l.blockNumber,
          openedAt: at,
        };
        await tx.trade.upsert({ where: tradeKey, create: { chainId, engine, tradeId: s('tradeId'), ...data }, update: {} });
        pending.push({ orderId, layer: 'db', title: `INSERT INTO trades (trade #${s('tradeId')}, ${data.leverage}x, status = OPEN)`, data });
        break;
      }
      case 'TradeClosed': {
        const t = await tx.trade.findUnique({ where: tradeKey });
        const exitUsd = a.exitUsd as bigint;
        const acfUsd = a.acfUsdPrice as bigint;
        // USD result before the close fee: equity - margin (same as the contract's computePayout)
        const pnlUsd =
          t?.units != null && t.marginUsd != null
            ? (() => {
                const value = (BigInt(t.units.toFixed(0)) * exitUsd) / 10n ** 18n;
                const borrowed = BigInt(t.marginUsd.toFixed(0)) * BigInt(Number(a.leverage) - 1);
                const equity = value > borrowed ? value - borrowed : 0n;
                return (equity - BigInt(t.marginUsd.toFixed(0))).toString();
              })()
            : null;
        const data = {
          status: 'CLOSED' as const,
          exitUsd: exitUsd.toString(),
          exitPrice: acfUsd > 0n ? ((exitUsd * 10n ** 18n) / acfUsd).toString() : null,
          exitAcfUsd: acfUsd.toString(),
          payout: s('payout'),
          pnl: (a.pnl as bigint).toString(),
          pnlUsd,
          closeFee: s('fee'),
          execFeeClose: '0',
          closeTx: l.transactionHash,
          closeBlock: l.blockNumber,
          closedAt: at,
        };
        await tx.trade.updateMany({ where: { chainId, engine, tradeId: s('tradeId') }, data });
        pending.push({ orderId, layer: 'db', title: `UPDATE trades SET status = CLOSED (trade #${s('tradeId')})`, data });
        break;
      }
      case 'TradeLiquidated': {
        const t = await tx.trade.findUnique({ where: tradeKey });
        const data = {
          status: 'LIQUIDATED' as const,
          exitUsd: s('exitUsd'),
          exitAcfUsd: s('acfUsdPrice'),
          payout: '0',
          pnl: (-(a.acfIn as bigint)).toString(),
          pnlUsd: t?.marginUsd != null ? (-BigInt(t.marginUsd.toFixed(0))).toString() : null,
          closeFee: '0',
          liquidator: (a.liquidator as string).toLowerCase(),
          closeTx: l.transactionHash,
          closeBlock: l.blockNumber,
          closedAt: at,
        };
        await tx.trade.updateMany({ where: { chainId, engine, tradeId: s('tradeId') }, data });
        pending.push({ orderId, layer: 'db', title: `UPDATE trades SET status = LIQUIDATED (trade #${s('tradeId')})`, data });
        break;
      }
      case 'TradeRefunded': {
        const t = await tx.trade.findUnique({ where: tradeKey });
        await tx.trade.updateMany({
          where: { chainId, engine, tradeId: s('tradeId') },
          data: {
            status: 'REFUNDED',
            payout: s('amount'),
            pnl: t ? (BigInt(s('amount')) - BigInt(t.acfIn.toFixed(0))).toString() : null,
            exitPrice: t?.entryPrice,
            exitUsd: t?.entryUsd,
            closeTx: l.transactionHash,
            closeBlock: l.blockNumber,
            closedAt: at,
          },
        });
        break;
      }
      case 'NonceCancelled':
        break; // kept in chain_events; no quote rows exist to update
    }
  }

  private async applyTreasury(tx: Tx, l: EventLog, at: Date, a: Record<string, unknown>, code: (id: unknown) => string | null) {
    const base = {
      chainId: this.chain.chain.id,
      txHash: l.transactionHash,
      logIndex: l.logIndex,
      treasury: l.address.toLowerCase(),
      blockNumber: l.blockNumber,
      at,
      amount: (a.amount as bigint).toString(),
    };
    const row =
      l.eventName === 'Funded'
        ? { ...base, kind: 'FUNDED', direction: 'IN', account: (a.from as string).toLowerCase() }
        : l.eventName === 'Withdrawn'
          ? { ...base, kind: 'WITHDRAWN', direction: 'OUT', account: (a.to as string).toLowerCase() }
          : l.eventName === 'StakeReceived'
            ? { ...base, kind: 'STAKE', direction: 'IN', account: (a.from as string).toLowerCase(), tradeId: (a.tradeId as bigint).toString(), assetId: code(a.assetId) }
            : {
                ...base,
                kind: PAY_KIND[Number(a.kind)] ?? `PAID_${a.kind}`,
                direction: 'OUT',
                account: (a.to as string).toLowerCase(),
                tradeId: (a.tradeId as bigint).toString(),
                assetId: code(a.assetId),
              };
    await tx.treasuryEntry.createMany({ data: [row], skipDuplicates: true });
  }
}
