/**
 * Error reporting (Sentry). Off unless SENTRY_DSN is set. Imported first in main.ts so the
 * SDK can hook into http before Nest loads. No tracing, no request bodies, no personal data.
 */
import * as Sentry from '@sentry/nestjs';
import { REPORT_DATA_COLLECTION, scrubReport } from '@qrprint/shared';

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.APP_VERSION,
    serverName: 'api',
    dataCollection: REPORT_DATA_COLLECTION,
    tracesSampleRate: 0,
    beforeSend: (event) => scrubReport(event),
    beforeBreadcrumb: (crumb) => (crumb.category === 'console' ? null : crumb),
  });
}
