import type { PaymentMode, PaymentStatus } from './enums';

/**
 * Order states. Only the server moves an order between them, and every move
 * is recorded. See DECISIONS.md for why these nine.
 */
export const ORDER_STATUSES = [
  'draft', // customer is uploading and choosing options
  'awaiting_payment', // pay first: waiting for the customer to pay
  'payment_claimed', // customer tapped "I've paid"; shopkeeper must check
  'queued', // released to the print agent
  'printing',
  'ready', // printed, waiting at the counter
  'completed', // handed over (and paid or written off) or closed after a failure
  'failed', // printer problem; shop reprints or records a refund
  'expired', // abandoned draft or unpaid claim timed out
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_EVENTS = [
  'checkout_pay_first',
  'checkout_pay_at_pickup',
  'reopen', // customer goes back to edit before claiming payment
  'claim_paid',
  'confirm_payment',
  'reject_payment',
  'expire',
  'start_printing',
  'print_done',
  'print_failed',
  'reprint',
  'hand_over',
  'close_failed', // shop records a refund instead of reprinting
] as const;
export type OrderEvent = (typeof ORDER_EVENTS)[number];

const TRANSITIONS: Record<OrderEvent, Partial<Record<OrderStatus, OrderStatus>>> = {
  checkout_pay_first: { draft: 'awaiting_payment' },
  checkout_pay_at_pickup: { draft: 'queued' },
  reopen: { awaiting_payment: 'draft' },
  claim_paid: { awaiting_payment: 'payment_claimed' },
  // Cash at the counter is confirmed without a claim, so awaiting_payment is allowed too.
  confirm_payment: { awaiting_payment: 'queued', payment_claimed: 'queued' },
  reject_payment: { payment_claimed: 'awaiting_payment' },
  expire: { draft: 'expired', awaiting_payment: 'expired', payment_claimed: 'expired' },
  start_printing: { queued: 'printing' },
  print_done: { printing: 'ready' },
  // From ready too: the shop can spot a bad print at the counter and mark it failed.
  print_failed: { queued: 'failed', printing: 'failed', ready: 'failed' },
  reprint: { ready: 'queued', failed: 'queued', completed: 'queued' },
  hand_over: { ready: 'completed' },
  close_failed: { failed: 'completed' },
};

export interface OrderSnapshot {
  status: OrderStatus;
  paymentMode: PaymentMode | null;
  paymentStatus: PaymentStatus;
}

export class OrderTransitionError extends Error {
  constructor(
    public readonly from: OrderStatus,
    public readonly event: OrderEvent,
    message?: string,
  ) {
    super(message ?? `Cannot ${event.replace(/_/g, ' ')} an order that is ${from.replace(/_/g, ' ')}.`);
    this.name = 'OrderTransitionError';
  }
}

/** Pure transition function: returns the next status or throws. */
export function nextOrderStatus(order: OrderSnapshot, event: OrderEvent): OrderStatus {
  const to = TRANSITIONS[event][order.status];
  if (!to) throw new OrderTransitionError(order.status, event);

  // Guards that depend on payment, not just the state.
  if (event === 'checkout_pay_at_pickup' && order.paymentMode !== 'pay_at_pickup') {
    throw new OrderTransitionError(order.status, event, 'This order is not set to pay at pickup.');
  }
  if ((event === 'claim_paid' || event === 'confirm_payment' || event === 'reject_payment') && order.paymentMode !== 'pay_first') {
    throw new OrderTransitionError(order.status, event, 'Pay-at-pickup orders are settled with Mark paid or Write off.');
  }
  if (event === 'hand_over' && !isPaymentSettled(order.paymentStatus)) {
    throw new OrderTransitionError(order.status, event, 'Mark this order paid or write it off before handing it over.');
  }
  return to;
}

export function canTransition(order: OrderSnapshot, event: OrderEvent): boolean {
  try {
    nextOrderStatus(order, event);
    return true;
  } catch {
    return false;
  }
}

export function isPaymentSettled(status: PaymentStatus): boolean {
  return status === 'paid' || status === 'written_off';
}

/** Statuses after which the print agent may receive the order's files. */
export function isReleasedForPrinting(status: OrderStatus): boolean {
  return status === 'queued' || status === 'printing';
}

export type PaymentAction = 'claim' | 'confirm' | 'reject' | 'mark_paid' | 'write_off';

/** Payment status changes, kept separate from the order status. */
export function nextPaymentStatus(order: OrderSnapshot, action: PaymentAction): PaymentStatus {
  const fail = (msg: string): never => {
    throw new OrderTransitionError(order.status, action === 'claim' ? 'claim_paid' : 'confirm_payment', msg);
  };
  switch (action) {
    case 'claim':
      if (order.paymentStatus !== 'unpaid') fail('This order already has a payment claim.');
      return 'claimed';
    case 'confirm':
      if (order.paymentStatus === 'paid') fail('This order is already paid.');
      return 'paid';
    case 'reject':
      if (order.paymentStatus !== 'claimed') fail('There is no payment claim to reject.');
      return 'unpaid';
    case 'mark_paid':
    case 'write_off':
      if (order.paymentMode !== 'pay_at_pickup') fail('Only pay-at-pickup orders are marked paid or written off.');
      if (order.paymentStatus !== 'unpaid') fail('This order is already settled.');
      if (!['queued', 'printing', 'ready', 'failed'].includes(order.status)) fail('This order has not been sent to print.');
      return action === 'mark_paid' ? 'paid' : 'written_off';
  }
}

/** Unpaid claims expire after 30 minutes. */
export const PAYMENT_CLAIM_TTL_MS = 30 * 60 * 1000;
/** Drafts are abandoned after 24 hours, matching the file retention rule. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Dashboard columns, left to right. */
export const QUEUE_COLUMNS = ['check_payment', 'printing', 'ready', 'to_collect'] as const;
export type QueueColumn = (typeof QUEUE_COLUMNS)[number];

/** Which dashboard column an order sits in, or null once it is off the board. */
export function queueColumn(order: OrderSnapshot): QueueColumn | null {
  switch (order.status) {
    case 'awaiting_payment':
    case 'payment_claimed':
      return 'check_payment';
    case 'queued':
    case 'printing':
    case 'failed':
      return 'printing';
    case 'ready':
      return order.paymentMode === 'pay_at_pickup' && !isPaymentSettled(order.paymentStatus) ? 'to_collect' : 'ready';
    default:
      return null;
  }
}

/** Statuses shown on the dashboard. */
export const BOARD_STATUSES: OrderStatus[] = ['awaiting_payment', 'payment_claimed', 'queued', 'printing', 'ready', 'failed'];
