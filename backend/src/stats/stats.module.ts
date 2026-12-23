import { Module } from '@nestjs/common';
import { IndexerModule } from '../indexer/indexer.module.js';
import { PriceModule } from '../price/price.module.js';
import { StatsController } from './stats.controller.js';

@Module({ imports: [PriceModule, IndexerModule], controllers: [StatsController] })
export class StatsModule {}
