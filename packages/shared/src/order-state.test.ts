import { describe, expect, it } from 'vitest';
import { canTransition, nextOrderStatus, nextPaymentStatus, OrderSnapshot, OrderTransitionError } from './order-state';

const payFirst = (status: OrderSnapshot['status'], paymentStatus: OrderSnapshot['paymentStatus'] = 'unpaid'): OrderSnapshot => ({
  status,
  paymentMode: 'pay_first',
  paymentStatus,
});
const atPickup = (status: OrderSnapshot['status'], paymentStatus: OrderSnapshot['paymentStatus'] = 'unpaid'): OrderSnapshot => ({
  status,
  paymentMode: 'pay_at_pickup',
  paymentStatus,
});

describe('pay first by shop QR', () => {
  it('runs draft to completed', () => {
    let s = nextOrderStatus(payFirst('draft'), 'checkout_pay_first');
    expect(s).toBe('awaiting_payment');
    s = nextOrderStatus(payFirst(s), 'claim_paid');
    expect(s).toBe('payment_claimed');
    s = nextOrderStatus(payFirst(s, 'claimed'), 'confirm_payment');
    expect(s).toBe('queued');
    s = nextOrderStatus(payFirst(s, 'paid'), 'start_printing');
    s = nextOrderStatus(payFirst(s, 'paid'), 'print_done');
    expect(s).toBe('ready');
    expect(nextOrderStatus(payFirst(s, 'paid'), 'hand_over')).toBe('completed');
  });
  it('sends a rejected claim back to awaiting payment', () => {
    expect(nextOrderStatus(payFirst('payment_claimed', 'claimed'), 'reject_payment')).toBe('awaiting_payment');
    expect(nextPaymentStatus(payFirst('payment_claimed', 'claimed'), 'reject')).toBe('unpaid');
  });
  it('never prints before confirmation', () => {
    expect(canTransition(payFirst('awaiting_payment'), 'start_printing')).toBe(false);
    expect(canTransition(payFirst('payment_claimed', 'claimed'), 'start_printing')).toBe(false);
  });
  it('lets the shop confirm cash at the counter without a claim', () => {
    expect(nextOrderStatus(payFirst('awaiting_payment'), 'confirm_payment')).toBe('queued');
  });
  it('expires unpaid claims', () => {
    expect(nextOrderStatus(payFirst('payment_claimed', 'claimed'), 'expire')).toBe('expired');
    expect(canTransition(payFirst('queued', 'paid'), 'expire')).toBe(false);
  });
  it('refuses a second claim', () => {
    expect(() => nextPaymentStatus(payFirst('payment_claimed', 'claimed'), 'claim')).toThrow(OrderTransitionError);
  });
});

describe('pay at pickup', () => {
  it('goes straight to the queue', () => {
    expect(nextOrderStatus(atPickup('draft'), 'checkout_pay_at_pickup')).toBe('queued');
  });
  it('refuses checkout at pickup for pay-first orders', () => {
    expect(() => nextOrderStatus(payFirst('draft'), 'checkout_pay_at_pickup')).toThrow(/pay at pickup/);
  });
  it('cannot be handed over until paid or written off', () => {
    expect(() => nextOrderStatus(atPickup('ready'), 'hand_over')).toThrow(/Mark this order paid/);
    expect(nextOrderStatus(atPickup('ready', 'paid'), 'hand_over')).toBe('completed');
    expect(nextOrderStatus(atPickup('ready', 'written_off'), 'hand_over')).toBe('completed');
  });
  it('marks paid or writes off only after release', () => {
    expect(nextPaymentStatus(atPickup('ready'), 'mark_paid')).toBe('paid');
    expect(nextPaymentStatus(atPickup('printing'), 'write_off')).toBe('written_off');
    expect(() => nextPaymentStatus(atPickup('draft'), 'mark_paid')).toThrow(OrderTransitionError);
    expect(() => nextPaymentStatus(atPickup('ready', 'paid'), 'write_off')).toThrow(/already settled/);
    expect(() => nextPaymentStatus(payFirst('ready', 'paid'), 'mark_paid')).toThrow(OrderTransitionError);
  });
  it('does not accept QR claims', () => {
    expect(() => nextOrderStatus(atPickup('awaiting_payment'), 'claim_paid')).toThrow(OrderTransitionError);
  });
});

describe('failures and reprints', () => {
  it('fails from queued or printing and can be reprinted', () => {
    expect(nextOrderStatus(payFirst('printing', 'paid'), 'print_failed')).toBe('failed');
    expect(nextOrderStatus(payFirst('ready', 'paid'), 'print_failed')).toBe('failed');
    expect(canTransition(payFirst('completed', 'paid'), 'print_failed')).toBe(false);
    expect(nextOrderStatus(payFirst('failed', 'paid'), 'reprint')).toBe('queued');
    expect(nextOrderStatus(payFirst('completed', 'paid'), 'reprint')).toBe('queued');
    expect(nextOrderStatus(payFirst('failed', 'paid'), 'close_failed')).toBe('completed');
  });
  it('rejects nonsense moves', () => {
    expect(() => nextOrderStatus(payFirst('expired'), 'checkout_pay_first')).toThrow(OrderTransitionError);
    expect(() => nextOrderStatus(payFirst('draft'), 'print_done')).toThrow(/Cannot print done/);
  });
});

import { queueColumn } from './order-state';

describe('queueColumn', () => {
  it('places orders on the board', () => {
    expect(queueColumn(payFirst('payment_claimed', 'claimed'))).toBe('check_payment');
    expect(queueColumn(payFirst('awaiting_payment'))).toBe('check_payment');
    expect(queueColumn(payFirst('queued', 'paid'))).toBe('printing');
    expect(queueColumn(payFirst('failed', 'paid'))).toBe('printing');
    expect(queueColumn(payFirst('ready', 'paid'))).toBe('ready');
    expect(queueColumn(atPickup('printing'))).toBe('printing');
    expect(queueColumn(atPickup('ready'))).toBe('to_collect');
    expect(queueColumn(atPickup('ready', 'paid'))).toBe('ready');
    expect(queueColumn(payFirst('draft'))).toBeNull();
    expect(queueColumn(payFirst('completed', 'paid'))).toBeNull();
  });
});
