import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { zAddress, zUint } from '../common/schemas.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { TradesService } from './trades.service.js';

const listSchema = z.object({
  wallet: zAddress.optional(),
  status: z.enum(['OPEN', 'CLOSED', 'REFUNDED', 'LIQUIDATED']).optional(),
  asset: z.string().max(10).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

@Controller()
export class TradesController {
  constructor(private readonly trades: TradesService) {}

  @Get('trades')
  list(@Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>) {
    return this.trades.list(q);
  }

  @Get('trades/:id')
  get(@Param('id', new ZodPipe(zUint)) id: bigint) {
    return this.trades.get(id);
  }

  @Get('portfolio/:wallet')
  portfolio(@Param('wallet', new ZodPipe(zAddress)) wallet: `0x${string}`) {
    return this.trades.portfolio(wallet);
  }
}
