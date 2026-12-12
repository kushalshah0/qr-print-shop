// Must stay first: error reporting.
import { flushReports, report, reported } from './instrument';
import { cleanupFiles, expireOrders, prisma, ProcessFileJob, QUEUES, queueConnectionString, RESILIENT_PG_OPTIONS, Storage } from '@qrprint/db';
import PgBoss from 'pg-boss';
import { processFile } from './process-file';

function log(msg: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), service: 'worker', msg, ...extra }));
}

async function main(): Promise<void> {
  const storage = new Storage();
  const boss = new PgBoss({ connectionString: queueConnectionString(), max: 3, ...RESILIENT_PG_OPTIONS });
  boss.on('error', (err) => {
    log('pg-boss error', { error: String(err) });
    report(err, 'pg-boss');
  });
  await boss.start();
  await boss.createQueue(QUEUES.processFile);

  await boss.work<ProcessFileJob>(QUEUES.processFile, { batchSize: 1, pollingIntervalSeconds: 1 }, async ([job]) => {
    await reported(QUEUES.processFile, () => processFile({ db: prisma, storage, log }, job.data.fileId));
  });

  // Scheduled jobs. pg-boss keeps one schedule per name, so several workers don't double up.
  await boss.createQueue(QUEUES.expireOrders);
  await boss.createQueue(QUEUES.cleanupFiles);
  await boss.schedule(QUEUES.expireOrders, '* * * * *', {}, { singletonKey: 'expire', retryLimit: 0, expireInSeconds: 50 });
  await boss.schedule(QUEUES.cleanupFiles, '0 2 * * *', {}, { tz: 'Asia/Kathmandu', retryLimit: 3, retryDelay: 600, expireInSeconds: 3600 });
  await boss.work(QUEUES.expireOrders, async () => {
    await reported(QUEUES.expireOrders, () => expireOrders(prisma, storage, log));
  });
  await boss.work(QUEUES.cleanupFiles, async () => {
    await reported(QUEUES.cleanupFiles, () => cleanupFiles(prisma, storage, log));
  });
  log('worker started', { queues: Object.values(QUEUES) });

  const shutdown = async (signal: string) => {
    log('shutting down', { signal });
    await boss.stop({ graceful: true, timeout: 20_000 });
    await prisma.$disconnect();
    await flushReports();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch(async (err) => {
  log('worker failed to start', { error: String(err?.stack ?? err) });
  report(err, 'startup');
  await flushReports();
  process.exit(1);
});
