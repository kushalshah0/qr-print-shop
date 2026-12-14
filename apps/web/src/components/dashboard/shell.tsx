'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';
import { t } from '@/i18n';
import { api } from '@/lib/api';
import { clearSession, getSession, type Session } from '@/lib/session';
import type { AgentView } from '@/lib/types';
import { InkStrip } from '../ui';
import { ShopPcs } from './shop-pcs';

const FOLD_KEY = 'qrprint:sidebar-folded';

/**
 * The shop's PCs, for the sidebar's PC button and the board's order cards. Loaded here and
 * refreshed every 30 s; the board's live connection pushes changes at once.
 */
const Agents = createContext<{ agents: AgentView[] | null; setAgents: (a: AgentView[]) => void }>({ agents: null, setAgents: () => {} });
export const useAgents = () => useContext(Agents);

/** Lets a page's top bar show the "open menu" button while the sidebar is folded away. */
const Fold = createContext<{ folded: boolean; unfold: () => void }>({ folded: false, unfold: () => {} });

/** In each dashboard page's top bar, first: brings the folded sidebar back (computer only). */
export function SidebarButton() {
  const { folded, unfold } = useContext(Fold);
  if (!folded) return null;
  return (
    <button
      className="-ml-2 hidden h-11 w-11 flex-none items-center justify-center rounded-sheet text-toner hover:bg-paper lg:flex"
      aria-label={t.dashboard.nav.open}
      title={t.dashboard.nav.open}
      onClick={unfold}
    >
      <MenuIcon />
    </button>
  );
}

const links = [
  { href: '/dashboard', label: t.dashboard.nav.orders },
  { href: '/dashboard/reports', label: t.dashboard.nav.reports },
  { href: '/dashboard/settings', label: t.dashboard.nav.settings },
  { href: '/dashboard/account', label: t.dashboard.nav.account },
  { href: '/dashboard/poster', label: t.dashboard.nav.poster },
];

/** The dashboard's sidebar menu (a drop-down menu on phones) around every dashboard page. */
export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [open, setOpen] = useState(false);
  // Computer: the sidebar can be folded away; remembered on this PC.
  const [folded, setFolded] = useState(false);

  useEffect(() => {
    try {
      setFolded(localStorage.getItem(FOLD_KEY) === '1');
    } catch {}
  }, []);
  const fold = (v: boolean) => {
    setFolded(v);
    try {
      localStorage.setItem(FOLD_KEY, v ? '1' : '0');
    } catch {}
  };

  const [agents, setAgents] = useState<AgentView[] | null>(null);

  useEffect(() => setSession(getSession()), [pathname]);

  const token = session && !session.mustChangePassword ? session.token : null;
  useEffect(() => {
    if (!token) return;
    const load = () =>
      api<AgentView[]>('/shop/agents', { token })
        .then(setAgents)
        .catch(() => undefined); // a dead session is handled by the page
    void load();
    const i = setInterval(load, 30_000);
    return () => clearInterval(i);
  }, [token]);
  useEffect(() => setOpen(false), [pathname]);

  const withAgents = <Agents.Provider value={{ agents, setAgents }}>{children}</Agents.Provider>;
  // Logged out, or a temporary password still to change: the page alone.
  if (!session || session.mustChangePassword) return withAgents;

  const nav = (
    <nav aria-label="Dashboard" className="grid gap-1">
      {links.map((l) => {
        const active = pathname === l.href;
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? 'page' : undefined}
            className={`flex min-h-11 items-center rounded-sheet px-3 font-semibold ${active ? 'bg-toner text-white' : 'text-toner hover:bg-paper'}`}
          >
            {l.label}
          </Link>
        );
      })}
      {agents && (
        <div className="mt-3 border-t border-hairline pt-3">
          <ShopPcs token={session.token} agents={agents} onChange={setAgents} />
        </div>
      )}
      <button
        className="mt-3 flex min-h-11 items-center rounded-sheet px-3 text-left text-graphite hover:bg-paper"
        onClick={() => {
          clearSession();
          router.replace('/login');
        }}
      >
        {t.dashboard.logOut}
      </button>
    </nav>
  );

  return (
    <div className="lg:flex">
      {!folded && (
        <aside className="hidden w-64 flex-none border-r border-hairline bg-sheet lg:block">
          <div className="sticky top-0 flex h-dvh flex-col gap-6 px-3 py-3">
            <div className="flex items-center gap-1">
              <Link href="/dashboard" className="flex min-w-0 flex-1 items-center gap-3 pl-3 font-display text-lead font-semibold">
                <InkStrip className="flex-none" />
                <span className="truncate">QR Print Shop</span>
              </Link>
              <button className="flex h-11 w-11 flex-none items-center justify-center rounded-sheet text-graphite hover:bg-paper hover:text-toner" aria-label={t.dashboard.nav.fold} title={t.dashboard.nav.fold} onClick={() => fold(true)}>
                <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M15 6l-6 6 6 6" />
                </svg>
              </button>
            </div>
            {nav}
          </div>
        </aside>
      )}

      <div className="border-b border-hairline bg-sheet lg:hidden">
        <div className="flex items-center gap-3 px-4 py-2">
          <InkStrip />
          <span className="min-w-0 flex-1 truncate font-display text-lead font-semibold">QR Print Shop</span>
          <button
            className="flex min-h-11 items-center gap-2 rounded-sheet px-3 font-semibold text-toner hover:bg-paper"
            aria-expanded={open}
            aria-controls="dashboard-menu"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? (
              <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            ) : (
              <MenuIcon />
            )}
            {open ? t.dashboard.nav.close : t.dashboard.nav.menu}
          </button>
        </div>
        {open && (
          <div id="dashboard-menu" className="border-t border-hairline px-3 py-3">
            {nav}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <Fold.Provider value={{ folded, unfold: () => fold(false) }}>{withAgents}</Fold.Provider>
      </div>
    </div>
  );
}

function MenuIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  );
}
