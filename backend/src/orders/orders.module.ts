import { Module } from '@nestjs/common';
import { PriceModule } from '../price/price.module.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { PriceSignersService } from './price-signers.js';

@Module({
  imports: [PriceModule],
  controllers: [OrdersController],
  providers: [OrdersService, PriceSignersService],
})
export class OrdersModule {}
