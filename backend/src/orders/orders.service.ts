import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { formatUnits, type Address } from 'viem';
import { assetById } from '../common/assets.js';
import { computePayout, previewOpen } from '../common/math.js';
import { serializeOrder } from '../common/serialize.js';
import { AppConfig } from '../config/app-config.js';
import { ChainService, QUOTE_TYPES } from '../chain/chain.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PriceService } from '../price/price.service.js';
import { FlowService } from '../flow/flow.service.js';
import { PriceSignersService, type Collected } from './price-signers.js';
import type { CloseQuoteBody, OpenQuoteBody } from './orders.schemas.js';

const str = (v: bigint) => v.toString();
const prices = (c: Collected) =>
  c.prices.map((p) => ({ usdPrice: str(p.usdPrice), observedAt: str(p.observedAt), signature: p.signature }));

/**
 * Quotes. The user asks for a buy or sell; the backend checks it, collects signed prices from
 * the independent price signers, and signs a short-lived quote. The user's own wallet then sends
 * TradingEngine.open / close and pays the POL gas. The backend sends no transactions.
 *
 * Nothing is written to the database at quote time: if the user rejects the transaction in
 * their wallet, or never sends it, no row exists. The indexer records the trade only once the
 * transaction is in a finalised block (see IndexerService).
 */
@Injectable()
export class OrdersService {
  private readonly log = new Logger(OrdersService.name);

  constructor(
    private readonly cfg: AppConfig,
    private readonly chain: ChainService,
    private readonly prisma: PrismaService,
    private readonly prices: PriceService,
    private readonly signers: PriceSignersService,
    private readonly flow: FlowService,
  ) {}

  quoteOpen(body: OpenQuoteBody) {
    return this.traced('buy', body, (id) => this.doOpen(id, body));
  }

  quoteClose(body: CloseQuoteBody) {
    return this.traced('sell', body, (id) => this.doClose(id, body));
  }

  /** Records the steps for the data-flow view. The id only links those steps; it is not stored. */
  private async traced<T>(kind: 'buy' | 'sell', body: object, run: (id: string) => Promise<T>) {
    const id = randomUUID();
    this.flow.emit({
      orderId: id,
      layer: 'api',
      title: `POST /orders/${kind === 'buy' ? 'open' : 'close'}: ${kind} quote requested`,
      data: body,
    });
    try {
      return await run(id);
    } catch (e) {
      this.flow.emit({ orderId: id, layer: 'api', title: 'No quote: rejected before reaching the chain', ok: false, data: { reason: (e as Error).message } });
      throw e;
    }
  }

  private async doOpen(id: string, r: OpenQuoteBody) {
    const asset = assetById(r.assetId);
    if (!asset || !this.prices.isEnabled(asset.code)) throw new BadRequestException('Asset not supported');
    const now = await this.commonChecks(r.trader);

    const [params, lp, state, funds, allowed] = await Promise.all([
      this.chain.params(),
      this.chain.leverageParams(),
      this.chain.assetState(asset.id),
      this.chain.acfBalanceAndAllowance(r.trader),
      this.chain.allowedLeverages(r.acfIn),
    ]);
    // no minimum or maximum trade size (owner's decision); only a positive amount
    if (r.acfIn === 0n) throw new BadRequestException('Amount must be greater than 0');
    if (!allowed.includes(r.leverage)) {
      throw new BadRequestException(
        `Leverage ${r.leverage}x is not allowed for ${formatUnits(r.acfIn, 18)} ACF: choose ${allowed.map((l) => `${l}x`).join(' or ')} ` +
          `(${lp.highLeverage}x needs at least ${formatUnits(lp.highLeverageFrom, 18)} ACF)`,
      );
    }
    if (!state.tradable) throw new BadRequestException(`${asset.code} is not open for new trades`);
    if (funds.balance < r.acfIn) throw new BadRequestException(`Insufficient ACF: need ${formatUnits(r.acfIn, 18)}`);
    if (funds.allowance < r.acfIn) {
      throw new BadRequestException(`ACF allowance too low: approve TradingEngine for at least ${formatUnits(r.acfIn, 18)}`);
    }

    const { px, deadline } = await this.collect(id, asset.code, now);
    const acfUsd = await this.chain.acfUsdPrice();
    const preview = previewOpen(r.acfIn, r.leverage, px.median, acfUsd, params.openFeeBps, lp.liquidationLossBps);
    if (preview.units === 0n) throw new BadRequestException('Amount too small to buy any units at this price');

    const quote = {
      trader: r.trader,
      assetId: asset.id,
      acfIn: r.acfIn,
      leverage: BigInt(r.leverage),
      usdPrice: px.median,
      nonce: this.nonce(),
      deadline,
    };
    const signature = await this.chain.quoteSigner.signTypedData({
      domain: this.chain.domain,
      types: QUOTE_TYPES,
      primaryType: 'OpenQuote',
      message: quote,
    });
    this.flow.linkNonce(quote.nonce, id);
    this.flow.emit({
      orderId: id,
      layer: 'api',
      title: `Quote signed: buy ${asset.code} ${r.leverage}x at $${formatUnits(px.median, 18)}, valid ${Number(deadline - now)}s (nothing saved yet)`,
      data: {
        signedBy: `${this.chain.quoteSigner.address} (quote key: signs only, holds no funds, sends no transactions)`,
        quote: { ...quote, acfIn: formatUnits(r.acfIn, 18), leverage: r.leverage },
        liquidationUsd: preview.liquidationUsd ? formatUnits(preview.liquidationUsd, 18) : 'none (1x)',
        next: "The user's wallet sends TradingEngine.open() and pays the POL gas. The DB records the trade only from a finalised block.",
      },
    });

    return {
      quoteId: id,
      tx: {
        to: this.chain.engine,
        functionName: 'open' as const,
        quote: {
          trader: quote.trader,
          assetId: quote.assetId,
          acfIn: str(quote.acfIn),
          leverage: str(quote.leverage),
          usdPrice: str(quote.usdPrice),
          nonce: str(quote.nonce),
          deadline: str(deadline),
        },
        quoteSignature: signature,
        prices: prices(px),
        // slippage guard for open(): the asset price in ACF may rise at most 0.5% above the quote
        maxEntryPrice: str(preview.entryAcf + (preview.entryAcf * 50n) / 10_000n),
      },
      preview: {
        leverage: r.leverage,
        usdPrice: str(px.median),
        acfUsdPrice: str(acfUsd),
        fee: str(preview.fee),
        margin: str(preview.margin),
        marginUsd: str(preview.marginUsd),
        positionUsd: str(preview.marginUsd * BigInt(r.leverage)),
        units: str(preview.units),
        liquidationUsd: str(preview.liquidationUsd),
      },
      expiresAt: new Date(Number(deadline) * 1000).toISOString(),
    };
  }

  private async doClose(id: string, r: CloseQuoteBody) {
    const now = await this.commonChecks(r.trader);

    const [trade, params] = await Promise.all([this.chain.getTrade(r.tradeId), this.chain.params()]);
    if (trade.status !== 1) throw new BadRequestException(trade.status === 3 ? 'Trade was liquidated' : 'Trade is not open');
    if (trade.owner.toLowerCase() !== r.trader.toLowerCase()) throw new BadRequestException('Not your trade');
    const availableAt = trade.openedAt + BigInt(params.minHoldTime);
    if (now < availableAt) {
      throw new BadRequestException(`Trade can be closed after ${new Date(Number(availableAt) * 1000).toISOString()}`);
    }
    const asset = assetById(trade.assetId);
    if (!asset) throw new BadRequestException('Unknown asset');

    const { px, deadline } = await this.collect(id, asset.code, now);
    const acfUsd = await this.chain.acfUsdPrice();
    const p = computePayout(trade.units, px.median, trade.marginUsd, trade.leverage, acfUsd, params.closeFeeBps);
    const treasury = await this.chain.treasuryState();
    if (treasury.balance < p.payout) {
      // Nothing is locked for open trades: the sell would revert. Say so now, before the user pays gas.
      this.log.error(`Treasury ${formatUnits(treasury.balance, 18)} ACF cannot pay ${formatUnits(p.payout, 18)} ACF`);
      throw new ServiceUnavailableException('The Treasury cannot pay this sell right now. Please try again later.');
    }

    const quote = { trader: r.trader, tradeId: r.tradeId, usdPrice: px.median, nonce: this.nonce(), deadline };
    const signature = await this.chain.quoteSigner.signTypedData({
      domain: this.chain.domain,
      types: QUOTE_TYPES,
      primaryType: 'CloseQuote',
      message: quote,
    });
    this.flow.linkNonce(quote.nonce, id);
    this.flow.emit({
      orderId: id,
      layer: 'api',
      title: `Quote signed: sell trade #${r.tradeId} at $${formatUnits(px.median, 18)}, valid ${Number(deadline - now)}s (nothing saved yet)`,
      data: {
        signedBy: `${this.chain.quoteSigner.address} (quote key)`,
        trade: `#${r.tradeId} is OPEN (${trade.leverage}x), owned by ${r.trader}, min hold time passed`,
        pnlUsd: formatUnits(p.pnlUsd, 18),
        payout: `${formatUnits(p.payout, 18)} ACF`,
        next: "The user's wallet sends TradingEngine.close() and pays the POL gas",
      },
    });

    return {
      quoteId: id,
      tx: {
        to: this.chain.engine,
        functionName: 'close' as const,
        quote: { trader: r.trader, tradeId: str(r.tradeId), usdPrice: str(px.median), nonce: str(quote.nonce), deadline: str(deadline) },
        quoteSignature: signature,
        prices: prices(px),
        // slippage guard for close(): accept at most 0.5% less than quoted (the ACF price can move)
        minPayout: str(p.payout - (p.payout * 50n) / 10_000n),
      },
      preview: {
        leverage: trade.leverage,
        usdPrice: str(px.median),
        acfUsdPrice: str(acfUsd),
        entryUsd: str(trade.entryUsd),
        valueUsd: str(p.valueUsd),
        equityUsd: str(p.equityUsd),
        pnlUsd: str(p.pnlUsd),
        payout: str(p.payout),
        fee: str(p.fee),
        pnl: str(p.payout - trade.acfIn),
      },
      expiresAt: new Date(Number(deadline) * 1000).toISOString(),
    };
  }

  async get(id: string) {
    const o = await this.prisma.order.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Order not found');
    return serializeOrder(o);
  }

  async list(wallet: Address, limit: number, offset: number) {
    const rows = await this.prisma.order.findMany({
      where: { chainId: this.chain.chain.id, wallet: wallet.toLowerCase() },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
    return rows.map(serializeOrder);
  }

  // ───────────── helpers ─────────────

  private async commonChecks(trader: Address): Promise<bigint> {
    const [now, paused, blacklisted, pol] = await Promise.all([
      this.chain.chainTime(),
      this.chain.paused(),
      this.chain.isBlacklisted(trader),
      this.chain.publicClient.getBalance({ address: trader }),
    ]);
    if (blacklisted) throw new ForbiddenException('This wallet is blocked from trading');
    if (paused) throw new ServiceUnavailableException('Trading is paused');
    if (pol === 0n) throw new BadRequestException('Your wallet needs a little POL to pay the network fee');
    return now;
  }

  /**
   * Signed prices from a majority of the price signers. The quote expires after QUOTE_TTL_SEC,
   * or earlier if the oldest report would stop being accepted on-chain before that.
   */
  private async collect(orderId: string, code: string, now: bigint) {
    const ttl = this.cfg.get('QUOTE_TTL_SEC');
    const px = await this.signers.collect(code, ttl + 5);
    this.flow.emit({
      orderId,
      layer: 'price',
      title: `${px.used.length} price signers agree on ${code}: $${formatUnits(px.median, 18)} (median)`,
      data: {
        needed: px.threshold,
        reports: px.used.map((r) => ({
          signer: r.signer,
          usdPrice: formatUnits(r.usdPrice, 18),
          source: `Twelve Data ${r.source === 'ws' ? 'WebSocket' : 'REST'} (signer's own key)`,
          observedSecAgo: Math.max(0, Number(now) - r.observedAt),
        })),
        rejected: px.rejected,
      },
    });
    const byTtl = now + BigInt(ttl);
    const byReports = BigInt(px.validUntil);
    return { px, deadline: byTtl < byReports ? byTtl : byReports };
  }

  private nonce(): bigint {
    return BigInt('0x' + randomBytes(32).toString('hex'));
  }
}
