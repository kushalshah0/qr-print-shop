import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { notifyOrderChanged, ORDER_UPDATES_CHANNEL, queueConnectionString, RESILIENT_PG_OPTIONS } from '@qrprint/db';
import { Client } from 'pg';
import { Observable, Subject } from 'rxjs';
import { PrismaService } from './prisma.service';

/**
 * "Order X changed" events from any process. Publishing uses NOTIFY through Prisma;
 * listening needs a dedicated direct connection, because LISTEN doesn't work through
 * Neon's transaction-mode pooler. Reconnects with backoff if the connection drops.
 */
@Injectable()
export class OrderEventsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderEventsService.name);
  private readonly subject = new Subject<string>();
  private client: Client | null = null;
  private stopped = false;
  private retryMs = 1000;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Order ids, one per change. */
  get changes(): Observable<string> {
    return this.subject.asObservable();
  }

  publish(orderId: string): Promise<void> {
    return notifyOrderChanged(this.prisma.db, orderId);
  }

  async onModuleInit(): Promise<void> {
    await this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    await this.client?.end().catch(() => undefined);
    this.subject.complete();
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    const { keepAlive, keepAliveInitialDelayMillis, connectionTimeoutMillis, query_timeout } = RESILIENT_PG_OPTIONS;
    const client = new Client({ connectionString: queueConnectionString(), keepAlive, keepAliveInitialDelayMillis, connectionTimeoutMillis, query_timeout });
    client.on('notification', (msg) => {
      if (msg.channel === ORDER_UPDATES_CHANNEL && msg.payload) this.subject.next(msg.payload);
    });
    const reconnect = (err: unknown) => {
      if (this.stopped || this.client !== client) return;
      this.client = null;
      this.logger.warn(`LISTEN connection lost (${String(err)}); retrying in ${this.retryMs} ms`);
      client.end().catch(() => undefined);
      setTimeout(() => void this.connect(), this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
    };
    client.on('error', reconnect);
    client.on('end', () => reconnect('ended'));
    try {
      await client.connect();
      await client.query(`LISTEN ${ORDER_UPDATES_CHANNEL}`);
      this.client = client;
      this.retryMs = 1000;
      this.logger.log(`Listening on ${ORDER_UPDATES_CHANNEL}`);
      // A silently dead connection would just stop delivering events; ping it to find out.
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => {
        client.query('SELECT 1').catch((err) => reconnect(err));
      }, 30_000);
    } catch (err) {
      this.client = client;
      reconnect(err);
    }
  }
}
