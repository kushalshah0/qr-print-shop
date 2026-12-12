import { ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { formatRupees, type PushSubscribeInput } from '@qrprint/shared';
import { mergeMap, Subscription } from 'rxjs';
import * as webpush from 'web-push';
import { config } from '../config';
import { OrderEventsService } from '../infra/order-events.service';
import { PrismaService } from '../infra/prisma.service';

const MAX_PER_ORDER = 3;

/**
 * One "ready" alert per browser per order. Subscriptions are deleted as they are sent
 * (or when the order ends), so the push endpoint is kept no longer than needed.
 */
@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PushService.name);
  private sub?: Subscription;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: OrderEventsService,
  ) {}

  get publicKey(): string | null {
    return config.vapid?.publicKey ?? null;
  }

  onModuleInit(): void {
    if (!config.vapid) return this.logger.log('Web push is off (no VAPID keys).');
    webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);
    this.sub = this.events.changes.pipe(mergeMap((orderId) => this.sendIfReady(orderId), 4)).subscribe({ error: (err) => this.logger.error(err) });
  }

  onModuleDestroy(): void {
    this.sub?.unsubscribe();
  }

  async subscribe(orderId: string, input: PushSubscribeInput): Promise<{ ok: true }> {
    if (!config.vapid) throw new ConflictException('Alerts are not available on this site.');
    const order = await this.prisma.db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!order) throw new NotFoundException('This order was not found.');
    if (['completed', 'expired'].includes(order.status)) throw new ConflictException('This order has ended.');
    const count = await this.prisma.db.pushSubscription.count({ where: { orderId } });
    if (count >= MAX_PER_ORDER) throw new ConflictException('Alerts are already on for this order.');
    await this.prisma.db.pushSubscription.upsert({
      where: { orderId_endpoint: { orderId, endpoint: input.endpoint } },
      create: { orderId, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth },
      update: { p256dh: input.keys.p256dh, auth: input.keys.auth },
    });
    // Already ready (the customer was slow to tap): alert now.
    void this.sendIfReady(orderId);
    return { ok: true };
  }

  /** On every order change: if it is Ready and someone asked, send once. Ended orders drop their subscriptions. */
  private async sendIfReady(orderId: string): Promise<void> {
    const subs = await this.prisma.db.pushSubscription.findMany({
      where: { orderId },
      include: { order: { select: { status: true, pickupCode: true, totalPaisa: true, paymentStatus: true, shop: { select: { name: true, slug: true } } } } },
    });
    if (!subs.length) return;
    const order = subs[0]!.order;
    if (['completed', 'expired'].includes(order.status)) {
      await this.prisma.db.pushSubscription.deleteMany({ where: { orderId } });
      return;
    }
    if (order.status !== 'ready') return;

    const payload = JSON.stringify({
      title: `${order.pickupCode} is ready`,
      body:
        order.paymentStatus === 'paid'
          ? `Collect it at ${order.shop.name}. Show the code ${order.pickupCode}.`
          : `Collect it at ${order.shop.name} and pay ${formatRupees(order.totalPaisa)}. Show the code ${order.pickupCode}.`,
      url: `${config.webUrl}/s/${order.shop.slug}/o/${orderId}`,
      tag: orderId,
    });
    for (const s of subs) {
      // Claim it first, so two order changes at once can't send twice.
      const { count } = await this.prisma.db.pushSubscription.deleteMany({ where: { id: s.id } });
      if (!count) continue;
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 4 * 3600, urgency: 'high', timeout: 10_000 });
      } catch (err) {
        // 404/410: the browser dropped the subscription. Either way it was a one-shot.
        this.logger.warn(`push for ${order.pickupCode} failed: ${(err as { statusCode?: number }).statusCode ?? ''} ${String((err as Error).message).slice(0, 120)}`);
      }
    }
  }
}
