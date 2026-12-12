'use client';

import { formatRupees } from '@qrprint/shared/price';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { t } from '@/i18n';
import { ApiError } from '@/lib/api';
import { adminApi } from '@/lib/admin-session';
import { ErrorNote, Spinner } from '../ui';
import { BarChart } from './bar-chart';
import { AdminShell, ago } from './shell';

interface Overview {
  shops: { byStatus: Record<string, number>; total: number; signups7d: number; active7d: number; planExpired: number; planExpiringSoon: number };
  orders: { today: number; last7d: number; last30d: number; paid30dPaisa: number; pages30d: number };
  pcs: { paired: number; online: number };
  failedPrints7d: number;
  series: { day: string; orders: number; paidPaisa: number }[];
  topShops: { id: string; name: string; slug: string; orders30d: number }[];
  pending: { id: string; name: string; slug: string; address: string; owner: { name: string; phone: string } | null; createdAt: string }[];
}

const num = (n: number) => n.toLocaleString('en-IN');
const dayLabel = (d: string) => new Date(`${d}T12:00:00+05:45`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kathmandu' });
const compactRs = (paisa: number) => (paisa >= 100_000_00 ? `Rs ${(paisa / 100_000_00).toFixed(1)}L` : paisa >= 1_000_00 ? `Rs ${Math.round(paisa / 1_000_00)}K` : formatRupees(paisa));

export function AdminOverview() {
  return <AdminShell title="Overview">{() => <OverviewBody />}</AdminShell>;
}

function OverviewBody() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      adminApi<Overview>('/overview')
        .then(setData)
        .catch((e) => setError(e instanceof ApiError ? e.message : t.errors.generic));
    void load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, []);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!data)
    return (
      <p className="flex items-center gap-2 text-graphite">
        <Spinner /> Loading…
      </p>
    );

  const pending = data.shops.byStatus.pending ?? 0;
  return (
    <div className="grid gap-6">
      {pending > 0 && (
        <section aria-labelledby="pending" className="rounded-sheet border-2 border-yellow-ink bg-sheet p-4">
          <div className="flex flex-wrap items-baseline gap-3">
            <h2 id="pending" className="font-display text-lead font-semibold">
              {pending} {pending === 1 ? 'shop is' : 'shops are'} waiting for approval
            </h2>
            <Link href="/admin/shops?status=pending" className="ml-auto text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
              See all
            </Link>
          </div>
          <ul className="mt-3 divide-y divide-hairline">
            {data.pending.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <Link href={`/admin/shops/${p.id}`} className="font-semibold text-cyan-ink underline-offset-4 hover:underline">
                  {p.name}
                </Link>
                <span className="text-small text-graphite">{p.address}</span>
                <span className="figures text-small text-graphite">
                  {p.owner?.name} · {p.owner?.phone}
                </span>
                <span className="ml-auto text-small text-graphite">signed up {ago(p.createdAt)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Orders today" value={num(data.orders.today)} sub={`${num(data.orders.last7d)} in 7 days`} />
        <Tile label="Paid through shops, 30 days" value={formatRupees(data.orders.paid30dPaisa)} sub={`${num(data.orders.last30d)} orders, ${num(data.orders.pages30d)} pages`} />
        <Tile label="Active shops" value={num(data.shops.byStatus.active ?? 0)} sub={`${num(data.shops.active7d)} printed this week · ${num(data.shops.signups7d)} new sign-ups`} />
        <Tile label="Shop PCs online" value={`${num(data.pcs.online)} of ${num(data.pcs.paired)}`} sub={`${num(data.failedPrints7d)} failed prints in 7 days`} warn={data.failedPrints7d > 0} />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <BarChart title="Orders sent to print" bars={data.series.map((d) => ({ key: d.day, label: dayLabel(d.day), value: d.orders }))} format={num} />
        <BarChart title="Paid orders, rupees" bars={data.series.map((d) => ({ key: d.day, label: dayLabel(d.day), value: d.paidPaisa }))} format={formatRupees} tickFormat={compactRs} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="top" className="rounded-sheet border border-hairline bg-sheet p-4">
          <h2 id="top" className="font-semibold">
            Busiest shops, 30 days
          </h2>
          {data.topShops.length === 0 ? (
            <p className="mt-2 text-small text-graphite">No orders yet.</p>
          ) : (
            <ol className="mt-2 divide-y divide-hairline">
              {data.topShops.map((s) => (
                <li key={s.id} className="flex items-center justify-between py-2">
                  <Link href={`/admin/shops/${s.id}`} className="text-cyan-ink underline-offset-4 hover:underline">
                    {s.name}
                  </Link>
                  <span className="figures">{num(s.orders30d)} orders</span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <section aria-labelledby="attention" className="rounded-sheet border border-hairline bg-sheet p-4">
          <h2 id="attention" className="font-semibold">
            Needs attention
          </h2>
          <ul className="mt-2 grid gap-2 text-small">
            <Attention n={pending} text={['sign-up waiting for approval', 'sign-ups waiting for approval']} href="/admin/shops?status=pending" />
            <Attention n={data.shops.planExpired} text={['active shop with an expired plan', 'active shops with an expired plan']} href="/admin/shops?status=active" />
            <Attention n={data.shops.planExpiringSoon} text={['plan ending within 7 days', 'plans ending within 7 days']} href="/admin/shops?status=active" />
            <Attention n={data.shops.byStatus.suspended ?? 0} text={['suspended shop', 'suspended shops']} href="/admin/shops?status=suspended" />
            <Attention n={data.pcs.paired - data.pcs.online} text={['shop PC offline', 'shop PCs offline']} href="/admin/shops?status=active" />
          </ul>
        </section>
      </div>
    </div>
  );
}

function Tile({ label, value, sub, warn }: { label: string; value: string; sub: string; warn?: boolean }) {
  return (
    <div className="rounded-sheet border border-hairline bg-sheet p-4">
      <p className="text-small text-graphite">{label}</p>
      <p className="figures mt-1 font-display text-title font-semibold">{value}</p>
      <p className={`mt-1 text-small ${warn ? 'font-semibold text-magenta-ink' : 'text-graphite'}`}>{sub}</p>
    </div>
  );
}

function Attention({ n, text: [one, many], href }: { n: number; text: [string, string]; href: string }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden className={`h-2 w-2 flex-none rounded-full ${n > 0 ? 'bg-yellow-ink' : 'bg-hairline'}`} />
      {n > 0 ? (
        <Link href={href} className="text-cyan-ink underline-offset-4 hover:underline">
          <span className="figures font-semibold">{n}</span> {n === 1 ? one : many}
        </Link>
      ) : (
        <span className="text-graphite">No {many}</span>
      )}
    </li>
  );
}
