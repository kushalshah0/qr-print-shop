import { Global, Module } from '@nestjs/common';
import { OrderEventsService } from './order-events.service';
import { PrismaService } from './prisma.service';
import { QueueService } from './queue.service';
import { StorageService } from './storage.service';

@Global()
@Module({
  providers: [PrismaService, StorageService, QueueService, OrderEventsService],
  exports: [PrismaService, StorageService, QueueService, OrderEventsService],
})
export class InfraModule {}
