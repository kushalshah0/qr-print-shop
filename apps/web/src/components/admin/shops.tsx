'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ErrorNote } from '../ui';
import { field, linkCls, Loading, useAdminData } from './common';
import { AdminShell, ago, fmtDate, StatusBadge } from './shell';

type Status = 'all' | 'pending' | 'active' | 'suspended' | 'rejected';
const TABS: { key: Status; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Waiting' },
  { key: 'active', label: 'Active' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'rejected', label: 'Rejected' },
];

interface ShopRow {
  id: string;
  name: string;
  slug: string;
  address: string;
  status: string;
  plan: string;
  planExpiresAt: string | null;
  planState: 'none' | 'ok' | 'expiring' | 'expired';
  owner: { name: string; phone: string } | null;
  pcsOnline: number;
  orders30d: number;
  lastOrderAt: string | null;
  createdAt: string;
}
interface ShopList {
  page: number;
  pageSize: number;
  total: number;
  statusCounts: Partial<Record<Status, number>>;
  items: ShopRow[];
}

const PLAN: Record<string, string> = { trial: 'Trial', monthly: 'Monthly', yearly: 'Yearly', free: 'Free' };

export function AdminShops() {
  return <AdminShell title="Shops">{() => <ShopsBody />}</AdminShell>;
}

function ShopsBody() {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const status = (params.get('status') as Status) || 'all';
  const q = params.get('q') ?? '';
  const page = Number(params.get('page') || 1);
  const [term, setTerm] = useState(q);

  const go = (next: { status?: Status; q?: string; page?: number }) => {
    const p = new URLSearchParams();
    const s = next.status ?? status;
    const qq = next.q ?? q;
    if (s !== 'all') p.set('status', s);
    if (qq) p.set('q', qq);
    if ((next.page ?? 1) > 1) p.set('page', String(next.page));
    router.replace(`${path}${p.size ? `?${p}` : ''}`);
  };

  // Search as you type, a moment after the last key.
  useEffect(() => {
    if (term.trim() === q) return;
    const timer = setTimeout(() => go({ q: term.trim(), page: 1 }), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  const query = new URLSearchParams({ status, page: String(page), ...(q ? { q } : {}) });
  const { data, error } = useAdminData<ShopList>(`/shops?${query}`);
  const counts = data?.statusCounts ?? {};
  const all = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <nav aria-label="Shop status" className="flex flex-wrap gap-1 rounded-sheet border border-hairline bg-sheet p-1">
          {TABS.map((tab) => {
            const n = tab.key === 'all' ? all : (counts[tab.key] ?? 0);
            const on = tab.key === status;
            return (
              <button
                key={tab.key}
                aria-current={on ? 'true' : undefined}
                onClick={() => go({ status: tab.key, page: 1 })}
                className={`flex min-h-10 items-center gap-2 rounded-[6px] px-3 text-small ${on ? 'bg-toner font-semibold text-white' : 'text-graphite hover:text-toner'}`}
              >
                {tab.label}
                <span className={`figures ${tab.key === 'pending' && n > 0 && !on ? 'font-semibold text-toner' : ''}`}>{data ? n : ''}</span>
              </button>
            );
          })}
        </nav>
        <label className="ml-auto w-full sm:w-72">
          <span className="sr-only">Search shops</span>
          <input type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search name, address, phone" className={field} />
        </label>
      </div>

      {error && <ErrorNote>{error}</ErrorNote>}
      {!data && !error && <Loading />}
      {data && data.items.length === 0 && (
        <p className="rounded-sheet border border-dashed border-hairline bg-sheet p-6 text-center text-graphite">
          {q ? `No shops match "${q}".` : status === 'pending' ? 'No sign-ups are waiting. New shops show up here.' : 'No shops here yet.'}
        </p>
      )}
      {data && data.items.length > 0 && (
        <div className="overflow-x-auto rounded-sheet border border-hairline bg-sheet">
          <table className="w-full min-w-[820px] text-left text-small">
            <thead className="border-b border-hairline text-graphite">
              <tr>
                <th className="px-4 py-2 font-semibold">Shop</th>
                <th className="px-4 py-2 font-semibold">Owner</th>
                <th className="px-4 py-2 font-semibold">Status</th>
                <th className="px-4 py-2 font-semibold">Plan</th>
                <th className="px-4 py-2 text-right font-semibold">Orders, 30 days</th>
                <th className="px-4 py-2 font-semibold">PCs online</th>
                <th className="px-4 py-2 font-semibold">Signed up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {data.items.map((s) => (
                <tr key={s.id} className="hover:bg-paper">
                  <td className="px-4 py-3">
                    <Link href={`/admin/shops/${s.id}`} className={`font-semibold ${linkCls}`}>
                      {s.name}
                    </Link>
                    <p className="text-graphite">/{s.slug}</p>
                  </td>
                  <td className="px-4 py-3">
                    {s.owner ? (
                      <>
                        {s.owner.name}
                        <p className="figures text-graphite">{s.owner.phone}</p>
                      </>
                    ) : (
                      <span className="text-graphite">No owner</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={s.status} />
                  </td>
                  <td className="px-4 py-3">
                    {PLAN[s.plan] ?? s.plan}
                    <p className={s.planState === 'expired' ? 'font-semibold text-magenta-ink' : 'text-graphite'}>
                      {s.planState === 'expired' ? `Ended ${fmtDate(s.planExpiresAt)}` : s.planExpiresAt ? `Until ${fmtDate(s.planExpiresAt)}` : s.status === 'pending' ? 'Starts on approval' : 'No end date'}
                    </p>
                  </td>
                  <td className="figures px-4 py-3 text-right">
                    {s.orders30d}
                    <p className="text-graphite">{s.lastOrderAt ? `last ${ago(s.lastOrderAt)}` : 'none yet'}</p>
                  </td>
                  <td className="figures px-4 py-3">{s.pcsOnline}</td>
                  <td className="px-4 py-3 text-graphite">{fmtDate(s.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-end gap-3 text-small">
          <button disabled={page <= 1} onClick={() => go({ page: page - 1 })} className="min-h-11 px-2 font-semibold text-cyan-ink disabled:text-graphite/50">
            Previous
          </button>
          <span className="figures text-graphite">
            Page {page} of {pages}
          </span>
          <button disabled={page >= pages} onClick={() => go({ page: page + 1 })} className="min-h-11 px-2 font-semibold text-cyan-ink disabled:text-graphite/50">
            Next
          </button>
        </nav>
      )}
    </div>
  );
}
