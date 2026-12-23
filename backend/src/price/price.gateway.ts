import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer, type OnGatewayConnection, type OnGatewayDisconnect } from '@nestjs/websockets';
import type { Server } from 'socket.io';
import type { Subscription } from 'rxjs';
import { PriceService } from './price.service.js';
import { serializeTick } from './price.controller.js';

/** Pushes every new price tick to connected clients: socket.io namespace `/prices`, event `price`. */
@WebSocketGateway({ namespace: '/prices', cors: { origin: '*' } })
export class PriceGateway implements OnModuleInit, OnModuleDestroy, OnGatewayConnection, OnGatewayDisconnect {
  private readonly log = new Logger(PriceGateway.name);
  private sub?: Subscription;

  @WebSocketServer() server: Server;

  constructor(private readonly prices: PriceService) {}

  onModuleInit() {
    this.sub = this.prices.ticks$.subscribe((t) => this.server?.emit('price', serializeTick(t)));
    this.log.log('Price WebSocket ready on namespace /prices');
  }

  onModuleDestroy() {
    this.sub?.unsubscribe();
  }

  handleConnection() {
    this.prices.watchers++;
  }

  handleDisconnect() {
    this.prices.watchers = Math.max(0, this.prices.watchers - 1);
  }
}
