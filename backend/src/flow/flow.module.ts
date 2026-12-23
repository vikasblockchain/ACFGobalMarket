import { Global, Module } from '@nestjs/common';
import { DevController } from './dev.controller.js';
import { FlowGateway } from './flow.gateway.js';
import { FlowService } from './flow.service.js';

@Global()
@Module({ providers: [FlowService, FlowGateway], controllers: [DevController], exports: [FlowService] })
export class FlowModule {}
