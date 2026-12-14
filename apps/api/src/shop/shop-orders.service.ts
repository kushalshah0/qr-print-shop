import { Injectable, NotFoundException } from '@nestjs/common';
import { Order, OrderFile, Payment } from '@qrprint/db';
import { BOARD_STATUSES, formatRupees, parsePageRange, queueColumn, RejectPaymentInput } from '@qrprint/shared';
import { PrismaService } from '../infra/prisma.service';
import { OrderTransitionsService } from '../orders/order-transitions.service';

type OrderWithParts = Order & { files: OrderFile[]; payments: Payment[] };

/** Dashboard card: metadata only. Staff never see document contents or thumbnails. */
export function queueItem(o: OrderWithParts) {
  const claim = o.payments.filter((p) => p.status === 'claimed').sort((a, b) => +b.createdAt - +a.createdAt)[0];
  return {
    id: o.id,
    pickupCode: o.pickupCode,
    status: o.status,
    column: queueColumn(o),
    paymentMode: o.paymentMode,
    paymentMethod: o.paymentMethod,
    paymentStatus: o.paymentStatus,
    totalPaisa: o.totalPaisa,
    customerPhone: o.customerPhone,
    createdAt: o.createdAt,
    releasedAt: o.releasedAt,
    claimedAt: claim?.createdAt ?? null,
    updatedAt: o.updatedAt,
    files: o.files
      .filter((f) => f.status !== 'rejected' && f.status !== 'uploading')
      .map((f) => ({
        id: f.id,
        name: f.originalName,
        kind: f.kind,
        // A part of a mixed colour file counts the pages it prints.
        pages: f.printPages ? parsePageRange(f.printPages, f.pageCount ?? 1).length : f.billablePages,
        /** Mixed colour: some pages colour, the rest B/W, printed as two stacks once released. */
        mixed: !!f.colorPages,
        split: !!f.printPages,
        copies: f.copies,
        colorMode: f.colorMode,
        sides: f.sides,
        paperSize: f.paperSize,
        layout: f.layout,
        perPage: f.perPage,
        doc: (f.cardInfo as { doc?: 'card' | 'paper' } | null)?.doc ?? null,
        status: f.status,
        error: f.status === 'failed' ? f.errorMessage : null,
        printer: f.printerName,
        agentId: f.agentId,
        onlyOnPc: !!f.filesDeletedAt,
      })),
  };
}
export type QueueItem = ReturnType<typeof queueItem>;

const include = { files: { orderBy: { createdAt: 'asc' as const } }, payments: true };

@Injectable()
export class ShopOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transitions: OrderTransitionsService,
  ) {}

  async queue(shopId: string) {
    const orders = await this.prisma.db.order.findMany({
      where: { shopId, status: { in: BOARD_STATUSES } },
      include,
      orderBy: [{ releasedAt: 'asc' }, { createdAt: 'asc' }],
    });
    return orders.map(queueItem);
  }

  async item(shopId: string, orderId: string): Promise<QueueItem | null> {
    const o = await this.prisma.db.order.findFirst({ where: { id: orderId, shopId }, include });
    return o ? queueItem(o) : null;
  }

  async toCollect(shopId: string) {
    const items = (await this.queue(shopId)).filter((o) => o.column === 'to_collect');
    return { count: items.length, totalPaisa: items.reduce((sum, o) => sum + o.totalPaisa, 0), orders: items };
  }

  private async done(shopId: string, orderId: string) {
    const item = await this.item(shopId, orderId);
    if (!item) throw new NotFoundException('This order was not found.');
    return item;
  }

  /** Money seen in the shop's own wallet app, or cash received. Releases the job to the printer. */
  async confirmPayment(shopId: string, userId: string, orderId: string) {
    const now = new Date();
    await this.transitions.apply({
      orderId,
      shopId,
      event: 'confirm_payment',
      payment: 'confirm',
      actor: `shop:${userId}`,
      data: { releasedAt: now, customerMessage: null },
      effects: async (tx, before) => {
        const claim = await tx.payment.findFirst({ where: { orderId, status: 'claimed' }, orderBy: { createdAt: 'desc' } });
        if (claim) {
          await tx.payment.update({ where: { id: claim.id }, data: { status: 'confirmed', confirmedBy: userId, confirmedAt: now } });
        } else {
          await tx.payment.create({
            data: {
              orderId,
              method: before.paymentMethod ?? 'counter',
              amountPaisa: before.totalPaisa,
              status: 'confirmed',
              confirmedBy: userId,
              confirmedAt: now,
            },
          });
        }
      },
    });
    return this.done(shopId, orderId);
  }

  /** "Amount not received": back to the customer with a message. */
  async rejectPayment(shopId: string, userId: string, orderId: string, input: RejectPaymentInput) {
    const order = await this.prisma.db.order.findFirst({ where: { id: orderId, shopId } });
    if (!order) throw new NotFoundException('This order was not found.');
    const message =
      input.message?.trim() ||
      `The shop has not received ${formatRupees(order.totalPaisa)} yet. Check your payment app, then tap "I've paid" again, or pay at the counter.`;
    await this.transitions.apply({
      orderId,
      shopId,
      event: 'reject_payment',
      payment: 'reject',
      actor: `shop:${userId}`,
      message,
      data: { customerMessage: message },
      effects: async (tx) => {
        await tx.payment.updateMany({ where: { orderId, status: 'claimed' }, data: { status: 'rejected', confirmedBy: userId, confirmedAt: new Date() } });
      },
    });
    return this.done(shopId, orderId);
  }

  /** Pay-at-pickup order settled at handover (paid) or never paid (written off). A ready order is then complete. */
  async settlePickup(shopId: string, userId: string, orderId: string, action: 'mark_paid' | 'write_off') {
    const order = await this.prisma.db.order.findFirst({ where: { id: orderId, shopId } });
    if (!order) throw new NotFoundException('This order was not found.');
    const now = new Date();
    await this.transitions.apply({
      orderId,
      shopId,
      payment: action,
      event: order.status === 'ready' ? 'hand_over' : undefined,
      actor: `shop:${userId}`,
      effects: async (tx, before) => {
        await tx.payment.create({
          data: {
            orderId,
            method: 'pickup',
            amountPaisa: before.totalPaisa,
            status: action === 'mark_paid' ? 'confirmed' : 'written_off',
            confirmedBy: userId,
            confirmedAt: now,
          },
        });
      },
    });
    return this.done(shopId, orderId);
  }

  /** "Done": prints handed over. */
  async handOver(shopId: string, userId: string, orderId: string) {
    await this.transitions.apply({ orderId, shopId, event: 'hand_over', actor: `shop:${userId}` });
    return this.done(shopId, orderId);
  }

  /** Failed order closed with the money returned (recorded on the order's history). */
  async closeFailed(shopId: string, userId: string, orderId: string) {
    await this.transitions.apply({ orderId, shopId, event: 'close_failed', actor: `shop:${userId}`, message: 'Refunded and closed by the shop.' });
    return this.done(shopId, orderId);
  }
}
