'use client';

import { planState } from '@qrprint/shared/accounts';
import type { Weekday } from '@qrprint/shared/open-hours';
import { QUEUE_COLUMNS, QueueColumn } from '@qrprint/shared/order-state';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { t } from '@/i18n';
import { API_ORIGIN, api, ApiError } from '@/lib/api';
import { clearSession, getSession, Session } from '@/lib/session';
import type { AgentView, QueueItem } from '@/lib/types';
import { ErrorNote, InkStrip, Spinner } from '../ui';
import { OrderCard } from './order-card';
import { ShopPcs } from './shop-pcs';
import { chime } from './sound';

type OpenState = { isOpen: boolean; takingOrders: boolean; nextOpening: { day: Weekday; time: string; today: boolean; tomorrow: boolean } | null };

export function Board() {
  const router = useRouter();
  const [session, setSessionState] = useState<Session | null>(null);
  const [items, setItems] = useState<Map<string, QueueItem>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState(false);
  // "Taking orders" switch; nextOpen is set when the switch is on but opening hours have the shop closed.
  const [isOpen, setIsOpen] = useState<boolean | null>(null);
  const [nextOpen, setNextOpen] = useState<OpenState['nextOpening']>(null);
  const [tab, setTab] = useState<QueueColumn>('check_payment');
  const [error, setError] = useState<string | null>(null);
  // null until loaded, so the PC chip can't offer "Add PC" for a shop that already has one.
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [plan, setPlan] = useState<{ plan: string; expiresAt: string | null } | null>(null);
  const [, setNow] = useState(Date.now());
  const itemsRef = useRef(items);
  itemsRef.current = items;

  // `reason`: why the session ended (suspended, password reset, …), shown on the login page.
  const logout = useCallback(
    (reason?: string) => {
      clearSession(reason);
      router.replace('/dashboard/login');
    },
    [router],
  );

  const handle = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) logout(e.message);
      else setError(e instanceof ApiError ? e.message : t.errors.generic);
    },
    [logout],
  );

  // Session, first load and the live socket.
  useEffect(() => {
    const s = getSession();
    if (!s) return router.replace('/dashboard/login');
    // A temporary password (new login or reset) must be replaced before anything else.
    if (s.mustChangePassword) return router.replace('/dashboard/account?first=1');
    setSessionState(s);

    api<QueueItem[]>('/shop/queue', { token: s.token })
      .then((list) => {
        setItems(new Map(list.map((o) => [o.id, o])));
        setLoaded(true);
      })
      .catch(handle);
    api<AgentView[]>('/shop/agents', { token: s.token })
      .then(setAgents)
      .catch(handle);
    api<OpenState>('/shop/settings', { token: s.token })
      .then((st) => {
        setIsOpen(st.takingOrders);
        setNextOpen(st.isOpen ? null : st.nextOpening);
      })
      .catch(handle);
    api<{ shop: { plan: string; planExpiresAt: string | null } }>('/shop/me', { token: s.token })
      .then(({ shop }) => setPlan({ plan: shop.plan, expiresAt: shop.planExpiresAt }))
      .catch(() => undefined);

    const socket: Socket = io(`${API_ORIGIN}/dashboard`, { auth: { token: s.token }, transports: ['websocket'] });
    socket.on('connect', () => {
      setLive(true);
      // Catch up on anything missed while disconnected.
      api<QueueItem[]>('/shop/queue', { token: s.token })
        .then((list) => setItems(new Map(list.map((o) => [o.id, o]))))
        .catch(() => undefined);
    });
    socket.on('disconnect', () => setLive(false));
    socket.on('auth_error', (e: { message?: string }) => logout(e?.message));
    socket.on('agents', (list: AgentView[]) => setAgents(list));
    socket.on('order', (o: QueueItem) => {
      const prev = itemsRef.current.get(o.id);
      // A sound on each new order and each payment claim.
      const newOrder = o.column && !prev?.column;
      const newClaim = o.status === 'payment_claimed' && prev?.status !== 'payment_claimed';
      if (newOrder || newClaim) chime();
      setItems((m) => {
        const next = new Map(m);
        if (o.column) next.set(o.id, o);
        else next.delete(o.id);
        return next;
      });
    });
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      socket.close();
      clearInterval(tick);
    };
  }, [router, logout, handle]);

  const columns = useMemo(() => {
    const by: Record<QueueColumn, QueueItem[]> = { check_payment: [], printing: [], ready: [], to_collect: [] };
    for (const o of items.values()) if (o.column) by[o.column].push(o);
    // Payment claims first, oldest first: the customer at the counter has waited longest.
    by.check_payment.sort((a, b) => Number(!!b.claimedAt) - Number(!!a.claimedAt) || +new Date(a.claimedAt ?? a.createdAt) - +new Date(b.claimedAt ?? b.createdAt));
    for (const c of ['printing', 'ready', 'to_collect'] as const) by[c].sort((a, b) => +new Date(a.releasedAt ?? a.createdAt) - +new Date(b.releasedAt ?? b.createdAt));
    return by;
  }, [items]);

  const needsAction: Record<QueueColumn, number> = {
    check_payment: columns.check_payment.filter((o) => o.status === 'payment_claimed' || o.paymentMethod === 'counter').length,
    printing: columns.printing.filter((o) => o.status === 'failed').length,
    ready: 0,
    to_collect: columns.to_collect.length,
  };

  async function act(id: string, path: string) {
    if (!session) return;
    setError(null);
    try {
      const o = await api<QueueItem>(`/shop/orders/${id}/${path}`, { method: 'POST', token: session.token, json: {} });
      setItems((m) => {
        const next = new Map(m);
        if (o.column) next.set(o.id, o);
        else next.delete(o.id);
        return next;
      });
    } catch (e) {
      handle(e);
    }
  }

  /** File-level actions (reprint, mark failed); the updated card arrives over the socket. */
  async function fileAct(fileId: string, path: 'reprint' | 'fail', body?: { agentId: string; printer: string }) {
    if (!session) return;
    setError(null);
    try {
      await api(`/shop/files/${fileId}/${path}`, { method: 'POST', token: session.token, json: body ?? {} });
    } catch (e) {
      handle(e);
    }
  }

  async function simulate(id: string) {
    try {
      await api(`/dev/orders/${id}/simulate-print`, { method: 'POST' });
    } catch (e) {
      handle(e);
    }
  }

  async function toggleOpen() {
    if (!session || isOpen === null) return;
    try {
      const st = await api<OpenState>('/shop/settings', { method: 'PATCH', token: session.token, json: { isOpen: !isOpen } });
      setIsOpen(st.takingOrders);
      setNextOpen(st.isOpen ? null : st.nextOpening);
    } catch (e) {
      handle(e);
    }
  }

  async function downloadPoster() {
    if (!session) return;
    const res = await fetch(`${API_ORIGIN}/api/shop/poster.pdf`, { headers: { authorization: `Bearer ${session.token}` } });
    if (!res.ok) return setError(t.errors.generic);
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `${session.shop.slug}-qr-poster.pdf` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  if (!session) return null;

  const collect = columns.to_collect;
  const collectTotal = collect.reduce((s, o) => s + o.totalPaisa, 0);

  return (
    <div className="min-h-dvh">
      <header className="border-b border-hairline bg-sheet">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <InkStrip />
            <h1 className="truncate font-display text-lead font-semibold">{session.shop.name}</h1>
            <span className={`flex items-center gap-1.5 text-small ${live ? 'text-cyan-ink' : 'text-graphite'}`} aria-live="polite">
              <span aria-hidden className={`h-2 w-2 rounded-full ${live ? 'bg-cyan-ink' : 'bg-graphite'}`} />
              {live ? t.dashboard.live : t.dashboard.reconnecting}
            </span>
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4">
            {agents && <ShopPcs token={session.token} agents={agents} onChange={setAgents} />}
            {isOpen !== null && (
              <label className="flex min-h-11 items-center gap-2 text-small font-semibold">
                <input type="checkbox" role="switch" checked={isOpen} onChange={toggleOpen} className="peer sr-only" />
                <span aria-hidden className={`relative h-6 w-10 rounded-full transition-colors peer-focus-visible:outline-3 peer-focus-visible:outline-cyan-ink ${isOpen ? 'bg-cyan-ink' : 'bg-hairline'}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-transform ${isOpen ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
                </span>
                {t.dashboard.openToggle}
              </label>
            )}
            {isOpen && nextOpen && (
              <span className="text-small text-graphite">
                {t.dashboard.closedByHours(nextOpen.today ? nextOpen.time : nextOpen.tomorrow ? `tomorrow ${nextOpen.time}` : `${t.settings.hours.days[nextOpen.day]} ${nextOpen.time}`)}
              </span>
            )}
            <Link href="/dashboard/reports" className="flex min-h-11 items-center text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
              {t.dashboard.reportsLink}
            </Link>
            <Link href="/dashboard/settings" className="flex min-h-11 items-center text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
              {t.dashboard.settingsLink}
            </Link>
            <Link href="/dashboard/account" className="flex min-h-11 items-center text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
              {t.dashboard.accountLink}
            </Link>
            <button className="min-h-11 text-small font-semibold text-cyan-ink underline-offset-4 hover:underline" onClick={downloadPoster}>
              {t.dashboard.poster}
            </button>
            <button className="min-h-11 text-small text-graphite underline-offset-4 hover:underline" onClick={() => logout()}>
              {t.dashboard.logOut}
            </button>
          </div>
        </div>
      </header>

      {error && (
        <div className="mx-auto max-w-[1400px] px-4 pt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      {plan && <PlanNotice plan={plan.plan} expiresAt={plan.expiresAt} />}

      {/* Phone: the four columns as tabs. */}
      <div role="tablist" aria-label="Queue" className="sticky top-0 z-10 flex border-b border-hairline bg-paper lg:hidden">
        {QUEUE_COLUMNS.map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={tab === c}
            aria-controls={`col-${c}`}
            className={`flex min-h-12 flex-1 items-center justify-center gap-1.5 border-b-2 px-1 text-small font-semibold ${tab === c ? 'border-toner text-toner' : 'border-transparent text-graphite'}`}
            onClick={() => setTab(c)}
          >
            {t.dashboard.columns[c]}
            <Count column={c} n={columns[c].length} action={needsAction[c]} />
          </button>
        ))}
      </div>

      <main className="mx-auto grid max-w-[1400px] gap-4 px-4 py-4 lg:grid-cols-4">
        {QUEUE_COLUMNS.map((c) => (
          <section key={c} id={`col-${c}`} aria-labelledby={`h-${c}`} className={`${tab === c ? 'block' : 'hidden'} lg:block`}>
            <h2 id={`h-${c}`} className="hidden items-center gap-2 pb-3 text-small font-semibold text-graphite lg:flex">
              {t.dashboard.columns[c]}
              <Count column={c} n={columns[c].length} action={needsAction[c]} />
            </h2>
            {c === 'to_collect' && collect.length > 0 && (
              <p className="figures mb-3 text-lead font-semibold">{t.dashboard.collectTotal(collect.length, collectTotal)}</p>
            )}
            {!loaded ? (
              <Spinner className="text-graphite" />
            ) : columns[c].length === 0 ? (
              <p className="rounded-sheet border border-dashed border-hairline px-4 py-6 text-small text-graphite">{t.dashboard.emptyColumn[c]}</p>
            ) : (
              <ul className="grid gap-3">
                {columns[c].map((o) => (
                  <OrderCard
                    key={o.id}
                    order={o}
                    act={act}
                    fileAct={fileAct}
                    agents={agents ?? []}
                    simulate={process.env.NEXT_PUBLIC_DEV_TOOLS === 'true' && !agents?.some((a) => a.online) ? simulate : undefined}
                  />
                ))}
              </ul>
            )}
          </section>
        ))}
      </main>
    </div>
  );
}

/** A thin band when the shop's trial or plan is ending or has ended. Nothing is blocked; it's a reminder. */
function PlanNotice({ plan, expiresAt }: { plan: string; expiresAt: string | null }) {
  const state = planState(plan, expiresAt);
  if (state !== 'expiring' && state !== 'expired') return null;
  const date = new Date(expiresAt!).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Asia/Kathmandu' });
  return (
    <div className="mx-auto max-w-[1400px] px-4 pt-3">
      <p role="status" className="flex items-center gap-2 rounded-sheet border border-hairline bg-sheet px-4 py-2 text-small">
        <span aria-hidden className={`h-2.5 w-2.5 flex-none rounded-full ${state === 'expired' ? 'bg-magenta-ink' : 'bg-yellow-ink'}`} />
        {state === 'expired' ? t.dashboard.planExpired(plan, date) : t.dashboard.planExpiring(plan, date)}
      </p>
    </div>
  );
}

/** Column count; the column needing action shows it in its ink. */
function Count({ column, n, action }: { column: QueueColumn; n: number; action: number }) {
  if (n === 0) return null;
  const style =
    action > 0
      ? column === 'to_collect'
        ? 'bg-magenta-ink text-white'
        : column === 'printing'
          ? 'bg-magenta-ink text-white'
          : 'bg-yellow-ink text-toner'
      : 'bg-hairline text-toner';
  return <span className={`figures min-w-6 rounded-full px-1.5 text-center text-small leading-6 ${style}`}>{n}</span>;
}

