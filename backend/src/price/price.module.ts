import { Module } from '@nestjs/common';
import { CandleService } from './candle.service.js';
import { PriceController } from './price.controller.js';
import { PriceGateway } from './price.gateway.js';
import { PriceService } from './price.service.js';
import { TwelveDataClient } from './twelvedata.client.js';
import { TwelveDataStream } from './twelvedata.stream.js';

@Module({
  providers: [TwelveDataClient, PriceService, CandleService, TwelveDataStream, PriceGateway],
  controllers: [PriceController],
  exports: [PriceService],
})
export class PriceModule {}
