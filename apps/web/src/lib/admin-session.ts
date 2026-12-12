'use client';

import { api, ApiError } from './api';

const KEY = 'qrprint:admin';
const REASON_KEY = 'qrprint:admin-signed-out';

export interface AdminSession {
  token: string;
  admin: { id: string; email: string; name: string; mustChangePassword: boolean };
}

// Separate from the shop session: an admin token never opens the shop dashboard, and the other way round.
export function getAdminSession(): AdminSession | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}
export function setAdminSession(s: AdminSession): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
export function clearAdminSession(reason?: string): void {
  localStorage.removeItem(KEY);
  if (reason) sessionStorage.setItem(REASON_KEY, reason);
}
export function takeAdminSignedOutReason(): string | null {
  const r = sessionStorage.getItem(REASON_KEY);
  sessionStorage.removeItem(REASON_KEY);
  return r;
}

/** API call as the logged-in admin; a 401 ends the session and goes to the login page. */
export async function adminApi<T>(path: string, init: Parameters<typeof api>[1] = {}): Promise<T> {
  const s = getAdminSession();
  try {
    return await api<T>(`/admin${path}`, { ...init, token: s?.token });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && typeof window !== 'undefined') {
      clearAdminSession(err.message);
      window.location.replace('/admin/login');
    }
    throw err;
  }
}
