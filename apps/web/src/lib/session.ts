'use client';

const KEY = 'qrprint:session';
const REASON_KEY = 'qrprint:signed-out';

export interface Session {
  token: string;
  shop: { id: string; slug: string; name: string };
  user: { id: string; name: string; role: string; phone?: string };
  /** Set after a reset or for a new login: the dashboard asks for a new password first. */
  mustChangePassword?: boolean;
}

// Kept in localStorage so the counter PC stays logged in for the day (the JWT lasts 12 hours).
export function getSession(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}
export function setSession(s: Session): void {
  localStorage.setItem(KEY, JSON.stringify(s));
}
/** Ends the session; `reason` (e.g. "This shop is suspended: …") is shown once on the login page. */
export function clearSession(reason?: string): void {
  localStorage.removeItem(KEY);
  if (reason) sessionStorage.setItem(REASON_KEY, reason);
}

/** Why the last session ended, read once. */
export function takeSignedOutReason(): string | null {
  const reason = sessionStorage.getItem(REASON_KEY);
  sessionStorage.removeItem(REASON_KEY);
  return reason;
}
