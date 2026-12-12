import type { PrismaClient } from '@prisma/client';
import { nextOrderStatus } from '@qrprint/shared';
import { notifyOrderChanged } from './notify';
import type { Storage } from './storage';

/** Customer files never stay longer than this, printed or not (Security and privacy). */
export const FILE_RETENTION_MS = 24 * 60 * 60 * 1000;
const EXPIRABLE = ['draft', 'awaiting_payment', 'payment_claimed'] as const;

type Log = (msg: string, extra?: Record<string, unknown>) => void;

/**
 * Orders past their `expiresAt`: drafts after 24 hours, unpaid checkouts and "I've paid"
 * claims after 30 minutes. Each moves to Expired with an order_events row (actor "system"),
 * the customer's page updates, and its files are deleted from storage at once.
 * Every update is conditional, so a payment confirmed at the same moment wins.
 */
export async function expireOrders(db: PrismaClient, storage: Storage, log: Log, now = new Date()): Promise<number> {
  const due = await db.order.findMany({
    where: { status: { in: [...EXPIRABLE] }, expiresAt: { lt: now } },
    select: { id: true, status: true, paymentStatus: true, paymentMode: true },
    orderBy: { expiresAt: 'asc' },
    take: 200,
  });
  let expired = 0;
  for (const o of due) {
    const to = nextOrderStatus(o, 'expire');
    const done = await db.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: o.id, status: o.status, paymentStatus: o.paymentStatus, expiresAt: { lt: now } },
        data: { status: to },
      });
      if (!count) return false;
      await tx.orderEvent.create({ data: { orderId: o.id, event: 'expire', fromStatus: o.status, toStatus: to, actor: 'system' } });
      await notifyOrderChanged(tx, o.id);
      return true;
    });
    if (!done) continue;
    expired++;
    await deleteOrderFiles(db, storage, o.id).catch((err) => log('could not delete files of expired order', { orderId: o.id, error: String(err) }));
  }
  if (expired) log('expired orders', { count: expired });
  return expired;
}

async function deleteOrderFiles(db: PrismaClient, storage: Storage, orderId: string): Promise<void> {
  const files = await db.orderFile.findMany({ where: { orderId, filesDeletedAt: null } });
  if (!files.length) return;
  await storage.deleteMany(files.flatMap((f) => [f.storageKey, f.printKey, f.thumbnailKey].filter((k): k is string => !!k)));
  await db.orderFile.updateMany({ where: { id: { in: files.map((f) => f.id) } }, data: { filesDeletedAt: new Date() } });
}

/**
 * The nightly sweep: every customer file older than 24 hours goes, whatever its order's state.
 * First the files the database knows about, then anything left under orders/ (uploads that
 * were never registered, or a delete that failed). Shop QR images under shops/ are kept.
 */
export async function cleanupFiles(db: PrismaClient, storage: Storage, log: Log, now = new Date()): Promise<{ files: number; orphans: number }> {
  const cutoff = new Date(now.getTime() - FILE_RETENTION_MS);
  let files = 0;
  for (;;) {
    const batch = await db.orderFile.findMany({ where: { filesDeletedAt: null, createdAt: { lt: cutoff } }, take: 500 });
    if (!batch.length) break;
    await storage.deleteMany(batch.flatMap((f) => [f.storageKey, f.printKey, f.thumbnailKey].filter((k): k is string => !!k)));
    await db.orderFile.updateMany({ where: { id: { in: batch.map((f) => f.id) } }, data: { filesDeletedAt: now } });
    files += batch.length;
  }
  const orphans = await storage.listOlderThan('orders/', cutoff);
  await storage.deleteMany(orphans);
  // "Ready" alert subscriptions for orders that never became ready.
  const { count: pushSubs } = await db.pushSubscription.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 2 * FILE_RETENTION_MS) } } });
  log('file cleanup done', { files, orphans: orphans.length, pushSubs });
  return { files, orphans: orphans.length };
}
