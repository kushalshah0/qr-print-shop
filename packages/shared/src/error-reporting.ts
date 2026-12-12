/**
 * What may leave the server in an error report (Sentry). Customers upload citizenship copies
 * and bank forms, and requests carry passwords, phone numbers and PC tokens, so reports keep
 * only the method, the path (ids are unguessable but not secret) and the error itself.
 */

/** Minimal shape of an error-report event; matches Sentry's without depending on it. */
export interface ReportEvent {
  request?: { url?: string; method?: string; headers?: Record<string, string> };
  user?: unknown;
  breadcrumbs?: { data?: Record<string, unknown>; message?: string }[];
}

const SAFE_HEADERS = new Set(['user-agent', 'content-type', 'content-length', 'accept']);

/** Drops anything a customer or shop typed, and query strings and secrets in URLs. */
export function scrubReport<T extends ReportEvent>(event: T): T {
  if (event.request) {
    const { url, method, headers } = event.request;
    const kept: NonNullable<ReportEvent['request']> = { url: url ? stripQuery(url) : undefined, method };
    if (headers) kept.headers = Object.fromEntries(Object.entries(headers).filter(([k]) => SAFE_HEADERS.has(k.toLowerCase())));
    (event as ReportEvent).request = kept;
  }
  delete event.user;
  if (event.breadcrumbs) {
    for (const b of event.breadcrumbs) {
      if (b.data && typeof b.data.url === 'string') b.data.url = stripQuery(b.data.url);
    }
  }
  return event;
}

/** Signed R2 URLs carry their signature in the query string. */
function stripQuery(url: string): string {
  const i = url.search(/[?#]/);
  return i === -1 ? url : url.slice(0, i);
}

/** Sentry `dataCollection` settings to match: nothing personal is collected in the first place. */
export const REPORT_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: [...SAFE_HEADERS] }, response: false },
  httpBodies: [] as never[],
  urlQueryParams: false,
};
