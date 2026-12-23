import { BadRequestException, Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { formatUnits, parseUnits } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import { toAcfPrice } from '../common/math.js';
import { PriceService, type PriceTick } from './price.service.js';
import { CandleService, INTERVALS, type Interval } from './candle.service.js';

export const serializeTick = (t: PriceTick, acfUsd?: bigint) => ({
  asset: t.asset,
  usdPrice: t.usdPrice.toString(),
  usdPriceFormatted: formatUnits(t.usdPrice, 18),
  ...(acfUsd
    ? {
        acfPrice: toAcfPrice(t.usdPrice, acfUsd).toString(),
        acfPriceFormatted: formatUnits(toAcfPrice(t.usdPrice, acfUsd), 18),
      }
    : {}),
  tickAt: t.tickAt.toISOString(),
  fetchedAt: t.fetchedAt.toISOString(),
  marketOpen: t.marketOpen,
  source: t.source,
});

@Controller('prices')
export class PriceController {
  constructor(
    private readonly prices: PriceService,
    private readonly chain: ChainService,
    private readonly candleService: CandleService,
  ) {}

  /** 24h open/high/low per asset (no API credits). Declared before ':asset' routes. */
  @Get('stats/24h')
  stats24h() {
    return this.candleService.stats24h();
  }

  /** OHLC history from Twelve Data (cached). interval: 1min 5min 15min 1h 4h 1day 1week 1month. */
  @Get(':asset/candles')
  candles(@Param('asset') asset: string, @Query('interval') interval = '1h', @Query('since') since?: string) {
    if (!(interval in INTERVALS)) throw new BadRequestException(`interval must be one of ${Object.keys(INTERVALS).join(', ')}`);
    const from = since === undefined ? undefined : Number(since);
    if (from !== undefined && (!Number.isInteger(from) || from < 0)) throw new BadRequestException('since must be unix seconds');
    return this.candleService.get(asset.toUpperCase(), interval as Interval, from);
  }

  /** Latest cached prices (no Twelve Data credits spent). */
  @Get()
  async list() {
    const acfUsd = await this.chain.acfUsdPrice();
    return {
      acfUsdPrice: acfUsd.toString(),
      prices: this.prices.all().map((t) => serializeTick(t, acfUsd)),
      credits: this.prices.credits(),
      pollIntervalSec: this.prices.pollIntervalSec,
      stream: this.prices.streamStatus(),
      unavailable: this.prices.unavailable(),
      watchers: this.prices.watchers,
    };
  }

  /** Recent prices (oldest first) for one asset: one per minute from memory, hourly candles before that. */
  private series(code: string, take: number) {
    const recent = this.prices.recent(code);
    const firstAt = recent[0]?.at ?? Date.now();
    const fill = this.candleService
      .hourly(code)
      .filter((c) => c.t * 1000 >= Date.now() - 86_400_000 && (c.t + 3600) * 1000 <= firstAt)
      .map((c) => ({ usdPrice: parseUnits(c.c, 18), at: (c.t + 3600) * 1000 }));
    return [...fill, ...recent].slice(-take).map((r) => ({
      usdPrice: r.usdPrice.toString(),
      tickAt: new Date(r.at).toISOString(),
      fetchedAt: new Date(r.at).toISOString(),
    }));
  }

  /**
   * Sparklines for EVERY market in one request (the app used to make one request per market,
   * 73 at once, which the per-visitor rate limit refuses). Memory only, no API credits.
   */
  @Get('sparklines')
  sparklines(@Query('limit') limit = '300') {
    const take = Math.min(Math.max(Number(limit) || 300, 1), 1440);
    return Object.fromEntries(this.prices.assets.map((a) => [a.code, this.series(a.code, take)]));
  }

  /** Recent prices (oldest first) for one asset's sparkline. */
  @Get(':asset/history')
  history(@Param('asset') asset: string, @Query('limit') limit = '120') {
    const take = Math.min(Math.max(Number(limit) || 120, 1), 1440);
    return this.series(asset.toUpperCase(), take);
  }

  @Get(':asset')
  async one(@Param('asset') asset: string) {
    const t = this.prices.latest(asset.toUpperCase());
    if (!t) throw new NotFoundException(`No price for ${asset}`);
    return serializeTick(t, await this.chain.acfUsdPrice());
  }
}
