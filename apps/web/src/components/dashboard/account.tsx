'use client';

import { passwordError } from '@qrprint/shared/accounts';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import { clearSession, getSession, setSession, type Session } from '@/lib/session';
import { Button, ErrorNote, InkStrip, Spinner } from '../ui';

const a = t.account;
const field = 'min-h-12 w-full rounded-sheet border border-hairline bg-sheet px-3 text-base focus-visible:border-cyan-ink';
const label = 'text-small font-semibold text-graphite';

interface Login {
  id: string;
  phone: string;
  name: string;
  role: 'owner' | 'staff';
  disabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
}

/** Account: your own password, and (owners) the shop's logins. */
export function Account() {
  const router = useRouter();
  const first = useSearchParams().get('first') === '1';
  const [session, setSessionState] = useState<Session | null>(null);

  const signOut = useCallback(
    (reason?: string) => {
      clearSession(reason);
      router.replace('/dashboard/login');
    },
    [router],
  );

  useEffect(() => {
    const s = getSession();
    if (!s) return router.replace('/dashboard/login');
    setSessionState(s);
  }, [router]);

  if (!session) return null;
  const mustChange = first || !!session.mustChangePassword;

  return (
    <div className="min-h-dvh">
      <header className="border-b border-hairline bg-sheet">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <InkStrip />
          <h1 className="min-w-0 truncate font-display text-lead font-semibold">{session.shop.name}</h1>
          <span className="text-graphite" aria-hidden>
            /
          </span>
          <span className="font-display text-lead text-graphite">{a.title}</span>
          {!mustChange && (
            <Link href="/dashboard" className="ml-auto flex min-h-11 items-center text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
              {a.back}
            </Link>
          )}
        </div>
      </header>
      <main className="mx-auto grid max-w-3xl gap-5 px-4 py-6">
        <PasswordSection
          session={session}
          mustChange={mustChange}
          onChanged={(token) => {
            const next = { ...session, token, mustChangePassword: false };
            setSession(next);
            setSessionState(next);
            if (mustChange) router.replace('/dashboard');
          }}
          onSignedOut={signOut}
        />
        {!mustChange && <LoginsSection session={session} onSignedOut={signOut} />}
      </main>
    </div>
  );
}

function PasswordSection({ session, mustChange, onChanged, onSignedOut }: { session: Session; mustChange: boolean; onChanged: (token: string) => void; onSignedOut: (reason?: string) => void }) {
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    const problem = passwordError(form.next, session.user.phone) ?? (form.next !== form.confirm ? a.mismatch : null);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ accessToken: string }>('/auth/password', { method: 'POST', token: session.token, json: { currentPassword: form.current, newPassword: form.next } });
      setForm({ current: '', next: '', confirm: '' });
      setDone(true);
      onChanged(res.accessToken);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSignedOut(err.message);
      setError(err instanceof ApiError ? err.message : t.errors.generic);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="pw" className="rounded-sheet border border-hairline bg-sheet p-5">
      <h2 id="pw" className="font-display text-title font-semibold">
        {mustChange ? a.firstTitle : a.passwordTitle}
      </h2>
      {mustChange && <p className="mt-2 text-graphite">{a.firstNote}</p>}
      <form onSubmit={submit} className="mt-4 grid gap-4 sm:max-w-sm">
        <label className="grid gap-1">
          <span className={label}>{mustChange ? a.currentTemporary : a.current}</span>
          <input className={field} type="password" autoComplete="current-password" required value={form.current} onChange={(e) => setForm({ ...form, current: e.target.value })} />
        </label>
        <label className="grid gap-1">
          <span className={label}>{a.newPassword}</span>
          <input className={field} type="password" autoComplete="new-password" required value={form.next} onChange={(e) => setForm({ ...form, next: e.target.value })} />
          <span className="text-small text-graphite">{t.signup.passwordHint}</span>
        </label>
        <label className="grid gap-1">
          <span className={label}>{a.confirm}</span>
          <input className={field} type="password" autoComplete="new-password" required value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
        </label>
        {error && <ErrorNote>{error}</ErrorNote>}
        {done && (
          <p role="status" className="text-small font-semibold text-cyan-ink">
            {a.changed}
          </p>
        )}
        <Button type="submit" busy={busy}>
          {busy && <Spinner />}
          {a.change}
        </Button>
      </form>
    </section>
  );
}

function LoginsSection({ session, onSignedOut }: { session: Session; onSignedOut: (reason?: string) => void }) {
  const [logins, setLogins] = useState<Login[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [temp, setTemp] = useState<{ who: string; password: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const isOwner = session.user.role === 'owner';

  const fail = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) return onSignedOut(err.message);
      setError(err instanceof ApiError ? err.message : t.errors.generic);
    },
    [onSignedOut],
  );
  const load = useCallback(() => api<Login[]>('/shop/users', { token: session.token }).then(setLogins).catch(fail), [session.token, fail]);
  useEffect(() => void load(), [load]);

  async function act(l: Login, path: string, method: 'PATCH' | 'POST' | 'DELETE', json?: unknown) {
    setBusyId(l.id);
    setError(null);
    try {
      const res = await api<{ temporaryPassword?: string } | null>(`/shop/users/${l.id}${path}`, { method, token: session.token, json });
      if (res?.temporaryPassword) setTemp({ who: l.name || l.phone, password: res.temporaryPassword });
      await load();
    } catch (err) {
      fail(err);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section aria-labelledby="logins" className="rounded-sheet border border-hairline bg-sheet p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="logins" className="font-display text-title font-semibold">
          {a.staffTitle}
        </h2>
        {isOwner && !adding && (
          <Button variant="outline" className="ml-auto" onClick={() => setAdding(true)}>
            {a.add}
          </Button>
        )}
      </div>
      <p className="mt-2 text-small text-graphite">{isOwner ? a.staffNote : a.staffViewOnly}</p>

      {temp && <TemporaryPassword who={temp.who} password={temp.password} onDone={() => setTemp(null)} />}
      {adding && (
        <AddLogin
          token={session.token}
          onCancel={() => setAdding(false)}
          onAdded={(who, password) => {
            setAdding(false);
            setTemp({ who, password });
            void load();
          }}
          onError={fail}
        />
      )}
      {error && <ErrorNote className="mt-3">{error}</ErrorNote>}

      {!logins ? (
        <p className="mt-4 flex items-center gap-2 text-graphite">
          <Spinner /> …
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-hairline border-y border-hairline">
          {logins.map((l) => {
            const self = l.id === session.user.id;
            const who = l.name || l.phone;
            return (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {who} {self && <span className="font-normal text-graphite">({a.you})</span>}
                  </p>
                  <p className="figures text-small text-graphite">
                    {l.phone} · {l.role === 'owner' ? a.owner : a.staff}
                    {l.disabled && <span className="font-semibold text-magenta-ink"> · {a.off}</span>}
                    {l.mustChangePassword && !l.disabled && <span> · {a.mustChange}</span>}
                    {' · '}
                    {l.lastLoginAt ? a.lastLogin(new Date(l.lastLoginAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kathmandu' })) : a.neverLoggedIn}
                  </p>
                </div>
                {isOwner && !self && (
                  <div className="flex flex-wrap items-center gap-x-3 text-small font-semibold">
                    {busyId === l.id && <Spinner />}
                    <button className="min-h-11 text-cyan-ink underline-offset-4 hover:underline" disabled={!!busyId} onClick={() => confirm(a.resetConfirm(who)) && act(l, '/reset-password', 'POST')}>
                      {a.reset}
                    </button>
                    <button className="min-h-11 text-cyan-ink underline-offset-4 hover:underline" disabled={!!busyId} onClick={() => act(l, '', 'PATCH', { role: l.role === 'owner' ? 'staff' : 'owner' })}>
                      {l.role === 'owner' ? a.makeStaff : a.makeOwner}
                    </button>
                    <button className="min-h-11 text-cyan-ink underline-offset-4 hover:underline" disabled={!!busyId} onClick={() => act(l, '', 'PATCH', { disabled: !l.disabled })}>
                      {l.disabled ? a.turnOn : a.turnOff}
                    </button>
                    <button className="min-h-11 text-magenta-ink underline-offset-4 hover:underline" disabled={!!busyId} onClick={() => confirm(a.removeConfirm(who)) && act(l, '', 'DELETE')}>
                      {a.remove}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function AddLogin({ token, onCancel, onAdded, onError }: { token: string; onCancel: () => void; onAdded: (who: string, password: string) => void; onError: (e: unknown) => void }) {
  const [form, setForm] = useState({ name: '', phone: '', role: 'staff' as 'staff' | 'owner' });
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api<{ temporaryPassword: string }>('/shop/users', { method: 'POST', token, json: form });
      onAdded(form.name || form.phone, res.temporaryPassword);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 rounded-sheet border border-hairline p-4 sm:grid-cols-[1fr_1fr_auto]">
      <h3 className="font-semibold sm:col-span-3">{a.addTitle}</h3>
      <label className="grid gap-1">
        <span className={label}>{a.name}</span>
        <input className={field} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </label>
      <label className="grid gap-1">
        <span className={label}>{a.phone}</span>
        <input className={field} required type="tel" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
      </label>
      <label className="grid gap-1">
        <span className={label}>{a.role}</span>
        <select className={field} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'staff' | 'owner' })}>
          <option value="staff">{a.staff}</option>
          <option value="owner">{a.owner}</option>
        </select>
      </label>
      <div className="flex gap-3 sm:col-span-3">
        <Button type="submit" busy={busy}>
          {busy && <Spinner />}
          {a.create}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {a.cancel}
        </Button>
      </div>
    </form>
  );
}

/** Shown once after creating or resetting a login. */
export function TemporaryPassword({ who, password, onDone }: { who: string; password: string; onDone: () => void }) {
  return (
    <div role="status" className="mt-4 rounded-sheet border-2 border-cyan-ink p-4">
      <p className="font-semibold">{a.tempTitle(who)}</p>
      <p className="figures mt-2 select-all font-display text-title tracking-wider">{password}</p>
      <p className="mt-2 text-small text-graphite">{a.tempNote}</p>
      <Button variant="outline" className="mt-3" onClick={onDone}>
        {a.done}
      </Button>
    </div>
  );
}
