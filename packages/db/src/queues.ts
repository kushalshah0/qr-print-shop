/** pg-boss queue names and payloads shared by the API (producer) and worker (consumer). */
export const QUEUES = {
  processFile: 'process-file',
  /** Every minute: drafts, unpaid checkouts and claims past their expiry. */
  expireOrders: 'expire-orders',
  /** Nightly: customer files older than 24 hours. */
  cleanupFiles: 'cleanup-files',
} as const;

export interface ProcessFileJob {
  fileId: string;
}

/** pg-boss needs a direct (non-pooled) connection; Neon's pooler runs in transaction mode. */
export function queueConnectionString(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DIRECT_DATABASE_URL || env.DATABASE_URL;
  if (!url) throw new Error('Missing environment variable DIRECT_DATABASE_URL');
  return url;
}

/**
 * Connection settings for long-lived pg connections (pg-boss pools, the API's LISTEN client).
 * Over the internet to Neon a connection can die without an error (half-open TCP); without
 * these, a query on it waits forever and the worker silently stops picking up jobs.
 */
export const RESILIENT_PG_OPTIONS = {
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  connectionTimeoutMillis: 15_000,
  // A query that hasn't answered in 30 s is treated as a dead connection.
  query_timeout: 30_000,
  // Drop idle pool connections before NAT or the pooler silently does.
  idleTimeoutMillis: 30_000,
} as const;
