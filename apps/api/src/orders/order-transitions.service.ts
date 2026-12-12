import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { notifyOrderChanged, Order, Prisma } from '@qrprint/db';
import { nextOrderStatus, nextPaymentStatus, OrderEvent, OrderSnapshot, PaymentAction, PaymentMode } from '@qrprint/shared';
import { PrismaService } from '../infra/prisma.service';

type Tx = Prisma.TransactionClient;

export interface TransitionRequest {
  orderId: string;
  /** Restrict to one shop (dashboard calls). */
  shopId?: string;
  /** Order status move; omit for payment-only changes. */
  event?: OrderEvent;
  payment?: PaymentAction;
  /** Set the payment mode as part of this move (checkout); the state machine's guards see it. */
  paymentMode?: PaymentMode;
  /** customer, shop:<userId>, agent:<agentId>, system */
  actor: string;
  message?: string;
  /** Extra columns to set on the order. */
  data?: Prisma.OrderUncheckedUpdateManyInput;
  /** Runs inside the same transaction, after the order row is updated. */
  effects?: (tx: Tx, before: Order) => Promise<void>;
}

/**
 * The only place order status and payment status change. Uses the shared state machine,
 * an optimistic check (the row must still be in the state we read) against double taps
 * and races between staff, writes order_events, and announces the change.
 */
@Injectable()
export class OrderTransitionsService {
  constructor(private readonly prisma: PrismaService) {}

  async apply(req: TransitionRequest): Promise<Order> {
    const before = await this.prisma.db.order.findUnique({ where: { id: req.orderId } });
    if (!before || (req.shopId && before.shopId !== req.shopId)) {
      throw new NotFoundException('This order was not found. It may have expired.');
    }

    let snapshot: OrderSnapshot = {
      status: before.status,
      paymentMode: req.paymentMode ?? before.paymentMode,
      paymentStatus: before.paymentStatus,
    };
    if (req.payment) snapshot = { ...snapshot, paymentStatus: nextPaymentStatus(snapshot, req.payment) };
    if (req.event) snapshot = { ...snapshot, status: nextOrderStatus(snapshot, req.event) };

    return this.prisma.db.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: before.id, status: before.status, paymentStatus: before.paymentStatus },
        data: { ...req.data, status: snapshot.status, paymentStatus: snapshot.paymentStatus, paymentMode: snapshot.paymentMode },
      });
      if (count === 0) throw new ConflictException('This order just changed. Refresh to see its latest state.');

      await tx.orderEvent.create({
        data: {
          orderId: before.id,
          event: req.event ?? req.payment ?? 'update',
          fromStatus: before.status,
          toStatus: snapshot.status,
          actor: req.actor,
          message: req.message,
        },
      });
      await req.effects?.(tx, before);
      await notifyOrderChanged(tx, before.id);
      return tx.order.findUniqueOrThrow({ where: { id: before.id } });
    });
  }
}
