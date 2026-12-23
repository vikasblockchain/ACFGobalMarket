import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppConfig } from './config/app-config.js';
import { validateEnv } from './config/env.js';
import { ChainModule } from './chain/chain.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PriceModule } from './price/price.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { IndexerModule } from './indexer/indexer.module.js';
import { TradesModule } from './trades/trades.module.js';
import { StatsModule } from './stats/stats.module.js';
import { FlowModule } from './flow/flow.module.js';
import { Global } from '@nestjs/common';

@Global()
@Module({ providers: [AppConfig], exports: [AppConfig] })
class AppConfigModule {}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    AppConfigModule,
    PrismaModule,
    FlowModule,
    ChainModule,
    PriceModule,
    IndexerModule,
    OrdersModule,
    TradesModule,
    StatsModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
