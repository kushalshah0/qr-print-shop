import { t } from '@/i18n';

/** Browser-side API origin. Server components use API_INTERNAL_URL when set (e.g. inside Docker). */
export const API_ORIGIN = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, '');

export function serverApiOrigin(): string {
  return (process.env.API_INTERNAL_URL || API_ORIGIN).replace(/\/$/, '');
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown; token?: string | null } = {}): Promise<T> {
  const { json, token, headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API_ORIGIN}/api${path}`, {
      ...rest,
      headers: {
        ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  } catch {
    throw new ApiError(t.errors.network, 0);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(typeof body?.message === 'string' ? body.message : t.errors.generic, res.status);
  return body as T;
}
