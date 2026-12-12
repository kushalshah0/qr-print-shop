/** Error reporting (Sentry). Off unless SENTRY_DSN is set. Imported first in main.ts. */
import * as Sentry from '@sentry/node';
import { REPORT_DATA_COLLECTION, scrubReport } from '@qrprint/shared';

export const reporting = Boolean(process.env.SENTRY_DSN);

if (reporting) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.APP_VERSION,
    serverName: 'worker',
    dataCollection: REPORT_DATA_COLLECTION,
    tracesSampleRate: 0,
    beforeSend: (event) => scrubReport(event),
    beforeBreadcrumb: (crumb) => (crumb.category === 'console' ? null : crumb),
  });
}

/** Reports a failed job (with its queue name, not its data) and rethrows so pg-boss retries it. */
export function reported<T>(queue: string, run: () => Promise<T>): Promise<T> {
  return run().catch((err) => {
    if (reporting) Sentry.captureException(err, { tags: { queue } });
    throw err;
  });
}

export function report(err: unknown, where: string): void {
  if (reporting) Sentry.captureException(err, { tags: { where } });
}

/** Lets queued reports go out before the process exits. */
export async function flushReports(): Promise<void> {
  if (reporting) await Sentry.flush(3000);
}
