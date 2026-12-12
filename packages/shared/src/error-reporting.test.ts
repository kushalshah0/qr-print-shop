import { describe, expect, it } from 'vitest';
import { scrubReport } from './error-reporting';

describe('scrubReport', () => {
  it('keeps method and path, drops body, cookies, query and secret headers', () => {
    const event = scrubReport({
      request: {
        // Fields Sentry may add, beyond the ones we declare:
        url: 'https://api.example/api/auth/login?next=/x',
        method: 'POST',
        ...{ data: '{"phone":"9800000000","password":"secret"}', cookies: { a: 'b' }, query_string: 'next=/x' },
        headers: { Authorization: 'Bearer agent-token', 'User-Agent': 'Mozilla', Cookie: 'a=b', 'x-forwarded-for': '1.2.3.4' },
      },
      user: { ip_address: '1.2.3.4' },
    });
    expect(event.request).toEqual({ url: 'https://api.example/api/auth/login', method: 'POST', headers: { 'User-Agent': 'Mozilla' } });
    expect(event.user).toBeUndefined();
  });

  it('strips signatures from breadcrumb URLs', () => {
    const event = scrubReport({ breadcrumbs: [{ data: { url: 'https://r2.example/orders/a/b.pdf?X-Amz-Signature=abc' } }, { message: 'hi' }] });
    expect(event.breadcrumbs?.[0].data?.url).toBe('https://r2.example/orders/a/b.pdf');
  });

  it('leaves events without a request alone', () => {
    expect(scrubReport({ message: 'boom' } as { message: string })).toEqual({ message: 'boom' });
  });
});
