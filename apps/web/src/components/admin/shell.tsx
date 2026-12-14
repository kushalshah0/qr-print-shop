'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { clearAdminSession, getAdminSession, type AdminSession } from '@/lib/admin-session';
import { InkStrip } from '../ui';
import { ThemeToggle } from '../theme-toggle';

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/shops', label: 'Shops' },
  { href: '/admin/activity', label: 'Activity' },
  { href: '/admin/health', label: 'System health' },
  { href: '/admin/admins', label: 'Admins' },
];

/**
 * Frame for every /admin page: checks the admin session, forces a new password after a reset,
 * and draws the navigation. Children get the session once it is known.
 */
export function AdminShell({ title, actions, children }: { title: string; actions?: ReactNode; children: (session: AdminSession) => ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [session, setSession] = useState<AdminSession | null>(null);

  useEffect(() => {
    const s = getAdminSession();
    if (!s) return router.replace('/admin/login');
    if (s.admin.mustChangePassword && path !== '/admin/account') return router.replace('/admin/account?first=1');
    setSession(s);
  }, [router, path]);

  if (!session) return null;
  const locked = session.admin.mustChangePassword;
  return (
    <div className="min-h-dvh">
      <header className="night border-b border-hairline bg-toner text-white">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2">
          <Link href="/admin" className="flex min-h-11 items-center gap-3 font-display font-semibold">
            <InkStrip />
            QR Print admin
          </Link>
          {!locked && (
            <nav aria-label="Admin" className="flex flex-wrap gap-x-5 text-small">
              {NAV.map((n) => {
                const active = n.href === '/admin' ? path === '/admin' : path.startsWith(n.href);
                return (
                  <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined} className={`flex min-h-11 items-center border-b-2 ${active ? 'border-white font-semibold' : 'border-transparent text-white/75 hover:text-white'}`}>
                    {n.label}
                  </Link>
                );
              })}
            </nav>
          )}
          <div className="ml-auto flex items-center gap-4 text-small">
            <ThemeToggle className="text-white/75 hover:text-white" />
            <Link href="/admin/account" className="flex min-h-11 items-center text-white/75 hover:text-white">
              {session.admin.name || session.admin.email}
            </Link>
            <button
              className="min-h-11 text-white/75 hover:text-white"
              onClick={() => {
                clearAdminSession();
                router.replace('/admin/login');
              }}
            >
              Log out
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1200px] px-4 py-6">
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <h1 className="font-display text-title font-semibold">{title}</h1>
          <div className="ml-auto flex flex-wrap items-center gap-3">{actions}</div>
        </div>
        {children(session)}
      </main>
    </div>
  );
}

/** A small labelled status word with a dot; never colour alone. */
export function StatusBadge({ status }: { status: string }) {
  const tone: Record<string, string> = {
    active: 'bg-cyan-ink',
    pending: 'bg-yellow-ink',
    suspended: 'bg-magenta-ink',
    rejected: 'bg-graphite',
  };
  const label: Record<string, string> = { active: 'Active', pending: 'Waiting for approval', suspended: 'Suspended', rejected: 'Rejected' };
  return (
    <span className="inline-flex items-center gap-1.5 text-small font-semibold">
      <span aria-hidden className={`h-2 w-2 rounded-full ${tone[status] ?? 'bg-graphite'}`} />
      {label[status] ?? status}
    </span>
  );
}

export const fmtDate = (d: string | Date | null | undefined, withTime = false) =>
  d
    ? new Date(d).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
        timeZone: 'Asia/Kathmandu',
      })
    : '–';

/** "3 min ago", "2 h ago", "5 d ago". */
export function ago(d: string | Date | null | undefined): string {
  if (!d) return 'never';
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
