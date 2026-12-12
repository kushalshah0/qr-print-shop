'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ErrorNote } from '../ui';
import { linkCls, Loading, useAdminData, type AuditEntry } from './common';
import { ActivityList } from './shop-detail';
import { AdminShell } from './shell';

interface AuditPage {
  items: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export function AdminActivity() {
  return <AdminShell title="Activity">{() => <ActivityBody />}</AdminShell>;
}

function ActivityBody() {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const shopId = params.get('shopId');
  const page = Number(params.get('page') || 1);
  const query = new URLSearchParams({ page: String(page), ...(shopId ? { shopId } : {}) });
  const { data, error } = useAdminData<AuditPage>(`/audit?${query}`);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const go = (p: number) => {
    const q = new URLSearchParams({ ...(shopId ? { shopId } : {}), ...(p > 1 ? { page: String(p) } : {}) });
    router.replace(`${path}${q.size ? `?${q}` : ''}`);
  };
  const shopName = data?.items.find((i) => i.shopId === shopId)?.shopName;

  return (
    <div className="grid gap-4">
      <p className="text-small text-graphite">
        Every approval, suspension, plan change and login change, by admins, shop owners and server commands. Passwords are never recorded.
        {shopId && (
          <>
            {' '}
            Showing one shop{shopName ? `: ${shopName}` : ''}.{' '}
            <Link href="/admin/activity" className={linkCls}>
              Show all shops
            </Link>
          </>
        )}
      </p>
      {error && <ErrorNote>{error}</ErrorNote>}
      {!data && !error && <Loading />}
      {data && (
        <div className="rounded-sheet border border-hairline bg-sheet px-4 py-2">
          <ActivityList items={data.items} showShop={!shopId} />
        </div>
      )}
      {data && pages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-end gap-3 text-small">
          <button disabled={page <= 1} onClick={() => go(page - 1)} className="min-h-11 px-2 font-semibold text-cyan-ink disabled:text-graphite/50">
            Newer
          </button>
          <span className="figures text-graphite">
            Page {page} of {pages}
          </span>
          <button disabled={page >= pages} onClick={() => go(page + 1)} className="min-h-11 px-2 font-semibold text-cyan-ink disabled:text-graphite/50">
            Older
          </button>
        </nav>
      )}
    </div>
  );
}
