'use client';

import { PLANS, TRIAL_DAYS } from '@qrprint/shared/accounts';
import { formatRupees } from '@qrprint/shared/price';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { adminApi } from '@/lib/admin-session';
import { Button, ErrorNote } from '../ui';
import { actionLabel, Card, detailsText, field, labelCls, linkCls, Loading, TempPassword, useAction, useAdminData, type AuditEntry } from './common';
import { AdminShell, ago, fmtDate, StatusBadge } from './shell';

interface ShopUser {
  id: string;
  phone: string;
  name: string;
  role: 'owner' | 'staff';
  disabled: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
}
interface Detail {
  shop: {
    id: string;
    name: string;
    slug: string;
    address: string;
    phone: string;
    status: 'pending' | 'active' | 'suspended' | 'rejected';
    statusReason: string | null;
    loginMessage: string | null;
    isOpen: boolean;
    plan: string;
    planExpiresAt: string | null;
    planState: 'none' | 'ok' | 'expiring' | 'expired';
    adminNotes: string | null;
    activatedAt: string | null;
    createdAt: string;
    shopUrl: string;
    prices: { colorMode: string; sides: string; pricePerPagePaisa: number }[];
    minOrderPaisa: number;
  };
  stats30d: { orders: number; paidPaisa: number; pages: number; failedPrints: number };
  users: ShopUser[];
  agents: { id: string; deviceName: string; version: string | null; online: boolean; lastSeenAt: string | null; printers: string[]; paired: boolean }[];
  recentOrders: { id: string; pickupCode: string; status: string; paymentStatus: string; paymentMethod: string | null; totalPaisa: number; files: number; pages: number; createdAt: string }[];
  activity: AuditEntry[];
}

const PLAN_LABEL: Record<string, string> = { trial: 'Trial', monthly: 'Monthly', yearly: 'Yearly', free: 'Free' };
/** The plan end date as yyyy-mm-dd in Kathmandu, for a date input. */
const toDateInput = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' }) : '');

export function AdminShopDetail({ id }: { id: string }) {
  const { data, error, setData } = useAdminData<Detail>(`/shops/${id}`);
  return (
    <AdminShell title={data?.shop.name ?? 'Shop'} actions={<Link href="/admin/shops" className={`text-small font-semibold ${linkCls}`}>All shops</Link>}>
      {() => (error ? <ErrorNote>{error}</ErrorNote> : !data ? <Loading /> : <Body data={data} onChange={setData} />)}
    </AdminShell>
  );
}

function Body({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { shop, stats30d } = data;
  return (
    <div className="grid gap-5">
      <StatusPanel data={data} onChange={onChange} />
      <section aria-label="Last 30 days" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Orders, 30 days" value={String(stats30d.orders)} />
        <Stat label="Paid, 30 days" value={formatRupees(stats30d.paidPaisa)} />
        <Stat label="Pages printed, 30 days" value={String(stats30d.pages)} />
        <Stat label="Failed prints, 30 days" value={String(stats30d.failedPrints)} warn={stats30d.failedPrints > 0} />
      </section>
      <div className="grid gap-5 lg:grid-cols-2">
        <DetailsForm data={data} onChange={onChange} />
        <div className="grid content-start gap-5">
          <PlanForm data={data} onChange={onChange} />
          <NotesForm data={data} onChange={onChange} />
        </div>
      </div>
      <Logins data={data} onChange={onChange} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Pcs data={data} onChange={onChange} />
        <Card title="Prices" id="prices">
          <ul className="grid gap-1 text-small">
            {shop.prices.map((p) => (
              <li key={`${p.colorMode}-${p.sides}`} className="flex justify-between">
                <span>
                  {p.colorMode === 'color' ? 'Colour' : 'Black and white'}, {p.sides === 'double' ? 'both sides' : 'one side'}
                </span>
                <span className="figures">{formatRupees(p.pricePerPagePaisa)} a page</span>
              </li>
            ))}
            <li className="flex justify-between text-graphite">
              <span>Smallest order</span>
              <span className="figures">{formatRupees(shop.minOrderPaisa)}</span>
            </li>
          </ul>
        </Card>
      </div>
      <RecentOrders data={data} />
      <Card title="Activity" id="activity" actions={<Link href={`/admin/activity?shopId=${shop.id}`} className={`text-small font-semibold ${linkCls}`}>See all</Link>}>
        <ActivityList items={data.activity} />
      </Card>
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-sheet border border-hairline bg-sheet p-4">
      <p className="text-small text-graphite">{label}</p>
      <p className={`figures mt-1 font-display text-lead font-semibold ${warn ? 'text-magenta-ink' : ''}`}>{value}</p>
    </div>
  );
}

/* ---------- Status: approve, reject, suspend, reactivate ---------- */

function StatusPanel({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { shop } = data;
  const { busy, run, ErrorBox } = useAction();
  const [asking, setAsking] = useState<'reject' | 'suspend' | null>(null);
  const [reason, setReason] = useState('');

  const act = async (action: 'approve' | 'reject' | 'suspend' | 'reactivate', why?: string) => {
    const next = await run(action, () => adminApi<Detail>(`/shops/${shop.id}/status`, { method: 'POST', json: { action, reason: why } }));
    if (next) {
      onChange(next);
      setAsking(null);
      setReason('');
    }
  };

  const tone = shop.status === 'pending' ? 'border-yellow-ink' : shop.status === 'suspended' ? 'border-magenta-ink' : 'border-hairline';
  return (
    <section aria-label="Status" className={`rounded-sheet border-2 bg-sheet p-4 ${tone}`}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <StatusBadge status={shop.status} />
        <a href={shop.shopUrl} target="_blank" rel="noreferrer" className={`text-small ${linkCls}`}>
          {shop.shopUrl.replace(/^https?:\/\//, '')}
        </a>
        <span className="text-small text-graphite">
          Signed up {fmtDate(shop.createdAt)}
          {shop.activatedAt && ` · approved ${fmtDate(shop.activatedAt)}`}
          {shop.status === 'active' && ` · ${shop.isOpen ? 'taking orders' : 'closed for orders'}`}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {(shop.status === 'pending' || shop.status === 'rejected') && (
            <Button busy={busy === 'approve'} onClick={() => act('approve', undefined)}>
              Approve shop
            </Button>
          )}
          {shop.status === 'pending' && (
            <Button variant="outline" onClick={() => setAsking('reject')}>
              Reject
            </Button>
          )}
          {shop.status === 'active' && (
            <Button variant="outline" onClick={() => setAsking('suspend')}>
              Suspend
            </Button>
          )}
          {shop.status === 'suspended' && (
            <Button busy={busy === 'reactivate'} onClick={() => act('reactivate', undefined)}>
              Reactivate
            </Button>
          )}
        </div>
      </div>
      {shop.status === 'pending' && <p className="mt-2 text-small text-graphite">The owner can log in once you approve. The {TRIAL_DAYS}-day trial starts then.</p>}
      {shop.loginMessage && (
        <p className="mt-2 text-small">
          <span className="font-semibold">The owner sees: </span>
          {shop.loginMessage}
        </p>
      )}
      {asking && (
        <form
          className="mt-4 grid gap-2 border-t border-hairline pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void act(asking, reason.trim());
          }}
        >
          <label className="grid gap-1">
            <span className={labelCls}>{asking === 'reject' ? 'Why is this sign-up rejected?' : 'Why is this shop suspended?'}</span>
            <input
              autoFocus
              required
              minLength={3}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className={field}
              placeholder={asking === 'reject' ? 'e.g. We could not confirm the shop address' : 'e.g. Plan payment is overdue'}
            />
            <span className="text-small text-graphite">The owner sees this when they try to log in.{asking === 'suspend' && ' Everyone logged in is signed out now, and customers cannot order.'}</span>
          </label>
          <div className="flex gap-2">
            <Button type="submit" busy={busy === asking}>
              {asking === 'reject' ? 'Reject sign-up' : 'Suspend shop'}
            </Button>
            <Button type="button" variant="outline" onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      <ErrorBox />
    </section>
  );
}

/* ---------- Edit details, plan, notes ---------- */

function DetailsForm({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { shop } = data;
  const [v, setV] = useState({ name: shop.name, slug: shop.slug, address: shop.address, phone: shop.phone });
  const [saved, setSaved] = useState(false);
  const { busy, run, ErrorBox } = useAction();
  useEffect(() => setV({ name: shop.name, slug: shop.slug, address: shop.address, phone: shop.phone }), [shop.name, shop.slug, shop.address, shop.phone]);
  const dirty = v.name !== shop.name || v.slug !== shop.slug || v.address !== shop.address || v.phone !== shop.phone;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const changed = Object.fromEntries(Object.entries(v).filter(([k, val]) => val !== shop[k as keyof typeof v]));
    const confirmText = v.slug !== shop.slug ? `Change the web address to /s/${v.slug}? Printed QR codes with the old address stop working.` : undefined;
    const next = await run('save', () => adminApi<Detail>(`/shops/${shop.id}`, { method: 'PATCH', json: changed }), confirmText);
    if (next) {
      onChange(next);
      setSaved(true);
    }
  };

  const input = (key: keyof typeof v, label: string, extra: Record<string, unknown> = {}) => (
    <label className="grid gap-1">
      <span className={labelCls}>{label}</span>
      <input
        value={v[key]}
        onChange={(e) => {
          setSaved(false);
          setV({ ...v, [key]: e.target.value });
        }}
        className={field}
        {...extra}
      />
    </label>
  );

  return (
    <Card title="Shop details" id="details">
      <form onSubmit={save} className="grid gap-3">
        {input('name', 'Shop name', { required: true, minLength: 2, maxLength: 80 })}
        {input('slug', 'Web address', { required: true, pattern: '[a-z0-9][a-z0-9-]{1,38}[a-z0-9]', title: 'Small letters, numbers and dashes' })}
        {input('address', 'Address', { maxLength: 200 })}
        {input('phone', 'Shop phone', { maxLength: 30, inputMode: 'tel' })}
        <div className="flex items-center gap-3">
          <Button type="submit" busy={busy === 'save'} disabled={!dirty}>
            Save details
          </Button>
          {saved && !dirty && <span className="text-small text-graphite">Saved.</span>}
        </div>
        <ErrorBox />
      </form>
    </Card>
  );
}

function PlanForm({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { shop } = data;
  const [plan, setPlan] = useState(shop.plan);
  const [until, setUntil] = useState(toDateInput(shop.planExpiresAt));
  const [saved, setSaved] = useState(false);
  const { busy, run, ErrorBox } = useAction();
  useEffect(() => {
    setPlan(shop.plan);
    setUntil(toDateInput(shop.planExpiresAt));
  }, [shop.plan, shop.planExpiresAt]);
  const dirty = plan !== shop.plan || until !== toDateInput(shop.planExpiresAt);

  const extend = (days: number) => {
    const base = shop.planExpiresAt && new Date(shop.planExpiresAt) > new Date() ? new Date(shop.planExpiresAt) : new Date();
    setUntil(toDateInput(new Date(base.getTime() + days * 86_400_000).toISOString()));
    setSaved(false);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const next = await run('plan', () => adminApi<Detail>(`/shops/${shop.id}`, { method: 'PATCH', json: { plan, planExpiresAt: until || null } }));
    if (next) {
      onChange(next);
      setSaved(true);
    }
  };

  const state =
    shop.planState === 'expired'
      ? { text: `Ended ${fmtDate(shop.planExpiresAt)}. The owner sees a reminder; orders still work.`, cls: 'font-semibold text-magenta-ink' }
      : shop.planState === 'expiring'
        ? { text: `Ends ${fmtDate(shop.planExpiresAt)}, within 7 days.`, cls: 'font-semibold' }
        : shop.planExpiresAt
          ? { text: `Runs until ${fmtDate(shop.planExpiresAt)}.`, cls: 'text-graphite' }
          : { text: shop.status === 'pending' ? 'The trial starts when the shop is approved.' : 'No end date.', cls: 'text-graphite' };

  return (
    <Card title="Plan" id="plan">
      <p className={`mb-3 text-small ${state.cls}`}>{state.text}</p>
      <form onSubmit={save} className="grid gap-3">
        <div className="grid grid-cols-2 gap-3">
          <label className="grid gap-1">
            <span className={labelCls}>Plan</span>
            <select
              value={plan}
              onChange={(e) => {
                setPlan(e.target.value);
                setSaved(false);
              }}
              className={field}
            >
              {PLANS.map((p) => (
                <option key={p} value={p}>
                  {PLAN_LABEL[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className={labelCls}>Valid through</span>
            <input
              type="date"
              value={until}
              onChange={(e) => {
                setUntil(e.target.value);
                setSaved(false);
              }}
              className={field}
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-small">
          <span className="text-graphite">Extend by</span>
          {[
            [30, '30 days'],
            [365, '1 year'],
          ].map(([d, l]) => (
            <button key={l} type="button" onClick={() => extend(d as number)} className="min-h-9 rounded-sheet border border-hairline px-3 hover:border-cyan-ink">
              {l}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setUntil('');
              setSaved(false);
            }}
            className="min-h-9 px-2 text-graphite hover:text-toner"
          >
            No end date
          </button>
        </div>
        <div className="flex items-center gap-3">
          <Button type="submit" busy={busy === 'plan'} disabled={!dirty}>
            Save plan
          </Button>
          {saved && !dirty && <span className="text-small text-graphite">Saved.</span>}
        </div>
        <ErrorBox />
      </form>
    </Card>
  );
}

function NotesForm({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { shop } = data;
  const [notes, setNotes] = useState(shop.adminNotes ?? '');
  const [saved, setSaved] = useState(false);
  const { busy, run, ErrorBox } = useAction();
  const dirty = notes !== (shop.adminNotes ?? '');
  return (
    <Card title="Admin notes" id="notes">
      <form
        className="grid gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const next = await run('notes', () => adminApi<Detail>(`/shops/${shop.id}`, { method: 'PATCH', json: { adminNotes: notes } }));
          if (next) {
            onChange(next);
            setSaved(true);
          }
        }}
      >
        <label className="grid gap-1">
          <span className="sr-only">Notes</span>
          <textarea
            value={notes}
            maxLength={5000}
            rows={4}
            onChange={(e) => {
              setNotes(e.target.value);
              setSaved(false);
            }}
            className={`${field} py-2`}
            placeholder="Payments received, calls, anything the next admin should know. Only admins see this."
          />
        </label>
        <div className="flex items-center gap-3">
          <Button type="submit" variant="outline" busy={busy === 'notes'} disabled={!dirty}>
            Save notes
          </Button>
          {saved && !dirty && <span className="text-small text-graphite">Saved.</span>}
        </div>
        <ErrorBox />
      </form>
    </Card>
  );
}

/* ---------- Logins ---------- */

function Logins({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { shop, users } = data;
  const { busy, run, ErrorBox } = useAction();
  const [temp, setTemp] = useState<{ who: string; password: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', role: 'staff' as 'owner' | 'staff' });

  const refresh = async () => onChange(await adminApi<Detail>(`/shops/${shop.id}`));
  const owners = users.filter((u) => u.role === 'owner' && !u.disabled).length;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const res = await run('add', () => adminApi<{ user: ShopUser; temporaryPassword: string }>(`/shops/${shop.id}/users`, { method: 'POST', json: { ...form, phone: form.phone.replace(/\D/g, '') } }));
    if (res) {
      setTemp({ who: res.user.name, password: res.temporaryPassword });
      setAdding(false);
      setForm({ name: '', phone: '', role: 'staff' });
      await refresh();
    }
  };

  const userAction = async (u: ShopUser, key: string, fn: () => Promise<unknown>, confirmText?: string) => {
    const res = await run(`${key}:${u.id}`, fn, confirmText);
    if (res === undefined) return;
    if (res && typeof res === 'object' && 'temporaryPassword' in res) setTemp({ who: u.name, password: (res as { temporaryPassword: string }).temporaryPassword });
    await refresh();
  };

  return (
    <Card
      title="Logins"
      id="logins"
      actions={
        !adding && (
          <Button variant="outline" onClick={() => setAdding(true)}>
            Add login
          </Button>
        )
      }
    >
      {temp && <TempPassword who={temp.who} password={temp.password} onDone={() => setTemp(null)} />}
      {adding && (
        <form onSubmit={add} className="mb-4 grid gap-3 rounded-sheet border border-hairline p-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
          <label className="grid gap-1">
            <span className={labelCls}>Name</span>
            <input required minLength={2} maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={field} />
          </label>
          <label className="grid gap-1">
            <span className={labelCls}>Mobile number</span>
            <input required inputMode="numeric" pattern="9[0-9]{9}" title="10 digits starting with 9" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={`${field} figures`} />
          </label>
          <label className="grid gap-1">
            <span className={labelCls}>Role</span>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'owner' | 'staff' })} className={field}>
              <option value="staff">Staff</option>
              <option value="owner">Owner</option>
            </select>
          </label>
          <div className="flex gap-2">
            <Button type="submit" busy={busy === 'add'}>
              Create
            </Button>
            <Button type="button" variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {users.length === 0 ? (
        <p className="text-small text-graphite">This shop has no logins. Add an owner so someone can run it.</p>
      ) : (
        <ul className="divide-y divide-hairline">
          {users.map((u) => {
            const lastOwner = u.role === 'owner' && !u.disabled && owners <= 1;
            const b = (key: string) => busy === `${key}:${u.id}`;
            return (
              <li key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-48">
                  <p className={`font-semibold ${u.disabled ? 'text-graphite line-through' : ''}`}>{u.name}</p>
                  <p className="figures text-small text-graphite">{u.phone}</p>
                </div>
                <div className="flex flex-wrap gap-x-3 text-small">
                  <span className="font-semibold">{u.role === 'owner' ? 'Owner' : 'Staff'}</span>
                  {u.disabled && <span className="font-semibold text-magenta-ink">Turned off</span>}
                  {u.mustChangePassword && <span className="text-graphite">Must choose a password</span>}
                  <span className="text-graphite">{u.lastLoginAt ? `Last login ${ago(u.lastLoginAt)}` : 'Never logged in'}</span>
                </div>
                <div className="ml-auto flex flex-wrap gap-1 text-small">
                  <Small onClick={() => userAction(u, 'reset', () => adminApi(`/shop-users/${u.id}/reset-password`, { method: 'POST' }), `Give ${u.name} a new temporary password? They are signed out everywhere.`)} busy={b('reset')}>
                    Reset password
                  </Small>
                  <Small onClick={() => userAction(u, 'signout', () => adminApi(`/shop-users/${u.id}/sign-out`, { method: 'POST' }), `Sign ${u.name} out on every device?`)} busy={b('signout')}>
                    Sign out
                  </Small>
                  <Small
                    disabled={lastOwner}
                    title={lastOwner ? 'A shop needs at least one owner' : undefined}
                    onClick={() => userAction(u, 'role', () => adminApi(`/shop-users/${u.id}`, { method: 'PATCH', json: { role: u.role === 'owner' ? 'staff' : 'owner' } }))}
                    busy={b('role')}
                  >
                    {u.role === 'owner' ? 'Make staff' : 'Make owner'}
                  </Small>
                  <Small
                    disabled={lastOwner && !u.disabled}
                    title={lastOwner ? 'A shop needs at least one owner' : undefined}
                    onClick={() => userAction(u, 'toggle', () => adminApi(`/shop-users/${u.id}`, { method: 'PATCH', json: { disabled: !u.disabled } }), u.disabled ? undefined : `Turn off ${u.name}? They are signed out at once.`)}
                    busy={b('toggle')}
                  >
                    {u.disabled ? 'Turn on' : 'Turn off'}
                  </Small>
                  <Small
                    danger
                    disabled={lastOwner}
                    title={lastOwner ? 'A shop needs at least one owner' : undefined}
                    onClick={() => userAction(u, 'remove', () => adminApi(`/shop-users/${u.id}`, { method: 'DELETE' }).then(() => null), `Remove the login for ${u.name}? They are signed out at once.`)}
                    busy={b('remove')}
                  >
                    Remove
                  </Small>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <ErrorBox />
    </Card>
  );
}

function Small({ children, onClick, busy, disabled, danger, title }: { children: string; onClick: () => void; busy?: boolean; disabled?: boolean; danger?: boolean; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      title={title}
      className={`min-h-9 rounded-sheet border border-hairline px-3 disabled:opacity-50 ${danger ? 'text-magenta-ink hover:border-magenta-ink' : 'hover:border-cyan-ink'}`}
    >
      {busy ? '…' : children}
    </button>
  );
}

/* ---------- PCs, orders, activity ---------- */

function Pcs({ data, onChange }: { data: Detail; onChange: (d: Detail) => void }) {
  const { busy, run, ErrorBox } = useAction();
  return (
    <Card title="Shop PCs" id="pcs">
      {data.agents.length === 0 ? (
        <p className="text-small text-graphite">No PC is set up. The owner pairs one from Settings in their dashboard.</p>
      ) : (
        <ul className="divide-y divide-hairline">
          {data.agents.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-small">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <span aria-hidden className={`h-2 w-2 rounded-full ${a.online ? 'bg-cyan-ink' : 'bg-graphite/40'}`} />
                {a.deviceName}
              </span>
              <span className="text-graphite">
                {!a.paired ? 'Waiting to pair' : a.online ? 'Online' : `Offline, last seen ${ago(a.lastSeenAt)}`}
                {a.version && ` · v${a.version}`}
              </span>
              {a.printers.length > 0 && <span className="w-full text-graphite">Printers: {a.printers.join(', ')}</span>}
              <span className="ml-auto">
                <Small
                  danger
                  busy={busy === a.id}
                  onClick={async () => {
                    const ok = await run(a.id, () => adminApi(`/agents/${a.id}`, { method: 'DELETE' }).then(() => true), `Remove ${a.deviceName}? It stops printing until it is paired again.`);
                    if (ok) onChange(await adminApi<Detail>(`/shops/${data.shop.id}`));
                  }}
                >
                  Remove
                </Small>
              </span>
            </li>
          ))}
        </ul>
      )}
      <ErrorBox />
    </Card>
  );
}

const ORDER_STATUS: Record<string, string> = {
  awaiting_payment: 'Waiting for payment',
  payment_claimed: 'Check payment',
  queued: 'Waiting to print',
  printing: 'Printing',
  ready: 'Ready',
  completed: 'Collected',
  failed: 'Print failed',
  expired: 'Expired',
};
const PAYMENT_STATUS: Record<string, string> = { unpaid: 'Not paid', claimed: 'Customer says paid', paid: 'Paid', written_off: 'Written off' };
const PAYMENT_METHOD: Record<string, string> = { static_qr: 'QR', counter: 'counter', pickup: 'at pickup', khalti: 'Khalti', esewa: 'eSewa', fonepay: 'Fonepay' };

function RecentOrders({ data }: { data: Detail }) {
  return (
    <Card title="Recent orders" id="orders">
      {data.recentOrders.length === 0 ? (
        <p className="text-small text-graphite">No orders yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-small">
            <thead className="text-graphite">
              <tr className="border-b border-hairline">
                <th className="py-2 pr-4 font-semibold">Code</th>
                <th className="py-2 pr-4 font-semibold">Status</th>
                <th className="py-2 pr-4 font-semibold">Payment</th>
                <th className="py-2 pr-4 text-right font-semibold">Pages</th>
                <th className="py-2 pr-4 text-right font-semibold">Total</th>
                <th className="py-2 font-semibold">Placed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {data.recentOrders.map((o) => (
                <tr key={o.id}>
                  <td className="figures py-2 pr-4 font-display font-semibold">{o.pickupCode}</td>
                  <td className="py-2 pr-4">{ORDER_STATUS[o.status] ?? o.status}</td>
                  <td className="py-2 pr-4 text-graphite">
                    {PAYMENT_STATUS[o.paymentStatus] ?? o.paymentStatus}
                    {o.paymentMethod && ` · ${PAYMENT_METHOD[o.paymentMethod] ?? o.paymentMethod}`}
                  </td>
                  <td className="figures py-2 pr-4 text-right">{o.pages}</td>
                  <td className="figures py-2 pr-4 text-right">{formatRupees(o.totalPaisa)}</td>
                  <td className="py-2 text-graphite">{fmtDate(o.createdAt, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function ActivityList({ items, showShop }: { items: AuditEntry[]; showShop?: boolean }) {
  if (items.length === 0) return <p className="text-small text-graphite">Nothing yet.</p>;
  return (
    <ol className="divide-y divide-hairline text-small">
      {items.map((e) => {
        const d = (e.details ?? {}) as Record<string, unknown>;
        return (
          <li key={e.id} className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[10rem_1fr]">
            <span className="text-graphite">{fmtDate(e.createdAt, true)}</span>
            <span>
              <span className="font-semibold">{actionLabel(e.action)}</span>
              <span className="text-graphite"> by {e.actorName || e.actor}</span>
              {showShop && e.shopId && (
                <>
                  {' · '}
                  <Link href={`/admin/shops/${e.shopId}`} className={linkCls}>
                    {e.shopName ?? 'deleted shop'}
                  </Link>
                </>
              )}
              {detailsText(d) && <span className="block break-words text-graphite">{detailsText(d)}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
