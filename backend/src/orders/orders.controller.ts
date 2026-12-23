import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  closeQuoteSchema,
  listOrdersSchema,
  openQuoteSchema,
  type CloseQuoteBody,
  type OpenQuoteBody,
} from './orders.schemas.js';
import { OrdersService } from './orders.service.js';
import type { z } from 'zod';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  /**
   * Buy quote: checks the request, collects signed prices and returns a short-lived quote plus
   * everything the user's wallet needs to send TradingEngine.open (the user pays the gas).
   */
  @Post('open')
  @HttpCode(201)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  open(@Body(new ZodPipe(openQuoteSchema)) body: OpenQuoteBody) {
    return this.orders.quoteOpen(body);
  }

  /** Sell quote, for TradingEngine.close. */
  @Post('close')
  @HttpCode(201)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  close(@Body(new ZodPipe(closeQuoteSchema)) body: CloseQuoteBody) {
    return this.orders.quoteClose(body);
  }

  @Get()
  list(@Query(new ZodPipe(listOrdersSchema)) q: z.infer<typeof listOrdersSchema>) {
    return this.orders.list(q.wallet, q.limit, q.offset);
  }

  @Get(':id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.orders.get(id);
  }
}
