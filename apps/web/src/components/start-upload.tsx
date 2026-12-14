'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import type { OrderView } from '@/lib/types';
import { ACCEPT, recentOrders, rememberOrder, stashFiles } from '@/lib/uploads';
import { BottomBar, Button, ErrorNote, Spinner } from './ui';

/** "Upload files": pick files, create the order, then hand the files to the order page to upload. */
export function StartUpload({ slug, disabled }: { slug: string; disabled: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** "ID card copy": start an order and go straight to the front-and-back screen. */
  async function startIdCard() {
    setBusy(true);
    setError(null);
    try {
      const order = await api<OrderView>('/orders', { method: 'POST', json: { shopSlug: slug } });
      rememberOrder(slug, order);
      router.push(`/s/${slug}/o/${order.id}?step=idcard`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
      setBusy(false);
    }
  }

  async function onPick(files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const order = await api<OrderView>('/orders', { method: 'POST', json: { shopSlug: slug } });
      rememberOrder(slug, order);
      stashFiles(order.id, Array.from(files));
      router.push(`/s/${slug}/o/${order.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t.errors.generic);
      setBusy(false);
    } finally {
      if (input.current) input.current.value = '';
    }
  }

  return (
    <>
      {error && <ErrorNote className="mt-6">{error}</ErrorNote>}
      <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onPick(e.target.files)} />
      <BottomBar inlineOnWide>
        <div className="flex w-full gap-2">
          <Button variant="outline" className="flex-none" disabled={disabled || busy} onClick={startIdCard}>
            {t.idCard.start}
          </Button>
          <Button className="flex-1" disabled={disabled} busy={busy} onClick={() => input.current?.click()}>
            {busy && <Spinner />}
            {t.shop.upload}
          </Button>
        </div>
      </BottomBar>
    </>
  );
}

/** Orders started or opened on this phone, so the customer can get back to the status page. */
export function RecentOrders({ slug }: { slug: string }) {
  const [previous, setPrevious] = useState<{ id: string; code: string }[]>([]);
  useEffect(() => setPrevious(recentOrders(slug)), [slug]);

  return (
    <>
      {previous.length > 0 && (
        <section aria-labelledby="your-orders" className="mt-6">
          <h2 id="your-orders" className="text-small font-semibold text-graphite">
            {t.shop.yourOrders}
          </h2>
          <ul className="mt-2 grid gap-2">
            {previous.map((o) => (
              <li key={o.id}>
                <a
                  href={`/s/${slug}/o/${o.id}`}
                  className="flex min-h-12 items-center justify-between gap-3 rounded-sheet border border-hairline bg-sheet px-4 font-semibold hover:border-graphite"
                >
                  <span className="figures text-lead text-magenta-ink">{o.code}</span>
                  <span className="text-small text-cyan-ink">{t.shop.openOrder}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
