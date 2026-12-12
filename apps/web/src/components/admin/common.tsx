'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { t } from '@/i18n';
import { ApiError } from '@/lib/api';
import { adminApi } from '@/lib/admin-session';
import { Button, ErrorNote, Spinner } from '../ui';

export const field = 'min-h-11 w-full rounded-sheet border border-hairline bg-sheet px-3 text-base focus-visible:border-cyan-ink';
export const labelCls = 'text-small font-semibold text-graphite';
export const linkCls = 'text-cyan-ink underline-offset-4 hover:underline';

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : t.errors.generic);

/** Loads an admin endpoint; `reload` fetches again, `setData` takes a fresh copy from a mutation. */
export function useAdminData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await adminApi<T>(path));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload, setData };
}

export function Loading() {
  return (
    <p className="flex items-center gap-2 text-graphite">
      <Spinner /> Loading…
    </p>
  );
}

export function Card({ title, id, actions, children, className = '' }: { title: string; id: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={`rounded-sheet border border-hairline bg-sheet p-4 ${className}`}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        {actions && <div className="ml-auto flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** A generated password, shown once. */
export function TempPassword({ who, password, onDone }: { who: string; password: string; onDone: () => void }) {
  return (
    <div role="status" className="mt-3 rounded-sheet border-2 border-cyan-ink bg-sheet p-4">
      <p className="font-semibold">Temporary password for {who}</p>
      <p className="figures mt-2 select-all font-display text-title tracking-wider">{password}</p>
      <p className="mt-2 text-small text-graphite">Send it to them now: it is shown only once. They choose their own at the first login.</p>
      <Button variant="outline" className="mt-3" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/** Runs one action at a time with a busy flag and an error message. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <R,>(key: string, fn: () => Promise<R>, confirmText?: string): Promise<R | undefined> => {
    if (confirmText && !window.confirm(confirmText)) return undefined;
    setBusy(key);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorText(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, setError, run, ErrorBox: () => (error ? <ErrorNote className="mt-3">{error}</ErrorNote> : null) };
}

/** Plain-language lines for the audit log. */
const ACTIONS: Record<string, string> = {
  'shop.signed_up': 'Shop signed up',
  'shop.created': 'Shop created',
  'shop.approved': 'Shop approved',
  'shop.rejected': 'Sign-up rejected',
  'shop.suspended': 'Shop suspended',
  'shop.reactivated': 'Shop reactivated',
  'shop.updated': 'Shop details changed',
  'shop.plan_changed': 'Plan changed',
  'user.created': 'Login added',
  'user.updated': 'Login changed',
  'user.password_reset': 'Password reset',
  'user.password_changed': 'Password changed',
  'user.signed_out': 'Signed out everywhere',
  'user.removed': 'Login removed',
  'agent.removed': 'Shop PC removed',
  'admin.created': 'Admin added',
  'admin.disabled': 'Admin turned off',
  'admin.enabled': 'Admin turned on',
  'admin.password_reset': 'Admin password reset',
  'admin.password_changed': 'Admin password changed',
};
export const actionLabel = (a: string) => ACTIONS[a] ?? a.replace(/[._]/g, ' ');

export interface AuditEntry {
  id: string;
  actor: string;
  actorName: string | null;
  action: string;
  shopId: string | null;
  shopName?: string | null;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

/** Short readable summary of an audit entry's details. */
export function detailsText(d: Record<string, unknown> | null): string {
  if (!d) return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(d)) {
    if (v === undefined || v === null || k === 'notesChanged') continue;
    if (k === 'from' || k === 'to') continue;
    parts.push(`${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  }
  if (d.notesChanged) parts.push('notes changed');
  return parts.join(' · ');
}
