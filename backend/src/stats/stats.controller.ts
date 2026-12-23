import { Controller, Get } from '@nestjs/common';
import { formatUnits } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PriceService } from '../price/price.service.js';
import { IndexerService } from '../indexer/indexer.service.js';

const str = (o: object) => JSON.parse(JSON.stringify(o, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));

@Controller()
export class StatsController {
  constructor(
    private readonly chain: ChainService,
    private readonly prisma: PrismaService,
    private readonly prices: PriceService,
    private readonly indexer: IndexerService,
  ) {}

  /** Everything a frontend needs to request quotes and send trades. */
  @Get('config')
  async config() {
    const [params, leverage] = await Promise.all([this.chain.params(), this.chain.leverageParams()]);
    return str({
      chainId: this.chain.chain.id,
      contracts: { tradingEngine: this.chain.engine, treasury: await this.chain.currentTreasury(), acf: this.chain.acf },
      assets: this.prices.assets.map((a) => ({ code: a.code, assetId: a.id, symbol: a.tdSymbol })),
      params,
      // 1x always; lowLeverage below highLeverageFrom ACF; highLeverage at or above it
      leverage,
      acfUsdPrice: await this.chain.acfUsdPrice(),
    });
  }

  /** Operational health: treasury balance, exposure, liquidator bots, indexer. */
  @Get('stats')
  async stats() {
    const [treasury, paused, indexer, keys, liquidators, liquidated] = await Promise.all([
      this.chain.treasuryState(),
      this.chain.paused(),
      this.indexer.status(),
      this.chain.quoteSigners(),
      this.chain.liquidators(),
      this.prisma.trade.count({ where: { chainId: this.chain.chain.id, engine: this.chain.engine.toLowerCase(), status: 'LIQUIDATED' } }),
    ]);
    const mine = this.chain.quoteSigner.address.toLowerCase();
    const slotOf = (a?: string) => a?.toLowerCase() === mine;
    const overview = await this.chain.assetsOverview();
    const exposure = this.prices.assets.map((a) => ({
      asset: a.code,
      ...(overview.get(a.id.toLowerCase()) ?? { tradable: false, oi: 0n }),
    }));
    return str({
      paused,
      treasury: { ...treasury, balanceFormatted: formatUnits(treasury.balance, 18) },
      quoteSigner: {
        address: this.chain.quoteSigner.address,
        // which slot this backend signs with: 0, 1, or null if its key is not registered
        slot: keys ? (slotOf(keys.slot0) ? 0 : slotOf(keys.slot1) ? 1 : null) : null,
      },
      quoteSigners: keys, // both keys as stored in the contract
      liquidators,
      tradesLiquidated: liquidated,
      exposure,
      priceCredits: this.prices.credits(),
      priceStream: this.prices.streamStatus(),
      indexer,
    });
  }

  @Get('health')
  health() {
    return { ok: true };
  }
}
