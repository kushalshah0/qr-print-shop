import type { PrismaClient } from '@prisma/client';

/**
 * Postgres channel for "this order changed". The worker and API publish with NOTIFY
 * (works through Neon's pooler); the API LISTENs on a direct connection and fans out
 * to SSE (customers) and Socket.IO (dashboard).
 */
export const ORDER_UPDATES_CHANNEL = 'order_updates';

type Executor = Pick<PrismaClient, '$executeRaw'>;

/** Call after the change is committed, or inside the same transaction: NOTIFY is delivered on commit. */
export async function notifyOrderChanged(db: Executor, orderId: string): Promise<void> {
  await db.$executeRaw`SELECT pg_notify(${ORDER_UPDATES_CHANNEL}, ${orderId})`;
}
