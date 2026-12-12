'use client';

import { formatRupees } from '@qrprint/shared/price';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { t } from '@/i18n';
import { API_ORIGIN, api, ApiError } from '@/lib/api';
import { clearSession, getSession, type Session } from '@/lib/session';
import { Button, ErrorNote, InkStrip, Spinner } from '../ui';

interface Row {
  period: string;
  orders: number;
  pages: number;
  paidPaisa: number;
  writtenOffPaisa: number;
  duePaisa: number;
  refundedOrders: number;
  refundedPaisa: number;
}
type Group = 'day' | 'month';
type Query = { from: string; to: string; group: Group };

const r = t.reports;
/** Today's date in Kathmandu as YYYY-MM-DD, optionally shifted by whole days. */
function kathmanduDate(shiftDays = 0): string {
  return new Date(Date.now() + (5 * 60 + 45) * 60_000 + shiftDays * 86_400_000).toISOString().slice(0, 10);
}
const presets: Record<keyof typeof r.ranges, () => Query> = {
  today: () => ({ from: kathmanduDate(), to: kathmanduDate(), group: 'day' }),
  week: () => ({ from: kathmanduDate(-6), to: kathmanduDate(), group: 'day' }),
  month: () => ({ from: `${kathmanduDate().slice(0, 8)}01`, to: kathmanduDate(), group: 'day' }),
  year: () => {
    const today = kathmanduDate();
    const [y, m] = today.split('-').map(Number) as [number, number];
    const start = m === 12 ? `${y}-01-01` : `${y - 1}-${String(m + 1).padStart(2, '0')}-01`;
    return { from: start, to: today, group: 'month' };
  },
};

const periodLabel = (p: string, group: Group) => {
  const d = new Date(`${group === 'month' ? `${p}-01` : p}T00:00:00Z`);
  return group === 'month'
    ? d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
};
const money = (p: number) => (p ? formatRupees(p) : '–');

/** Orders, pages and money by day or month, with a CSV download for the owner's books. */
export function Reports() {
  const router = useRouter();
  const [session, setSessionState] = useState<Session | null>(null);
  const [query, setQuery] = useState<Query>(presets.week);
  const [draft, setDraft] = useState<Query>(presets.week);
  const [preset, setPreset] = useState<keyof typeof r.ranges | null>('week');
  const [data, setData] = useState<{ rows: Row[]; total: Omit<Row, 'period'> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const fail = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) {
        clearSession(e.message);
        router.replace('/dashboard/login');
      } else setError(e instanceof ApiError ? e.message : t.errors.generic);
    },
    [router],
  );

  useEffect(() => {
    const s = getSession();
    if (!s) return router.replace('/dashboard/login');
    setSessionState(s);
  }, [router]);

  useEffect(() => {
    if (!session) return;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams(query).toString();
    api<{ rows: Row[]; total: Omit<Row, 'period'> }>(`/shop/reports?${qs}`, { token: session.token })
      .then(setData)
      .catch(fail)
      .finally(() => setLoading(false));
  }, [session, query, fail]);

  async function download() {
    if (!session) return;
    setDownloading(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/shop/reports.csv?${new URLSearchParams(query)}`, { headers: { authorization: `Bearer ${session.token}` } });
      if (!res.ok) throw new ApiError(t.errors.generic, res.status);
      const url = URL.createObjectURL(await res.blob());
      Object.assign(document.createElement('a'), { href: url, download: `report-${query.from}-to-${query.to}.csv` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      fail(e);
    } finally {
      setDownloading(false);
    }
  }

  if (!session) return null;
  const choose = (k: keyof typeof r.ranges) => {
    const q = presets[k]();
    setPreset(k);
    setDraft(q);
    setQuery(q);
  };
  const busyRows = data && data.rows.filter((row) => row.orders || row.refundedOrders);
  const th = 'px-3 py-2 text-right font-semibold';
  const td = 'figures px-3 py-2 text-right';

  return (
    <div className="min-h-dvh">
      <header className="border-b border-hairline bg-sheet">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <InkStrip />
          <h1 className="min-w-0 truncate font-display text-lead font-semibold">{session.shop.name}</h1>
          <span className="text-graphite" aria-hidden>
            /
          </span>
          <span className="font-display text-lead text-graphite">{r.title}</span>
          <Link href="/dashboard" className="ml-auto flex min-h-11 items-center text-small font-semibold text-cyan-ink underline-offset-4 hover:underline">
            {t.settings.back}
          </Link>
        </div>
      </header>

      <main className="mx-auto grid max-w-5xl gap-5 px-4 py-6">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div role="group" aria-label={r.rangeLabel} className="flex flex-wrap gap-2">
            {(Object.keys(r.ranges) as (keyof typeof r.ranges)[]).map((k) => (
              <button
                key={k}
                aria-pressed={preset === k}
                onClick={() => choose(k)}
                className={`min-h-11 rounded-sheet px-3 text-small font-semibold ${
                  preset === k ? 'bg-toner text-white' : 'border border-hairline bg-sheet text-toner hover:border-graphite'
                }`}
              >
                {r.ranges[k]}
              </button>
            ))}
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setPreset(null);
              setQuery(draft);
            }}
          >
            {(['from', 'to'] as const).map((k) => (
              <label key={k} className="grid gap-1 text-small font-semibold text-graphite">
                {r[k]}
                <input
                  type="date"
                  value={draft[k]}
                  max={kathmanduDate()}
                  onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                  className="figures min-h-11 rounded-sheet border border-hairline bg-sheet px-2 text-base font-normal text-toner"
                />
              </label>
            ))}
            <select
              aria-label={r.byDay}
              value={draft.group}
              onChange={(e) => setDraft({ ...draft, group: e.target.value as Group })}
              className="min-h-11 rounded-sheet border border-hairline bg-sheet px-2 text-small"
            >
              <option value="day">{r.byDay}</option>
              <option value="month">{r.byMonth}</option>
            </select>
            <Button type="submit" variant="outline" className="min-h-11">
              {r.show}
            </Button>
          </form>
          <Button variant="quiet" className="ml-auto" onClick={() => void download()} disabled={downloading || !data}>
            {downloading && <Spinner className="h-3 w-3" />}
            {r.download}
          </Button>
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}

        <div className="overflow-x-auto rounded-sheet border border-hairline bg-sheet">
          <table className="w-full min-w-[720px] text-small">
            <thead className="border-b border-hairline text-graphite">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">{query.group === 'month' ? r.cols.month : r.cols.date}</th>
                <th className={th}>{r.cols.orders}</th>
                <th className={th}>{r.cols.pages}</th>
                <th className={th}>{r.cols.paid}</th>
                <th className={th}>{r.cols.writtenOff}</th>
                <th className={th}>{r.cols.due}</th>
                <th className={th}>{r.cols.refunded}</th>
              </tr>
            </thead>
            <tbody aria-busy={loading || undefined} className={loading ? 'opacity-50' : ''}>
              {data && (
                <tr className="border-b border-hairline bg-paper font-semibold">
                  <th scope="row" className="px-3 py-2 text-left">
                    {r.total}
                  </th>
                  <td className={td}>{data.total.orders}</td>
                  <td className={td}>{data.total.pages}</td>
                  <td className={`${td} text-base`}>{money(data.total.paidPaisa)}</td>
                  <td className={td}>{money(data.total.writtenOffPaisa)}</td>
                  <td className={`${td} ${data.total.duePaisa ? 'text-magenta-ink' : ''}`}>{money(data.total.duePaisa)}</td>
                  <td className={td}>{data.total.refundedOrders ? `${data.total.refundedOrders}${data.total.refundedPaisa ? ` · ${money(data.total.refundedPaisa)}` : ''}` : '–'}</td>
                </tr>
              )}
              {busyRows?.map((row) => (
                <tr key={row.period} className="border-b border-hairline last:border-0">
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    {periodLabel(row.period, query.group)}
                  </th>
                  <td className={td}>{row.orders}</td>
                  <td className={td}>{row.pages}</td>
                  <td className={td}>{money(row.paidPaisa)}</td>
                  <td className={td}>{money(row.writtenOffPaisa)}</td>
                  <td className={`${td} ${row.duePaisa ? 'text-magenta-ink' : ''}`}>{money(row.duePaisa)}</td>
                  <td className={td}>{row.refundedOrders ? `${row.refundedOrders}${row.refundedPaisa ? ` · ${money(row.refundedPaisa)}` : ''}` : '–'}</td>
                </tr>
              ))}
              {data && busyRows?.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-graphite">
                    {r.empty}
                  </td>
                </tr>
              )}
              {!data && !error && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-graphite">
                    <Spinner />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-small text-graphite">{r.note}</p>
      </main>
    </div>
  );
}
