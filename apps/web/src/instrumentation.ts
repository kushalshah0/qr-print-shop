/**
 * Server-side error reporting for the web app (Sentry), off unless SENTRY_DSN is set. Only
 * server rendering errors are reported: the browser SDK would add tens of KB to every
 * customer page, over the 200 KB budget.
 */
type Report = { captureException: (err: unknown, ctx?: { tags?: Record<string, string> }) => string };
let sentry: Report | null = null;

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.SENTRY_DSN) return;
  const Sentry = await import('@sentry/node');
  const { REPORT_DATA_COLLECTION, scrubReport } = await import('@qrprint/shared/error-reporting');
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.APP_VERSION,
    serverName: 'web',
    dataCollection: REPORT_DATA_COLLECTION,
    tracesSampleRate: 0,
    beforeSend: (event) => scrubReport(event),
    beforeBreadcrumb: (crumb) => (crumb.category === 'console' ? null : crumb),
  });
  sentry = Sentry;
}

export async function onRequestError(err: unknown, request: { path: string; method: string }, context: { routePath: string; routeType: string }) {
  sentry?.captureException(err, { tags: { route: context.routePath, routeType: context.routeType, method: request.method } });
}
