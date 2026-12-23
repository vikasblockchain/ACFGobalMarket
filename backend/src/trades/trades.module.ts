import { Module } from '@nestjs/common';
import { PriceModule } from '../price/price.module.js';
import { TradesController } from './trades.controller.js';
import { TradesService } from './trades.service.js';

@Module({ imports: [PriceModule], controllers: [TradesController], providers: [TradesService] })
export class TradesModule {}
