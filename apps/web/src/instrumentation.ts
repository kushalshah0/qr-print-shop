/**
 * Server-side error reporting for the web app (Sentry), off unless SENTRY_DSN is set. Only
 * server rendering errors are reported: the browser SDK would add tens of KB to every
 * customer page, over the 200 KB budget.
 */
type Report = { captureException: (err: unknown, ctx?: { tags?: Record<string, string> }) => string };
let sentry: Report | null = null;

export async function register() {
  // Written as `=== 'nodejs'` so the edge build drops the import (`next dev` compiles both).
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.SENTRY_DSN) {
    const { initSentry } = await import('./instrumentation-node');
    sentry = initSentry(process.env.SENTRY_DSN);
  }
}

export async function onRequestError(err: unknown, request: { path: string; method: string }, context: { routePath: string; routeType: string }) {
  sentry?.captureException(err, { tags: { route: context.routePath, routeType: context.routeType, method: request.method } });
}
