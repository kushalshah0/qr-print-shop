import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ProcessFileJob, QUEUES, queueConnectionString, RESILIENT_PG_OPTIONS } from '@qrprint/db';
import PgBoss from 'pg-boss';

@Injectable()
export class QueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private readonly boss = new PgBoss({ connectionString: queueConnectionString(), max: 3, ...RESILIENT_PG_OPTIONS });

  async onModuleInit(): Promise<void> {
    this.boss.on('error', (err) => this.logger.error(err));
    await this.boss.start();
    await this.boss.createQueue(QUEUES.processFile);
  }

  async onModuleDestroy(): Promise<void> {
    await this.boss.stop({ graceful: true });
  }

  async processFile(job: ProcessFileJob): Promise<void> {
    await this.boss.send(QUEUES.processFile, job, { retryLimit: 3, retryDelay: 5, retryBackoff: true, expireInSeconds: 120 });
  }
}
