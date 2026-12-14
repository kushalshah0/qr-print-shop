/** Sentry for the web server (Node runtime only); see instrumentation.ts. */
import * as Sentry from '@sentry/node';
import { REPORT_DATA_COLLECTION, scrubReport } from '@qrprint/shared/error-reporting';

export function initSentry(dsn: string) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.APP_VERSION,
    serverName: 'web',
    dataCollection: REPORT_DATA_COLLECTION,
    tracesSampleRate: 0,
    beforeSend: (event) => scrubReport(event),
    beforeBreadcrumb: (crumb) => (crumb.category === 'console' ? null : crumb),
  });
  return Sentry;
}
