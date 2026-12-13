'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { t } from '@/i18n';
import { api, ApiError } from '@/lib/api';
import type { OrderView } from '@/lib/types';
import { ACCEPT, lastOrder, rememberOrder, stashFiles } from '@/lib/uploads';
import { BottomBar, Button, ErrorNote, Spinner } from './ui';

/** "Upload files": pick files, create the order, then hand the files to the order page to upload. */
export function StartUpload({ slug, disabled }: { slug: string; disabled: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previous, setPrevious] = useState<{ id: string; code: string } | null>(null);

  useEffect(() => setPrevious(lastOrder(slug)), [slug]);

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
      {previous && (
        <p className="mt-6">
          <a href={`/s/${slug}/o/${previous.id}`} className="inline-flex min-h-11 items-center font-semibold text-cyan-ink underline-offset-4 hover:underline">
            {t.shop.continueOrder(previous.code)}
          </a>
        </p>
      )}
      <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onPick(e.target.files)} />
      <BottomBar>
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
