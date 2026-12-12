import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as { __qrprintPrisma?: PrismaClient };

/**
 * One PrismaClient per process. Transactions get more room than Prisma's defaults
 * (2 s to get a connection, 5 s to finish): each query is a network round trip to Neon,
 * and taps on the same order queue behind its row lock.
 */
export const prisma: PrismaClient =
  globalForPrisma.__qrprintPrisma ?? new PrismaClient({ transactionOptions: { maxWait: 10_000, timeout: 20_000 } });
if (process.env.NODE_ENV !== 'production') globalForPrisma.__qrprintPrisma = prisma;
