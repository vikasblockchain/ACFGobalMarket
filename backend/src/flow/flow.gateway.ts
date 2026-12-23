import { type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server } from 'socket.io';
import type { Subscription } from 'rxjs';
import { FlowService } from './flow.service.js';

/** socket.io namespace `/flow`, event `flow`: every pipeline step as it happens. */
@WebSocketGateway({ namespace: '/flow', cors: { origin: '*' } })
export class FlowGateway implements OnModuleInit, OnModuleDestroy {
  private sub?: Subscription;
  @WebSocketServer() server: Server;

  constructor(private readonly flow: FlowService) {}

  onModuleInit() {
    this.sub = this.flow.events$.subscribe((e) => this.server?.emit('flow', e));
  }

  onModuleDestroy() {
    this.sub?.unsubscribe();
  }
}
